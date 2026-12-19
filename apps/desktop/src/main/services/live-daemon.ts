// @version 4.24.0

/**
 * live 实时字幕 daemon 客户端（常驻 stdio JSON 行协议；Round9 I7）。
 *
 * 协议冻结依据 docs/round9/live-adr.md 附录 A 与 contracts/live-service.schema.json：
 * - TS → daemon 请求帧 {version, requestId, op, params}；
 * - 响应帧 {requestId, ok, status, error, result}，按 requestId 关联；
 * - 事件帧 {seq, type, payload}：started / cues / error / drop / config / source_switched / deps_progress / stopped；
 * - 退出码：0 干净退出；1 崩溃；2 already-running（单实例冲突）；3 refuse-prod-state（配置性拒绝）。
 *
 * 生命周期（对齐 pipeline-daemon.ts 范式，ADR D-2）：
 * - 崩溃重启预算 ≤3（LIVE_RESTART_LIMIT）归本 TS supervisor；daemon 自身不重启；
 * - 0 干净退出不重启；2 / 3 配置性失败不重启，直接 failed；1 或其他非零计一次重启；
 * - 页面卸载不 terminate；只有应用退出钩子（terminateLiveDaemon）与 dispose() 收口；
 * - quit 帧 → stdin EOF → 1.5s 宽限 → killProcessTree；
 * - spawn 参数白名单：产品命令行永不含 --fake-asr / --fixture-wav / --allow-prod-config；
 *   测试隔离旗标只能经显式注入的 launch（testIsolation 标记）带入。
 *
 * 诚实降级：daemon 未就绪 / 后端或引擎不可用时，命令返回失败信封，绝不伪造 ready；
 * ASR / 分段 / 校准 / 采集语义一律以 Python daemon 为准，TS 侧不重写。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'

import type {
  LiveCue,
  LiveCommandAction,
  LiveCommandResult,
  LiveCuesEvent,
  LiveDepsProgress,
  LiveDepsStatus,
  LiveErrorCode,
  LiveLogEvent,
  LiveOp,
  LiveOpResult,
  LiveServiceError,
  LiveStateEvent,
  LiveStatus
} from '../../shared/types'
import {
  PYTHON_ROOT_ENV,
  getPythonCliOverrides,
  killProcessTree
} from './python-cli'

/** 崩溃重启上限（ADR：≤3 次，归 TS supervisor）。 */
export const LIVE_RESTART_LIMIT = 3
/** ready 握手超时。 */
export const LIVE_READY_TIMEOUT_MS = 15000
/** 普通请求超时。 */
export const LIVE_REQUEST_TIMEOUT_MS = 15000
/** 补装请求超时：CrispASR 运行时 + 约 2.54 GiB 模型下载，需单独放宽。 */
export const LIVE_DEPS_INSTALL_TIMEOUT_MS = 30 * 60 * 1000
/** 退出收口：quit 后等待进程自行退出的宽限。 */
export const LIVE_QUIT_GRACE_MS = 1500
/** killProcessTree 之后的回收等待。 */
const TERMINATE_POST_KILL_MS = 300
/** live daemon 入口覆盖环境变量。 */
export const LIVE_SERVICE_ENTRY_ENV = 'VT_LIVE_SERVICE_ENTRY'

/** daemon 确定性退出码（与 _live_daemon.py EXIT_* 对齐）。 */
const EXIT_OK = 0
const EXIT_CRASH = 1
const EXIT_ALREADY_RUNNING = 2
const EXIT_REFUSE_PROD_STATE = 3

/** 产品 spawn 命令行永不允许出现的旗标（D-2；仅测试隔离 launch 可带）。 */
const FORBIDDEN_PROD_FLAGS = ['--fake-asr', '--fixture-wav', '--allow-prod-config'] as const

/** 事件 kind 枚举（schema EventKind；R-1 含 stopped）。 */
const EVENT_KINDS = new Set([
  'started',
  'cues',
  'error',
  'drop',
  'config',
  'source_switched',
  'deps_progress',
  'stopped'
])

/** 本地可识别的服务错误码（schema LiveErrorCode，不多不少）。 */
const LIVE_ERROR_CODES: ReadonlySet<string> = new Set([
  'invalid-request',
  'invalid-source',
  'invalid-device',
  'wav-not-found',
  'asr-unavailable',
  'backend-unavailable',
  'engine-error',
  'already-running',
  'timeout',
  'voiceprint-unavailable',
  'internal'
])

const LOG_LEVELS: ReadonlySet<string> = new Set(['dim', 'info', 'ok', 'warn', 'err'])
const SOURCE_KINDS: ReadonlySet<string> = new Set(['loopback', 'mic', 'wav'])

export type LiveDaemonState = 'idle' | 'starting' | 'ready' | 'restarting' | 'failed'

/** supervisor 内部错误码（映射到 LiveErrorCode 时按 commandErrorResult 口径转换）。 */
export type LiveSupervisorErrorCode =
  | 'not-configured'
  | 'spawn-failed'
  | 'engine-error'
  | 'timeout'
  | 'daemon-down'
  | 'already-running'
  | 'refuse-prod-state'

/** daemon 调用的显式错误：code 供命令结果映射，message 已是可读中文。 */
export class LiveDaemonError extends Error {
  readonly code: LiveSupervisorErrorCode

  constructor(code: LiveSupervisorErrorCode, message: string) {
    super(message)
    this.name = 'LiveDaemonError'
    this.code = code
  }
}

/* ------------------------------------------------------------------ *
 * transport 抽象（生产 = Python 子进程；测试注入 fake）
 * ------------------------------------------------------------------ */

/**
 * daemon 传输通道：一行一个 JSON 帧。
 * write(line) 接收不含换行符的完整帧文本，实现负责追加行分隔（'\n'）；
 * onData 回调收到原始 UTF-8 文本块（可能一次含多行 / 半行，行缓冲在客户端）。
 */
export interface LiveTransport {
  readonly pid: number | undefined
  /** 写一帧；管道已断返回 false（不抛异常）。 */
  write(line: string): boolean
  /** 关闭 stdin（EOF 是 daemon 的合法退出信号）。 */
  end(): void
  /** 强制终止整棵进程树。 */
  kill(): void
  onData(cb: (chunk: string) => void): void
  onStderr(cb: (line: string) => void): void
  onClose(cb: (code: number | null) => void): void
  onError(cb: (error: Error) => void): void
}

export type LiveTransportFactory = () => LiveTransport

/** daemon 启动参数（显式注入优先；缺省按 python-cli 配置 + 环境变量解析）。 */
export interface LiveLaunchConfig {
  /** Python 工程根（spawn 的 cwd）。 */
  root: string
  /** 解释器绝对路径或 PATH 命令名。 */
  executable: string
  /** _live_daemon.py 入口绝对路径。 */
  entry: string
  /** 测试专用：数据根（--data-root）；生产默认不传，由 Python 解析同源 DATA_DIR。 */
  dataRoot?: string
  /** 测试隔离标记：仅显式注入 launch 时才允许携带 fake-asr / fixture-wav / allow-prod-config。 */
  testIsolation?: boolean
  /** 追加环境变量（继承生产 env）。 */
  env?: NodeJS.ProcessEnv
}

/**
 * 冻结依赖面：onState / onCues / onLog 转发到渲染平面，log 写主进程日志。
 * transport / launch / 超时等装配项为内部扩展依赖，不进冻结签名。
 */
export interface LiveDaemonDeps {
  /** live:state 状态快照帧 → 渲染层转发。 */
  onState: (payload: LiveStateEvent) => void
  /** live:cues 字幕帧 → 渲染层转发。 */
  onCues: (payload: LiveCuesEvent) => void
  /** live:log 事件 → 渲染层转发（逐条不合并）。 */
  onLog: (payload: LiveLogEvent) => void
  /** 主进程日志出口（supervisor 自身诊断，非 daemon 业务日志）。 */
  log?: (scope: string, text: string, level?: 'info' | 'warn' | 'error') => void
  /** `live.deps.install` 专用超时；缺省 30 分钟。 */
  depsInstallTimeoutMs?: number
}

/** 内部装配依赖（测试注入 transport / launch / 时钟；生产路径缺省解析）。 */
export interface LiveDaemonInternalDeps extends Omit<LiveDaemonDeps, 'onState' | 'onCues' | 'onLog'> {
  onState?: (payload: LiveStateEvent) => void
  onCues?: (payload: LiveCuesEvent) => void
  onLog?: (payload: LiveLogEvent) => void
  transport?: LiveTransportFactory
  launch?: LiveLaunchConfig | null
  readyTimeoutMs?: number
  requestTimeoutMs?: number
  restartLimit?: number
  quitGraceMs?: number
  sleep?: (ms: number) => Promise<void>
}

/* ------------------------------------------------------------------ *
 * wire 帧解析（行分隔 JSON；非 JSON / 协议不合法的行降级为诊断日志）
 * ------------------------------------------------------------------ */

type LiveRespFrame = {
  kind: 'resp'
  requestId: string | null
  op: string | null
  ok: boolean
  status: string
  error: LiveServiceError | null
  result: unknown
}

type LiveReadyFrame = {
  kind: 'ready'
  pid: number | undefined
  protocol: string
  startupMs: number | null
}

type LiveEventFrame = {
  kind: 'event'
  seq: number
  type: string
  payload: Record<string, unknown>
}

type LiveByeFrame = { kind: 'bye'; clean: boolean }

type ParsedLiveFrame = LiveRespFrame | LiveReadyFrame | LiveEventFrame | LiveByeFrame | null

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function parseServiceError(record: Record<string, unknown>): LiveServiceError | null {
  const errorRecord = asRecord(record.error)
  if (!errorRecord) return null
  const rawCode = asString(errorRecord.code)
  const code = LIVE_ERROR_CODES.has(rawCode) ? (rawCode as LiveErrorCode) : 'internal'
  const message = asString(errorRecord.message) || '实时字幕服务返回失败。'
  const detail = typeof errorRecord.detail === 'string' ? errorRecord.detail : null
  const retryable = errorRecord.retryable === true
  return { code, message, detail, retryable }
}

/** 解析 daemon 单行输出；不属于已知帧类型返回 null（调用方降级为诊断日志）。 */
export function parseLiveFrame(line: string): ParsedLiveFrame {
  const text = line.trim()
  if (!text) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const record = asRecord(parsed)
  if (!record) return null

  const event = asString(record.event)
  const type = asString(record.type)

  if (event === 'ready' || type === 'ready') {
    const startupMs = asFiniteNumber(record.startupMs)
    return {
      kind: 'ready',
      pid: typeof record.pid === 'number' && Number.isInteger(record.pid) ? record.pid : undefined,
      protocol: asString(record.protocol),
      startupMs
    }
  }

  if (event === 'bye') {
    return { kind: 'bye', clean: record.clean === true }
  }

  if (EVENT_KINDS.has(type)) {
    const seq = asFiniteNumber(record.seq)
    const payload = asRecord(record.payload) ?? {}
    return {
      kind: 'event',
      seq: seq === null ? 0 : Math.round(seq),
      type,
      payload
    }
  }

  // 响应信封：event==='resp' 或带 requestId 的成功/失败信封。
  const isResp =
    event === 'resp' || (typeof record.requestId === 'string' && record.requestId !== '')
  if (isResp) {
    const requestId = typeof record.requestId === 'string' ? record.requestId : null
    const status = asString(record.status)
    return {
      kind: 'resp',
      requestId,
      op: typeof record.op === 'string' ? record.op : null,
      ok: record.ok === true,
      status,
      error: parseServiceError(record),
      result: record.result === undefined ? null : record.result
    }
  }

  return null
}

/* ------------------------------------------------------------------ *
 * 启动参数解析（照 pipeline-daemon 入口候选模式；不写死本机路径）
 * ------------------------------------------------------------------ */

interface EntryCandidate {
  label: string
  path: string
}

function liveEntryCandidates(
  root: string,
  env: NodeJS.ProcessEnv,
  overrides: { entry?: string }
): EntryCandidate[] {
  const candidates: EntryCandidate[] = []
  const override = (overrides.entry || '').trim()
  if (override && /(?:^|[\\/])_live_daemon\.py$/.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }
  const envEntry = (env[LIVE_SERVICE_ENTRY_ENV] || '').trim()
  if (envEntry) {
    candidates.push({ label: LIVE_SERVICE_ENTRY_ENV, path: path.resolve(envEntry) })
  }
  candidates.push({
    label: '默认入口',
    path: path.join(root, 'src', 'features', '_live_daemon.py')
  })
  const seen = new Set<string>()
  return candidates.filter((candidate) => {
    const key = path.resolve(candidate.path).toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * 解析捆绑解释器：优先 Python 工程自带 `tools/python/python.exe`，不存在时退回 PATH 的 `python`。
 * 选中的实际解释器路径由调用方记入日志 / 证据（不混用无 soundcard 的沙箱 python 3.13）。
 */
export function resolveBundledExecutable(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env['VT_PYTHON_EXE'] || '').trim()
  if (explicit) return explicit
  const bundled = path.join(
    root,
    'tools',
    'python',
    process.platform === 'win32' ? 'python.exe' : 'python3'
  )
  if (fs.existsSync(bundled)) return bundled
  return process.platform === 'win32' ? 'python' : 'python3'
}

/**
 * 解析 daemon 启动参数：root / executable 与 python-cli 共用显式配置与环境变量；
 * 未配置 / 入口缺失抛 LiveDaemonError（不猜测路径）。
 * 生产解析结果永不含 dataRoot / fake-asr / fixture-wav / allow-prod-config。
 */
export function resolveLiveLaunchConfig(env: NodeJS.ProcessEnv = process.env): LiveLaunchConfig {
  const overrides = getPythonCliOverrides()
  const rawRoot = (overrides.root || env[PYTHON_ROOT_ENV] || '').trim()
  if (!rawRoot) {
    throw new LiveDaemonError(
      'not-configured',
      `未配置 Python 根目录：请设置环境变量 ${PYTHON_ROOT_ENV}，或在启动时调用 configurePythonCli({ root })。`
    )
  }
  const root = path.resolve(rawRoot)
  if (!fs.existsSync(root)) {
    throw new LiveDaemonError('not-configured', `Python 根目录不存在：${root}。`)
  }

  const executable = resolveBundledExecutable(root, env)

  const candidates = liveEntryCandidates(root, env, overrides)
  const entry = candidates.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = candidates.map((candidate) => `- ${candidate.label}: ${candidate.path}`).join('\n')
    throw new LiveDaemonError(
      'spawn-failed',
      `live daemon 入口不存在（可通过 ${LIVE_SERVICE_ENTRY_ENV} 指定入口）。已检查：\n${checked}`
    )
  }

  return { root, executable, entry, ...(overrides.env ? { env: overrides.env } : {}) }
}

/** 由 launch 配置构造 spawn argv（不含 shell 拼接；参数逐项入数组）。 */
export function buildLiveArgv(launch: LiveLaunchConfig): string[] {
  const argv: string[] = [launch.entry]
  if (launch.dataRoot) argv.push('--data-root', launch.dataRoot)
  return argv
}

/** 产品启动参数白名单：出现禁带旗标即拒启（D-2）。 */
export function assertProductionArgvAllowed(argv: readonly string[]): void {
  const forbidden = argv.filter((arg) => (FORBIDDEN_PROD_FLAGS as readonly string[]).includes(arg))
  if (forbidden.length > 0) {
    throw new LiveDaemonError(
      'spawn-failed',
      `产品 spawn 参数不得包含 ${forbidden.join(' / ')}（仅测试隔离 launch 可带）。`
    )
  }
}

/** 生产 transport 工厂：argv 与环境照 pipeline-daemon 口径（显式 UTF-8）。 */
export function createChildTransport(launch: LiveLaunchConfig): LiveTransport {
  const argv = buildLiveArgv(launch)
  // 非测试隔离 launch 必须过白名单；测试注入 launch 显式标记 testIsolation 才放行 fake 旗标。
  if (!launch.testIsolation) assertProductionArgvAllowed(argv)

  let child: ChildProcess
  try {
    child = spawn(launch.executable, argv, {
      cwd: launch.root,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...launch.env,
        // 子进程 stdin/stdout 必须显式 UTF-8（-I 模式默认跟 locale，cp936 会炸中文路径）。
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1'
      }
    })
  } catch (error) {
    throw new LiveDaemonError(
      'spawn-failed',
      `无法启动 live daemon（${launch.executable}）：${(error as Error).message}`
    )
  }

  let stderrBuf = ''
  return {
    pid: child.pid,
    write(line: string): boolean {
      if (!child.stdin || !child.stdin.writable) return false
      try {
        child.stdin.write(line + '\n', 'utf8')
        return true
      } catch {
        return false
      }
    },
    end(): void {
      try {
        child.stdin?.end()
      } catch {
        /* 进程已退出 */
      }
    },
    kill(): void {
      void killProcessTree(child).catch(() => {})
    },
    onData(cb): void {
      child.stdout?.on('data', (chunk: Buffer | string) => cb(chunk.toString('utf8')))
    },
    onStderr(cb): void {
      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderrBuf += chunk.toString('utf8')
        let idx = stderrBuf.indexOf('\n')
        while (idx >= 0) {
          const line = stderrBuf.slice(0, idx).replace(/\r$/, '')
          stderrBuf = stderrBuf.slice(idx + 1)
          if (line.trim()) cb(line)
          idx = stderrBuf.indexOf('\n')
        }
        if (stderrBuf.length > 256 * 1024) stderrBuf = stderrBuf.slice(-256 * 1024)
      })
    },
    onClose(cb): void {
      child.on('close', (code) => cb(code))
    },
    onError(cb): void {
      child.on('error', (error: Error) => cb(error))
    }
  }
}

/* ------------------------------------------------------------------ *
 * 命令本地校验（本地拒绝，不启动 daemon）
 * ------------------------------------------------------------------ */

type ParsedAction =
  | { ok: true; op: LiveOp; params: Record<string, unknown>; timeoutMs: number }
  | { ok: false; error: LiveCommandResult }

function failedEnvelope(
  status: 'failed' | 'timeout' | 'canceled',
  code: LiveErrorCode,
  message: string,
  retryable: boolean,
  detail: string | null = null
): LiveCommandResult {
  return { ok: false, status, error: { code, message, detail, retryable } }
}

function parseSourceKind(value: unknown): 'loopback' | 'mic' | 'wav' | null {
  return typeof value === 'string' && SOURCE_KINDS.has(value)
    ? (value as 'loopback' | 'mic' | 'wav')
    : null
}

function parseAction(
  action: LiveCommandAction,
  defaultTimeoutMs: number,
  depsInstallTimeoutMs: number
): ParsedAction {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'live 命令必须是对象。', false) }
  }
  switch (action.op) {
    case 'live.start': {
      const params: Record<string, unknown> = {}
      const source = action.params?.source
      if (source !== undefined) {
        const kind = parseSourceKind(source)
        if (!kind) {
          return { ok: false, error: failedEnvelope('failed', 'invalid-source', `未知音源类型：${String(source)}。`, false) }
        }
        params.source = kind
      }
      if (typeof action.params?.device === 'string') params.device = action.params.device
      if (typeof action.params?.wav === 'string') params.wav = action.params.wav
      return { ok: true, op: action.op, params, timeoutMs: defaultTimeoutMs }
    }
    case 'live.stop': {
      const params: Record<string, unknown> = {}
      if (action.params?.drain !== undefined) {
        if (typeof action.params.drain !== 'boolean') {
          return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'drain 必须是布尔值。', false) }
        }
        params.drain = action.params.drain
      }
      return { ok: true, op: action.op, params, timeoutMs: defaultTimeoutMs }
    }
    case 'live.status':
      return { ok: true, op: action.op, params: {}, timeoutMs: defaultTimeoutMs }
    case 'live.config.get':
      return { ok: true, op: action.op, params: {}, timeoutMs: defaultTimeoutMs }
    case 'live.config.set': {
      const patch = action.params?.patch
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'config.set 缺少 patch 对象。', false) }
      }
      return { ok: true, op: action.op, params: { patch }, timeoutMs: defaultTimeoutMs }
    }
    case 'live.switchSource': {
      const kind = parseSourceKind(action.params?.source)
      if (!kind) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-source', `switchSource 缺少合法音源类型：${String(action.params?.source)}。`, false) }
      }
      const params: Record<string, unknown> = { source: kind }
      if (typeof action.params?.device === 'string') params.device = action.params.device
      return { ok: true, op: action.op, params, timeoutMs: defaultTimeoutMs }
    }
    case 'live.deps.install': {
      const component = action.params?.component
      if (component !== 'capture' && component !== 'local_asr' && component !== 'all') {
        return {
          ok: false,
          error: failedEnvelope(
            'failed',
            'invalid-request',
            `deps.install 的 component 必须是 capture / local_asr / all（收到 ${String(component)}）。`,
            false
          )
        }
      }
      return {
        ok: true,
        op: action.op,
        params: { component },
        timeoutMs: depsInstallTimeoutMs
      }
    }
    case 'live.quit':
      return { ok: true, op: action.op, params: {}, timeoutMs: defaultTimeoutMs }
    default:
      return {
        ok: false,
        error: failedEnvelope(
          'failed',
          'invalid-request',
          '未知的 live 命令 op（冻结集：start / stop / status / config.get / config.set / switchSource / deps.install / quit）。',
          false
        )
      }
  }
}

/* ------------------------------------------------------------------ *
 * wire 数据防御性归一化（缺字段按 null / 空串 / 0 / false 兜底，不抛解析异常）
 * ------------------------------------------------------------------ */

function normalizeCue(value: unknown): LiveCue {
  const record = asRecord(value) ?? {}
  const seq = asFiniteNumber(record.seq)
  const t0 = asFiniteNumber(record.t0_ms)
  const duration = asFiniteNumber(record.duration_ms)
  const created = asFiniteNumber(record.created)
  const backendRaw = asString(record.backend)
  const backend: LiveCue['backend'] =
    backendRaw === 'cloud' || backendRaw === 'local' || backendRaw === 'fallback' ? backendRaw : null
  return {
    seq: seq === null ? 0 : Math.round(seq),
    main: asString(record.main),
    sub: asString(record.sub),
    backend,
    degraded: record.degraded === true,
    fallback_from: typeof record.fallback_from === 'string' ? record.fallback_from : null,
    interim: record.interim === true,
    t0_ms: t0 === null ? 0 : t0,
    duration_ms: duration === null ? 0 : duration,
    created: created === null ? 0 : created
  }
}

function normalizeStatus(value: unknown): LiveStatus | null {
  const record = asRecord(value)
  if (!record) return null
  const stats = asRecord(record.stats)
  if (!stats) return null
  const stateRaw = asString(record.state)
  const deps = asRecord(record.deps)
  return {
    running: record.running === true,
    state: stateRaw === 'CLOUD' || stateRaw === 'LOCAL' ? stateRaw : 'PROBING',
    stats: stats as unknown as LiveStatus['stats'],
    srt_path: asString(record.srt_path),
    ...(deps ? { deps: deps as unknown as LiveDepsStatus } : {})
  }
}

const DEPS_COMPONENTS = new Set(['capture', 'local_asr'])
const DEPS_STAGES = new Set(['check', 'pip', 'install', 'download', 'done', 'error'])

/** deps_progress 事件载荷归一化；非法帧返回 null（不伪造进度）。 */
function normalizeDepsProgress(payload: Record<string, unknown>): LiveDepsProgress | null {
  const component = asString(payload.component)
  const stage = asString(payload.stage)
  if (!DEPS_COMPONENTS.has(component) || !DEPS_STAGES.has(stage)) return null
  const percent = asFiniteNumber(payload.percent)
  const downloaded = asFiniteNumber(payload.downloaded)
  const total = asFiniteNumber(payload.total)
  return {
    component: component as LiveDepsProgress['component'],
    stage: stage as LiveDepsProgress['stage'],
    percent: percent === null ? 0 : Math.max(0, Math.min(100, percent)),
    message: asString(payload.message) || '补装进行中…',
    ...(downloaded === null ? {} : { downloaded: Math.max(0, downloaded) }),
    ...(total === null ? {} : { total: Math.max(0, total) })
  }
}

/* ------------------------------------------------------------------ *
 * daemon 服务（单例）
 * ------------------------------------------------------------------ */

type ReadyOutcome = 'ready' | 'closed' | 'timeout'

type CloseVerdict =
  | { kind: 'clean'; exitCode: number | null }
  | { kind: 'config'; exitCode: number | null; errorCode: 'already-running' | 'refuse-prod-state' }
  | { kind: 'crash'; exitCode: number | null }

interface PendingRequest {
  readonly resolve: (frame: LiveRespFrame) => void
  readonly reject: (error: LiveDaemonError) => void
  readonly timer: NodeJS.Timeout
}

/** 退出码 → 重启判定：0 干净退出；2/3 配置性失败；1 及其他非零计崩溃。 */
function classifyClose(code: number | null): CloseVerdict {
  if (code === EXIT_OK) return { kind: 'clean', exitCode: code }
  if (code === EXIT_ALREADY_RUNNING) {
    return { kind: 'config', exitCode: code, errorCode: 'already-running' }
  }
  if (code === EXIT_REFUSE_PROD_STATE) {
    return { kind: 'config', exitCode: code, errorCode: 'refuse-prod-state' }
  }
  return { kind: 'crash', exitCode: code }
}

export class LiveDaemonService {
  private readonly deps: LiveDaemonInternalDeps
  private readonly sleep: (ms: number) => Promise<void>
  private transport: LiveTransport | null = null
  private currentState: LiveDaemonState = 'idle'
  private errorMessage: string | null = null
  /** failed 终态对应的 supervisor 错误码（配置性失败透传 already-running）。 */
  private failureCode: LiveSupervisorErrorCode | null = null
  private lineBuf = ''
  private readonly waiters = new Map<string, PendingRequest>()
  private restarts = 0
  private terminating = false
  /** 当前 spawn→ready 周期（含崩溃重启链）；终态 ready / failed 后保留，dispose 时清空。 */
  private activeReady: Promise<void> | null = null
  private readySettle: ((outcome: ReadyOutcome) => void) | null = null
  private readyTimer: NodeJS.Timeout | null = null
  /** 最近一次 close 退出码。 */
  private lastCloseCode: number | null = null
  /** 各事件平面 seq 水位：乱序 / 过期帧丢弃；新 transport 周期复位。 */
  private lastStateSeq = 0
  private lastCuesSeq = 0
  private lastLogSeq = 0
  /** ready 帧带回的冷启动耗时（只记录，不设阈值）。 */
  private startupMs: number | null = null
  /** 最近一次成功状态快照（响应结果内带回；state 事件据此转发，不伪造 ready）。 */
  private lastStatus: LiveStatus | null = null
  /** 最近一次成功启动参数（含实际解释器 / argv），供日志与证据回读。 */
  private lastLaunch: { executable: string; argv: string[]; root: string } | null = null

  constructor(deps: LiveDaemonInternalDeps = {}) {
    this.deps = {
      ...deps,
      onState: deps.onState ?? (() => {}),
      onCues: deps.onCues ?? (() => {}),
      onLog: deps.onLog ?? (() => {})
    }
    this.sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  }

  /** 冻结门面：当前 daemon 状态。 */
  get state(): LiveDaemonState {
    return this.currentState
  }

  /** 冻结门面：最后一次失败原因（未失败为 null）。 */
  get lastError(): string | null {
    return this.errorMessage
  }

  get ready(): boolean {
    return this.currentState === 'ready'
  }

  get restartCount(): number {
    return this.restarts
  }

  /** 最近一次启动参数证据（解释器 / argv / 根目录）；未启动为 null。 */
  get launchEvidence(): { executable: string; argv: string[]; root: string } | null {
    return this.lastLaunch ? { ...this.lastLaunch, argv: [...this.lastLaunch.argv] } : null
  }

  /** 最近一次成功状态快照（未取得为 null）。 */
  get cachedStatus(): LiveStatus | null {
    return this.lastStatus
  }

  /** 就绪后返回 true；未就绪先走 spawn→ready 握手（单飞；含崩溃重启）。 */
  private ensureStarted(): Promise<void> {
    if (this.currentState === 'ready') return Promise.resolve()
    if (this.terminating) {
      return Promise.reject(new LiveDaemonError('daemon-down', '实时字幕正在关闭，无法开始新的会话。'))
    }
    if (this.activeReady) return this.activeReady
    if (this.currentState === 'failed') {
      return Promise.reject(
        new LiveDaemonError(
          'daemon-down',
          'live daemon 处于失败状态（已达崩溃重启上限或启动失败）；先 dispose 才能重新尝试。'
        )
      )
    }
    this.activeReady = this.startCycle()
    return this.activeReady
  }

  /** 懒启动（幂等）：首屏后触发；失败降级不阻塞窗口，command() 随后返回失败信封。 */
  start(): void {
    void this.ensureStarted().catch(() => {
      /* 终态 failed；诊断已落 lastError / 主进程日志，不向上抛 */
    })
  }

  /** 崩溃重启上限内的 spawn→ready 循环。 */
  private async startCycle(): Promise<void> {
    const limit = this.restartLimit
    try {
      for (;;) {
        const outcome = await this.spawnAndAwait()
        if (outcome === 'ready') {
          this.currentState = 'ready'
          this.failureCode = null
          const startup = this.startupMs === null ? '?' : `${this.startupMs}ms`
          this.log('info', `[live] daemon 已就绪（pid=${this.transport?.pid ?? '?'}，启动耗时 ${startup}）。`)
          return
        }
        if (this.terminating) return
        const verdict = classifyClose(this.lastCloseCode)
        if (verdict.kind === 'config' || verdict.kind === 'clean') {
          this.currentState = 'failed'
          const reason = this.configFailureReason(verdict)
          this.errorMessage = reason
          this.failureCode = verdict.kind === 'config' ? verdict.errorCode : 'engine-error'
          throw new LiveDaemonError(this.failureCode, reason)
        }
        if (this.restarts >= limit) {
          this.currentState = 'failed'
          const reason = `live daemon 连续 ${this.restarts + 1} 次未就绪（${this.describeOutcome(outcome)}，退出码 ${this.lastCloseCode ?? 'null'}），已放弃自动重启。`
          this.errorMessage = reason
          this.failureCode = 'engine-error'
          throw new LiveDaemonError('engine-error', reason)
        }
        this.restarts += 1
        this.log(
          'warn',
          `[live] daemon 未就绪（${this.describeOutcome(outcome)}，退出码 ${this.lastCloseCode ?? 'null'}），第 ${this.restarts}/${limit} 次重启。`
        )
        this.destroyTransport()
      }
    } catch (error) {
      this.currentState = 'failed'
      if (error instanceof LiveDaemonError && !this.failureCode) {
        this.failureCode = error.code
      }
      if (!this.errorMessage) {
        this.errorMessage = error instanceof Error ? error.message : 'live daemon 启动失败。'
      }
      throw error
    }
  }

  /** 单次 spawn + ready 握手；closed / timeout 返回给上层按重启处理。 */
  private async spawnAndAwait(): Promise<ReadyOutcome> {
    if (!this.deps.transport) this.resolveLaunch() // 提前把配置错误变成不可恢复失败
    this.attachTransport()
    this.currentState = 'starting'
    return new Promise<ReadyOutcome>((resolve) => {
      this.readySettle = resolve
      const timeout = this.readyTimeoutMs
      if (timeout > 0) {
        this.readyTimer = setTimeout(() => {
          this.readyTimer = null
          const settle = this.readySettle
          this.readySettle = null
          settle?.('timeout')
        }, timeout)
      }
    })
  }

  private attachTransport(): void {
    const factory =
      this.deps.transport ?? ((): LiveTransport => createChildTransport(this.launchConfig))
    this.lineBuf = ''
    this.lastStateSeq = 0
    this.lastCuesSeq = 0
    this.lastLogSeq = 0
    this.lastCloseCode = null
    const transport = factory()
    this.transport = transport
    transport.onData((chunk) => {
      if (transport === this.transport) this.consumeStdout(chunk)
    })
    transport.onStderr((line) => {
      if (transport === this.transport) this.log('info', `[daemon] ${line}`)
    })
    transport.onError((error) => {
      if (transport !== this.transport) return
      this.log('error', `[live] daemon 进程错误：${error.message}`)
      if (this.readySettle) {
        const settle = this.readySettle
        this.readySettle = null
        this.clearReadyTimer()
        settle('closed')
      }
    })
    transport.onClose((code) => this.handleClose(transport, code))
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
  }

  private destroyTransport(): void {
    const transport = this.transport
    this.transport = null
    if (!transport) return
    try {
      transport.end()
    } catch {
      /* 已退出 */
    }
    try {
      transport.kill()
    } catch {
      /* 已退出 */
    }
  }

  private consumeStdout(chunk: string): void {
    this.lineBuf += chunk
    let idx = this.lineBuf.indexOf('\n')
    while (idx >= 0) {
      const line = this.lineBuf.slice(0, idx).replace(/\r$/, '')
      this.lineBuf = this.lineBuf.slice(idx + 1)
      this.handleLine(line)
      idx = this.lineBuf.indexOf('\n')
    }
    if (this.lineBuf.length > 1024 * 1024) this.lineBuf = this.lineBuf.slice(-1024 * 1024)
  }

  private handleLine(line: string): void {
    const frame = parseLiveFrame(line)
    if (!frame) {
      const text = line.trim()
      if (text) this.log('info', `[daemon] ${text}`)
      return
    }

    if (frame.kind === 'resp') {
      if (frame.requestId === null) {
        this.log('info', '[daemon] 响应缺少关联 requestId，已丢弃。')
        return
      }
      const waiter = this.waiters.get(frame.requestId)
      if (!waiter) return
      this.waiters.delete(frame.requestId)
      clearTimeout(waiter.timer)
      // 成功响应带回的状态快照入库，供 state 事件合并视图使用。
      const status = normalizeStatus(frame.result)
      if (status) this.lastStatus = status
      waiter.resolve(frame)
      return
    }

    if (frame.kind === 'bye') {
      this.log('info', `[daemon] 收到 bye 诊断帧（${frame.clean ? '干净' : '异常'}退出），不转发 live 平面。`)
      return
    }

    if (frame.kind === 'ready') {
      this.startupMs = frame.startupMs
      const settle = this.readySettle
      if (settle) {
        this.readySettle = null
        this.clearReadyTimer()
        settle('ready')
      }
      return
    }

    // 事件帧：按平面分派；seq 水位拦截乱序 / 过期帧。
    if (frame.type === 'cues') {
      if (frame.seq <= this.lastCuesSeq) return
      this.lastCuesSeq = frame.seq
      const cues = Array.isArray(frame.payload.cues)
        ? frame.payload.cues.map((item) => normalizeCue(item))
        : []
      const newest = asFiniteNumber(frame.payload.newest)
      const payload: LiveCuesEvent = {
        type: 'live:cues',
        seq: frame.seq,
        ts: asString(frame.payload.ts) || new Date().toISOString(),
        cues,
        newest: newest === null ? frame.seq : Math.round(newest)
      }
      this.deps.onCues?.(payload)
      return
    }

    if (frame.type === 'error' || frame.type === 'drop') {
      if (frame.seq <= this.lastLogSeq) return
      this.lastLogSeq = frame.seq
      const level: LiveLogEvent['level'] = frame.type === 'error' ? 'err' : 'warn'
      const payload: LiveLogEvent = {
        type: 'live:log',
        seq: frame.seq,
        ts: asString(frame.payload.ts) || new Date().toISOString(),
        scope: 'live',
        level,
        message: asString(frame.payload.message) || (frame.type === 'error' ? '服务异常。' : '队列丢段。')
      }
      this.deps.onLog?.(payload)
      return
    }

    if (frame.type === 'deps_progress') {
      if (frame.seq <= this.lastLogSeq) return
      this.lastLogSeq = frame.seq
      const progress = normalizeDepsProgress(frame.payload)
      if (!progress) {
        this.log('warn', '[live] 收到无法解析的 deps_progress 事件，已忽略。')
        return
      }
      const payload: LiveLogEvent = {
        type: 'live:log',
        seq: frame.seq,
        ts: asString(frame.payload.ts) || new Date().toISOString(),
        scope: 'live',
        level: progress.stage === 'error' ? 'err' : progress.stage === 'done' ? 'ok' : 'info',
        message: progress.message,
        progress
      }
      this.deps.onLog?.(payload)
      return
    }

    // started / stopped / source_switched / config → state 合并视图。
    if (frame.seq <= this.lastStateSeq) return
    this.lastStateSeq = frame.seq
    if (!this.lastStatus) {
      // 尚未取得任何状态快照：不伪造 ready，只记诊断，待下一次响应带回 status。
      this.log('info', `[daemon] 收到 ${frame.type} 事件，但尚无状态快照，跳过 state 广播。`)
      return
    }
    const payload: LiveStateEvent = {
      type: 'live:state',
      seq: frame.seq,
      ts: asString(frame.payload.ts) || new Date().toISOString(),
      status: this.lastStatus
    }
    this.deps.onState?.(payload)
  }

  /** 就绪后崩溃 / 超宽限退出的统一入口（只处理当前 transport 的 close）。 */
  private handleClose(transport: LiveTransport, code: number | null): void {
    if (transport !== this.transport) return
    if (this.terminating) return
    this.lastCloseCode = code

    if (this.readySettle) {
      const settle = this.readySettle
      this.readySettle = null
      this.clearReadyTimer()
      settle('closed')
      return
    }
    if (this.currentState !== 'ready' && this.currentState !== 'restarting') return

    const verdict = classifyClose(code)
    if (verdict.kind === 'config' || verdict.kind === 'clean') {
      this.failWaiters(`live daemon 已退出（code=${code ?? 'null'}）。`)
      this.currentState = 'failed'
      const reason = this.configFailureReason(verdict)
      this.errorMessage = reason
      this.failureCode = verdict.kind === 'config' ? verdict.errorCode : 'engine-error'
      this.log('error', `[live] ${reason}`)
      return
    }

    this.failWaiters(`live 进程已退出（code=${code ?? 'null'}）。`)
    const limit = this.restartLimit
    if (this.restarts >= limit) {
      this.currentState = 'failed'
      const reason = `live 进程崩溃且已达到重启上限（${limit} 次），不再自动重启。`
      this.errorMessage = reason
      this.failureCode = 'engine-error'
      this.log('error', `[live] ${reason}`)
      return
    }
    this.restarts += 1
    this.currentState = 'restarting'
    this.log('warn', `[live] 进程崩溃（code=${code ?? 'null'}），第 ${this.restarts}/${limit} 次自动重启。`)
    const previous = this.activeReady ?? Promise.resolve()
    this.activeReady = previous.then(
      () => this.startCycle(),
      () => this.startCycle()
    )
  }

  private configFailureReason(verdict: CloseVerdict): string {
    if (verdict.kind === 'config') {
      if (verdict.errorCode === 'already-running') {
        return `另一个 live daemon 实例正在运行（单实例冲突，退出码 ${verdict.exitCode ?? 2}），不再自动重启。`
      }
      return `live daemon 拒绝在生产状态上启动（refuse-prod-state，退出码 ${verdict.exitCode ?? 3}），不再自动重启。`
    }
    return `live daemon 干净退出（code=${verdict.exitCode ?? 'null'}），不再自动重启。`
  }

  private failWaiters(message: string): void {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new LiveDaemonError('daemon-down', message))
    }
    this.waiters.clear()
  }

  /* ---------------- 请求 / 响应关联（按 requestId） ---------------- */

  private async rpc(
    op: LiveOp,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<LiveRespFrame> {
    await this.ensureStarted()
    const transport = this.transport
    if (!transport || this.currentState !== 'ready') {
      throw new LiveDaemonError('daemon-down', 'live daemon 未就绪。')
    }
    const requestId = randomUUID()
    return new Promise<LiveRespFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(requestId)
        reject(new LiveDaemonError('timeout', `live daemon「${op}」请求超时（${timeoutMs} ms）。`))
      }, timeoutMs)
      this.waiters.set(requestId, { resolve, reject, timer })
      const sent = transport.write(JSON.stringify({ version: '1.0.0', requestId, op, params }))
      if (!sent) {
        this.waiters.delete(requestId)
        clearTimeout(timer)
        reject(new LiveDaemonError('daemon-down', 'live daemon 管道写入失败（进程可能已退出）。'))
      }
    })
  }

  /* ---------------- 对外能力 ---------------- */

  /** live:command 统一入口：本地校验 → rpc → 结果映射。绝不伪造成功。 */
  async command(action: LiveCommandAction): Promise<LiveCommandResult> {
    const parsed = parseAction(action, this.requestTimeoutMs, this.depsInstallTimeoutMs)
    if (!parsed.ok) return parsed.error
    try {
      const resp = await this.rpc(parsed.op, parsed.params, parsed.timeoutMs)
      return respToResult(resp)
    } catch (error) {
      return this.commandErrorResult(error)
    }
  }

  private commandErrorResult(error: unknown): LiveCommandResult {
    if (error instanceof LiveDaemonError) {
      if (error.code === 'timeout') {
        return failedEnvelope('timeout', 'timeout', error.message, true)
      }
      if (error.code === 'already-running') {
        return failedEnvelope('failed', 'already-running', error.message, false)
      }
      if (error.code === 'not-configured' || error.code === 'spawn-failed' || error.code === 'engine-error') {
        return failedEnvelope('failed', 'engine-error', error.message, false)
      }
      if (error.code === 'daemon-down') {
        const configCode =
          this.failureCode === 'already-running' ? 'already-running' : null
        return failedEnvelope(
          'failed',
          configCode ?? 'internal',
          error.message,
          configCode === null
        )
      }
      return failedEnvelope('failed', 'internal', error.message, true)
    }
    return failedEnvelope(
      'failed',
      'internal',
      error instanceof Error ? error.message : 'live 命令执行异常。',
      false
    )
  }

  /**
   * 退出收口：quit 帧 → stdin EOF → 宽限 1.5s → killProcessTree。
   * 幂等：无 transport 且 idle 时为空操作；failed 状态也会复位到 idle。
   */
  async dispose(reason = '应用退出'): Promise<void> {
    const transport = this.transport
    if (!transport && this.currentState === 'idle') return
    this.terminating = true
    if (this.readySettle) {
      const settle = this.readySettle
      this.readySettle = null
      this.clearReadyTimer()
      settle('closed')
    }
    this.failWaiters('live 正在关闭，未完成的请求已丢弃。')
    this.activeReady = null
    if (transport) {
      try {
        transport.write(JSON.stringify({ version: '1.0.0', requestId: randomUUID(), op: 'live.quit', params: {} }))
      } catch {
        /* 管道可能已断 */
      }
      try {
        transport.end()
      } catch {
        /* stdin 可能已关 */
      }
      await this.sleep(this.quitGraceMs)
      try {
        transport.kill()
      } catch {
        /* 进程可能已退出 */
      }
      await this.sleep(TERMINATE_POST_KILL_MS)
    }
    this.transport = null
    this.currentState = 'idle'
    this.errorMessage = null
    this.failureCode = null
    this.restarts = 0
    this.terminating = false
    this.log('info', `[live] daemon 已终止（${reason}）。`)
  }

  /* ---------------- 私有杂项 ---------------- */

  private resolveLaunch(): LiveLaunchConfig {
    if (this.deps.launch) return this.deps.launch
    return resolveLiveLaunchConfig()
  }

  private get launchConfig(): LiveLaunchConfig {
    const config = this.resolveLaunch()
    this.lastLaunch = { executable: config.executable, argv: buildLiveArgv(config), root: config.root }
    return config
  }

  private get readyTimeoutMs(): number {
    return this.deps.readyTimeoutMs ?? LIVE_READY_TIMEOUT_MS
  }

  private get requestTimeoutMs(): number {
    return this.deps.requestTimeoutMs ?? LIVE_REQUEST_TIMEOUT_MS
  }

  private get depsInstallTimeoutMs(): number {
    return this.deps.depsInstallTimeoutMs ?? LIVE_DEPS_INSTALL_TIMEOUT_MS
  }

  private get restartLimit(): number {
    return this.deps.restartLimit ?? LIVE_RESTART_LIMIT
  }

  private get quitGraceMs(): number {
    return this.deps.quitGraceMs ?? LIVE_QUIT_GRACE_MS
  }

  private describeOutcome(outcome: ReadyOutcome): string {
    return outcome === 'timeout' ? '握手超时' : '进程提前退出'
  }

  private log(level: 'info' | 'warn' | 'error', text: string): void {
    this.deps.log?.('live', text, level)
  }
}

/** 响应帧 → 命令信封；失败 error 结构缺省按 internal 兜底，绝不静默丢失败。 */
function respToResult(resp: LiveRespFrame): LiveCommandResult {
  if (resp.ok) {
    return { ok: true, status: 'ok', error: null, result: (resp.result ?? null) as LiveOpResult }
  }
  const error: LiveServiceError = resp.error ?? {
    code: 'internal',
    message: 'live daemon 返回失败，但未提供错误信息。',
    detail: null,
    retryable: false
  }
  const status = resp.status === 'timeout' || resp.status === 'canceled' ? resp.status : 'failed'
  return { ok: false, status, error }
}

/* ------------------------------------------------------------------ *
 * 单例（照 pipeline-daemon 生命周期模式：feature 装配时配置，退出 terminate）
 * ------------------------------------------------------------------ */

let singleton: LiveDaemonService | null = null

/** 启动时配置单例（必须在首次使用前调用；重复调用直接替换）。 */
export function configureLiveDaemon(deps: LiveDaemonDeps): void {
  singleton = new LiveDaemonService(deps)
}

/** 取单例（未配置时按缺省依赖惰性创建，生产路径应由 index.ts 先 configure）。 */
export function getLiveDaemon(): LiveDaemonService {
  if (!singleton) singleton = new LiveDaemonService()
  return singleton
}

/** 应用退出钩子：terminate daemon（幂等）。 */
export function terminateLiveDaemon(reason?: string): Promise<void> {
  if (!singleton) return Promise.resolve()
  return singleton.dispose(reason)
}

/** 测试隔离：丢弃单例（不 dispose；测试自行管理 transport）。 */
export function resetLiveDaemonForTest(): void {
  singleton = null
}

/** live:command handler 的便捷入口。 */
export function liveCommand(action: LiveCommandAction): Promise<LiveCommandResult> {
  return getLiveDaemon().command(action)
}
