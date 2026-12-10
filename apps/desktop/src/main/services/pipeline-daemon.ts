// @version 4.22.5

/**
 * 流水线 daemon 客户端（常驻 stdio JSON 行协议；Round8 B-2 supervisor）。
 *
 * 协议冻结依据 docs/round8/b-2-interface-freeze.md §3 与 contracts/pipeline-service.schema.json：
 * - TS → daemon 请求帧 {version, requestId, op, params}；
 * - 响应帧 {version, requestId, op, ok, status, error, result}，按 requestId 关联；
 * - 事件帧：ready（含 startupMs）/ pipeline:state（差分，seq 单调）/ pipeline:log（逐条）/ bye；
 * - 退出码：0 干净退出；1 崩溃；2 already-running（单实例冲突）；3 refuse-prod-state（配置性拒绝）。
 *
 * 生命周期（ADR D3 / D4 / D8 / D9 / D10）：
 * - 崩溃重启预算 ≤3（PIPELINE_RESTART_LIMIT）归本 TS supervisor；daemon 自身不重启；
 * - 0 干净退出不重启；2 / 3 配置性失败不重启，直接 failed；1 或其他非零计一次重启；
 * - 页面卸载不 terminate；只有应用退出钩子（terminatePipelineDaemon）与 dispose() 收口；
 * - quit 帧 → stdin EOF → 1.5s 宽限 → killProcessTree（照 player-daemon 收口教训）；
 * - spawn 参数白名单：产品命令行永不含 --fake-stages / --allow-prod-state（D8）；
 *   测试隔离参数只能经显式注入的 launch（testIsolation 标记）带入。
 *
 * 与 player-daemon.ts 同构：transport 可注入（单测用 fake，不 spawn 真 Python）；
 * 生产 transport 复用 python-cli 的根目录发现 / 解释器解析 / killProcessTree。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'

import type {
  PipelineCommandAction,
  PipelineCommandResult,
  PipelineErrorCode,
  PipelineLogEvent,
  PipelineOp,
  PipelineOpResult,
  PipelineServiceError,
  PipelineStateEvent,
  PipelineStatus
} from '../../shared/types'
import {
  PYTHON_ROOT_ENV,
  defaultPythonExecutable,
  getPythonCliOverrides,
  killProcessTree
} from './python-cli'

/** 崩溃重启上限（ADR D3：≤3 次，归 TS supervisor）。 */
export const PIPELINE_RESTART_LIMIT = 3
/** ready 握手超时（B-1 冷启动实测 878–1053ms，留余量）。 */
export const PIPELINE_READY_TIMEOUT_MS = 15000
/** 普通请求超时。 */
export const PIPELINE_REQUEST_TIMEOUT_MS = 15000
/** 退出收口：quit 后等待进程自行退出的宽限。 */
export const PIPELINE_QUIT_GRACE_MS = 1500
/** killProcessTree 之后的回收等待。 */
const TERMINATE_POST_KILL_MS = 300
/** pipeline daemon 入口覆盖环境变量。 */
export const PIPELINE_SERVICE_ENTRY_ENV = 'VT_PIPELINE_SERVICE_ENTRY'

/** daemon 确定性退出码（与 _pipeline_daemon.py EXIT_* 对齐）。 */
const EXIT_OK = 0
const EXIT_CRASH = 1
const EXIT_ALREADY_RUNNING = 2
const EXIT_REFUSE_PROD_STATE = 3

/** 产品 spawn 命令行永不允许出现的旗标（D8；仅测试隔离 launch 可带）。 */
const FORBIDDEN_PROD_FLAGS = ['--fake-stages', '--allow-prod-state'] as const

export type PipelineDaemonState = 'idle' | 'starting' | 'ready' | 'restarting' | 'failed'

/** supervisor 内部错误码（映射到 PipelineErrorCode 时按 commandErrorResult 口径转换）。 */
export type PipelineSupervisorErrorCode =
  | 'not-configured'
  | 'spawn-failed'
  | 'engine-error'
  | 'timeout'
  | 'daemon-down'
  | 'already-running'
  | 'refuse-prod-state'

/** daemon 调用的显式错误：code 供命令结果映射，message 已是可读中文。 */
export class PipelineDaemonError extends Error {
  readonly code: PipelineSupervisorErrorCode

  constructor(code: PipelineSupervisorErrorCode, message: string) {
    super(message)
    this.name = 'PipelineDaemonError'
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
export interface PipelineTransport {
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

export type PipelineTransportFactory = () => PipelineTransport

/** daemon 启动参数（显式注入优先；缺省按 python-cli 配置 + 环境变量解析）。 */
export interface PipelineLaunchConfig {
  /** Python 工程根（spawn 的 cwd）。 */
  root: string
  /** 解释器绝对路径或 PATH 命令名。 */
  executable: string
  /** _pipeline_daemon.py 入口绝对路径。 */
  entry: string
  /** 测试专用：数据根（--data-root）；生产默认不传，由 Python 解析同源 DATA_DIR。 */
  dataRoot?: string
  /** 测试专用：--state-file 覆盖。 */
  stateFile?: string
  /** 应用会话标识（生产由 supervisor 每次启动生成；测试可缺省）。 */
  sessionId?: string
  /** 测试专用：fake 执行体（产品命令行永不含，D8）。 */
  fakeStages?: boolean
  /** 测试专用：豁免位（产品永不含，D8）。 */
  allowProdState?: boolean
  /** 测试隔离标记：仅显式注入 launch 时才允许携带 fake-stages / allow-prod-state。 */
  testIsolation?: boolean
  /** 追加环境变量（继承生产 env）。 */
  env?: NodeJS.ProcessEnv
}

/**
 * 冻结依赖面（b-2 §3）：onState / onLog 转发到渲染平面，log 写主进程日志。
 * transport / launch / 超时等装配项为内部扩展依赖，不进冻结签名。
 */
export interface PipelineDaemonDeps {
  /** pipeline:state 差分事件 → 渲染层转发。 */
  onState: (payload: PipelineStateEvent) => void
  /** pipeline:log 事件 → 渲染层转发（逐条不合并）。 */
  onLog: (payload: PipelineLogEvent) => void
  /** 主进程日志出口（supervisor 自身诊断，非 daemon 业务日志）。 */
  log?: (scope: string, text: string, level?: 'info' | 'warn' | 'error') => void
}

/** 内部装配依赖（测试注入 transport / launch / 时钟；生产路径缺省解析）。 */
export interface PipelineDaemonInternalDeps extends Omit<PipelineDaemonDeps, 'onState' | 'onLog'> {
  onState?: (payload: PipelineStateEvent) => void
  onLog?: (payload: PipelineLogEvent) => void
  transport?: PipelineTransportFactory
  launch?: PipelineLaunchConfig | null
  readyTimeoutMs?: number
  requestTimeoutMs?: number
  restartLimit?: number
  quitGraceMs?: number
  sleep?: (ms: number) => Promise<void>
}

/* ------------------------------------------------------------------ *
 * wire 帧解析（行分隔 JSON；非 JSON / 协议不合法的行降级为诊断日志）
 * ------------------------------------------------------------------ */

type PipelineRespFrame = {
  kind: 'resp'
  requestId: string | null
  op: string | null
  ok: boolean
  status: string
  error: PipelineServiceError | null
  result: unknown
}

type PipelineReadyFrame = {
  kind: 'ready'
  pid: number | undefined
  protocol: string
  startupMs: number | null
  stateFile: string
  fakeStages: boolean
}

type PipelineStateFrame = {
  kind: 'state'
  seq: number
  ts: string
  changed: Record<string, unknown>
  removed: string[]
}

type PipelineLogFrame = {
  kind: 'log'
  seq: number
  ts: string
  scope: 'pipeline'
  level: PipelineLogEvent['level']
  message: string
}

type PipelineByeFrame = { kind: 'bye'; clean: boolean }

type ParsedPipelineFrame =
  | PipelineRespFrame
  | PipelineReadyFrame
  | PipelineStateFrame
  | PipelineLogFrame
  | PipelineByeFrame
  | null

const PIPELINE_ERROR_CODES: ReadonlySet<string> = new Set([
  'invalid-request',
  'invalid-url',
  'job-not-found',
  'workers-out-of-range',
  'engine-error',
  'refuse-prod-state',
  'already-running',
  'timeout',
  'canceled',
  'internal'
])

const LOG_LEVELS: ReadonlySet<string> = new Set(['dim', 'info', 'ok', 'warn', 'err'])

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

function parseServiceError(record: Record<string, unknown>): PipelineServiceError | null {
  const errorRecord = asRecord(record.error)
  if (!errorRecord) return null
  const rawCode = asString(errorRecord.code)
  const code = PIPELINE_ERROR_CODES.has(rawCode) ? (rawCode as PipelineErrorCode) : 'internal'
  const message = asString(errorRecord.message) || '流水线服务返回失败。'
  const detail = typeof errorRecord.detail === 'string' ? errorRecord.detail : null
  const retryable = errorRecord.retryable === true
  return { code, message, detail, retryable }
}

/** 解析 daemon 单行输出；不属于已知帧类型返回 null（调用方降级为诊断日志）。 */
export function parsePipelineFrame(line: string): ParsedPipelineFrame {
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

  if (event === 'ready') {
    const startupMs = asFiniteNumber(record.startupMs)
    return {
      kind: 'ready',
      pid: typeof record.pid === 'number' && Number.isInteger(record.pid) ? record.pid : undefined,
      protocol: asString(record.protocol),
      startupMs,
      stateFile: asString(record.stateFile),
      fakeStages: record.fakeStages === true
    }
  }

  if (event === 'bye') {
    return { kind: 'bye', clean: record.clean === true }
  }

  if (type === 'pipeline:state') {
    const seq = asFiniteNumber(record.seq)
    const changed = asRecord(record.changed)
    if (seq === null || seq < 1 || !changed) return null
    return {
      kind: 'state',
      seq: Math.round(seq),
      ts: asString(record.ts),
      changed,
      removed: asStringArray(record.removed)
    }
  }

  if (type === 'pipeline:log') {
    const seq = asFiniteNumber(record.seq)
    const message = asString(record.message)
    if (seq === null || seq < 1 || !message) return null
    const rawLevel = asString(record.level)
    const level = LOG_LEVELS.has(rawLevel) ? (rawLevel as PipelineLogEvent['level']) : 'info'
    return {
      kind: 'log',
      seq: Math.round(seq),
      ts: asString(record.ts),
      scope: 'pipeline',
      level,
      message
    }
  }

  // 响应信封：event==='resp' 或带 version + requestId 的成功/失败信封。
  const isResp = event === 'resp' || (typeof record.version === 'string' && record.requestId !== undefined)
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
 * 启动参数解析（照 player-daemon / library-python 入口候选模式；不写死本机路径）
 * ------------------------------------------------------------------ */

interface EntryCandidate {
  label: string
  path: string
}

function pipelineEntryCandidates(
  root: string,
  env: NodeJS.ProcessEnv,
  overrides: { entry?: string }
): EntryCandidate[] {
  const candidates: EntryCandidate[] = []
  const override = (overrides.entry || '').trim()
  if (override && /(?:^|[\\/])_pipeline_daemon\.py$/.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }
  const envEntry = (env[PIPELINE_SERVICE_ENTRY_ENV] || '').trim()
  if (envEntry) {
    candidates.push({ label: PIPELINE_SERVICE_ENTRY_ENV, path: path.resolve(envEntry) })
  }
  candidates.push({
    label: '默认入口',
    path: path.join(root, 'src', 'features', '_pipeline_daemon.py')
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
 * 解析 daemon 启动参数：root / executable 与 python-cli 共用显式配置与环境变量；
 * 未配置 / 入口缺失抛 PipelineDaemonError（不猜测路径）。
 * 生产解析结果永不含 dataRoot / stateFile / fakeStages / allowProdState。
 */
export function resolvePipelineLaunchConfig(env: NodeJS.ProcessEnv = process.env): PipelineLaunchConfig {
  const overrides = getPythonCliOverrides()
  const rawRoot = (overrides.root || env[PYTHON_ROOT_ENV] || '').trim()
  if (!rawRoot) {
    throw new PipelineDaemonError(
      'not-configured',
      `未配置 Python 根目录：请设置环境变量 ${PYTHON_ROOT_ENV}，或在启动时调用 configurePythonCli({ root })。`
    )
  }
  const root = path.resolve(rawRoot)
  if (!fs.existsSync(root)) {
    throw new PipelineDaemonError('not-configured', `Python 根目录不存在：${root}。`)
  }

  const executable = (overrides.executable || env['VT_PYTHON_EXE'] || defaultPythonExecutable(root)).trim()

  const candidates = pipelineEntryCandidates(root, env, overrides)
  const entry = candidates.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = candidates.map((candidate) => `- ${candidate.label}: ${candidate.path}`).join('\n')
    throw new PipelineDaemonError(
      'spawn-failed',
      `流水线 daemon 入口不存在（可通过 ${PIPELINE_SERVICE_ENTRY_ENV} 指定入口）。已检查：\n${checked}`
    )
  }

  return { root, executable, entry, ...(overrides.env ? { env: overrides.env } : {}) }
}

/** 由 launch 配置构造 spawn argv（不含 shell 拼接；参数逐项入数组）。 */
export function buildPipelineArgv(launch: PipelineLaunchConfig): string[] {
  const argv: string[] = [launch.entry]
  if (launch.dataRoot) argv.push('--data-root', launch.dataRoot)
  if (launch.stateFile) argv.push('--state-file', launch.stateFile)
  if (launch.sessionId) argv.push('--session-id', launch.sessionId)
  if (launch.fakeStages) argv.push('--fake-stages')
  if (launch.allowProdState) argv.push('--allow-prod-state')
  return argv
}

/** 产品启动参数白名单：出现禁带旗标即拒启（D8）。 */
export function assertProductionArgvAllowed(argv: readonly string[]): void {
  const forbidden = argv.filter((arg) => (FORBIDDEN_PROD_FLAGS as readonly string[]).includes(arg))
  if (forbidden.length > 0) {
    throw new PipelineDaemonError(
      'spawn-failed',
      `产品 spawn 参数不得包含 ${forbidden.join(' / ')}（仅测试隔离 launch 可带）。`
    )
  }
}

/** 生产 transport 工厂：argv 与环境照 player-daemon 口径（显式 UTF-8）。 */
export function createChildTransport(launch: PipelineLaunchConfig): PipelineTransport {
  const argv = buildPipelineArgv(launch)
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
    throw new PipelineDaemonError(
      'spawn-failed',
      `无法启动流水线 daemon（${launch.executable}）：${(error as Error).message}`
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
  | { ok: true; op: PipelineOp; params: Record<string, unknown>; timeoutMs: number }
  | { ok: false; error: PipelineCommandResult }

function failedEnvelope(
  status: 'failed' | 'timeout' | 'canceled',
  code: PipelineErrorCode,
  message: string,
  retryable: boolean,
  detail: string | null = null
): PipelineCommandResult {
  return { ok: false, status, error: { code, message, detail, retryable } }
}

function parseAction(
  action: PipelineCommandAction,
  defaultTimeoutMs: number
): ParsedAction {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return { ok: false, error: failedEnvelope('failed', 'invalid-request', '流水线命令必须是对象。', false) }
  }
  switch (action.op) {
    case 'pipeline.start': {
      const params: Record<string, unknown> = {}
      if (action.params?.igniteExisting !== undefined) {
        if (typeof action.params.igniteExisting !== 'boolean') {
          return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'igniteExisting 必须是布尔值。', false) }
        }
        params.igniteExisting = action.params.igniteExisting
      }
      return { ok: true, op: action.op, params, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.status':
      return { ok: true, op: action.op, params: {}, timeoutMs: defaultTimeoutMs }
    case 'pipeline.addLink': {
      const url = typeof action.params?.url === 'string' ? action.params.url.trim() : ''
      if (!url) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'addLink 命令缺少链接地址。', false) }
      }
      return { ok: true, op: action.op, params: { url }, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.addInput': {
      const paths = action.params?.paths
      if (!Array.isArray(paths) || paths.length === 0
        || paths.some((item) => typeof item !== 'string' || !item.trim())) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'addInput 命令的 paths 必须是非空字符串数组。', false) }
      }
      return {
        ok: true,
        op: action.op,
        params: { paths: paths.map((item) => item.trim()) },
        timeoutMs: defaultTimeoutMs
      }
    }
    case 'pipeline.addText': {
      const text = typeof action.params?.text === 'string' ? action.params.text.trim() : ''
      if (!text) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'addText 命令缺少文本内容。', false) }
      }
      return { ok: true, op: action.op, params: { text }, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.retry': {
      const jobId = typeof action.params?.jobId === 'string' ? action.params.jobId.trim() : ''
      if (!jobId) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'retry 命令缺少 jobId。', false) }
      }
      const params: Record<string, unknown> = { jobId }
      const stage = action.params?.stage
      if (stage !== undefined && stage !== null) {
        if (typeof stage !== 'string') {
          return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'stage 必须是字符串或 null。', false) }
        }
        params.stage = stage
      }
      return { ok: true, op: action.op, params, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.cancel': {
      const jobId = typeof action.params?.jobId === 'string' ? action.params.jobId.trim() : ''
      if (!jobId) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'cancel 命令缺少 jobId。', false) }
      }
      return { ok: true, op: action.op, params: { jobId }, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.clear':
      return { ok: true, op: action.op, params: {}, timeoutMs: defaultTimeoutMs }
    case 'pipeline.scan':
      return { ok: true, op: action.op, params: {}, timeoutMs: defaultTimeoutMs }
    case 'pipeline.setAuto': {
      if (typeof action.params?.flag !== 'boolean') {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'setAuto 命令的 flag 必须是布尔值。', false) }
      }
      return { ok: true, op: action.op, params: { flag: action.params.flag }, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.setWorkers': {
      const workers = action.params?.workers
      if (typeof workers !== 'number' || !Number.isInteger(workers) || workers < 1 || workers > 8) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'workers 必须是 1–8 的整数。', false) }
      }
      return { ok: true, op: action.op, params: { workers }, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.setAsrWorkers':
    case 'pipeline.setCalibWorkers':
    case 'pipeline.setDownloadWorkers':
    case 'pipeline.setPublishWorkers':
    case 'pipeline.setOutputWorkers': {
      const workers = action.params?.workers
      if (typeof workers !== 'number' || !Number.isInteger(workers) || workers < 1 || workers > 8) {
        return { ok: false, error: failedEnvelope('failed', 'invalid-request', 'workers 必须是 1–8 的整数。', false) }
      }
      return { ok: true, op: action.op, params: { workers }, timeoutMs: defaultTimeoutMs }
    }
    case 'pipeline.quit':
      return { ok: true, op: action.op, params: {}, timeoutMs: defaultTimeoutMs }
    default:
      return {
        ok: false,
        error: failedEnvelope(
          'failed',
          'invalid-request',
          '未知的流水线命令 op（冻结集：start / status / addLink / addInput / addText / retry / cancel / clear / scan / setAuto / setWorkers / setAsrWorkers / setCalibWorkers / setDownloadWorkers / setPublishWorkers / setOutputWorkers / quit）。',
          false
        )
      }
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
  readonly resolve: (frame: PipelineRespFrame) => void
  readonly reject: (error: PipelineDaemonError) => void
  readonly timer: NodeJS.Timeout
}

/** 退出码 → 重启判定（ADR D3 / b-1-report §6）：0 干净退出；2/3 配置性失败；1 及其他非零计崩溃。 */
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

export class PipelineDaemonService {
  private readonly deps: PipelineDaemonInternalDeps
  private readonly sleep: (ms: number) => Promise<void>
  private transport: PipelineTransport | null = null
  private currentState: PipelineDaemonState = 'idle'
  private errorMessage: string | null = null
  /** failed 终态对应的 supervisor 错误码（配置性失败透传 already-running / refuse-prod-state）。 */
  private failureCode: PipelineSupervisorErrorCode | null = null
  private lineBuf = ''
  private readonly waiters = new Map<string, PendingRequest>()
  private restarts = 0
  private terminating = false
  /** 当前 spawn→ready 周期（含崩溃重启链）；终态 ready / failed 后保留，dispose 时清空。 */
  private activeReady: Promise<void> | null = null
  private readySettle: ((outcome: ReadyOutcome) => void) | null = null
  private readyTimer: NodeJS.Timeout | null = null
  /** 最近一次 close 退出码（startCycle 据此区分干净退出 / 配置性失败 / 崩溃）。 */
  private lastCloseCode: number | null = null
  /** state 帧 seq 水位：乱序 / 过期帧丢弃（D9）；新 transport 周期复位。 */
  private lastStateSeq = 0
  /** 应用会话 id：本次 Electron 进程内固定，daemon 崩溃重启沿用；重开应用换新。 */
  private readonly sessionId = randomUUID()
  /** ready 帧带回的冷启动耗时（只记录，不设阈值）。 */
  private startupMs: number | null = null

  constructor(deps: PipelineDaemonInternalDeps = {}) {
    this.deps = {
      ...deps,
      onState: deps.onState ?? (() => {}),
      onLog: deps.onLog ?? (() => {})
    }
    this.sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  }

  /** 冻结门面：当前 daemon 状态。 */
  get state(): PipelineDaemonState {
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

  /** 就绪后返回 true；未就绪先走 spawn→ready 握手（单飞；含崩溃重启）。 */
  private ensureStarted(): Promise<void> {
    if (this.currentState === 'ready') return Promise.resolve()
    if (this.terminating) {
      return Promise.reject(new PipelineDaemonError('daemon-down', '流水线正在关闭，无法开始新的会话。'))
    }
    if (this.activeReady) return this.activeReady
    if (this.currentState === 'failed') {
      return Promise.reject(
        new PipelineDaemonError(
          'daemon-down',
          '流水线 daemon 处于失败状态（已达崩溃重启上限或启动失败）；先 dispose 才能重新尝试。'
        )
      )
    }
    this.activeReady = this.startCycle()
    return this.activeReady
  }

  /**
   * 懒启动（幂等）：首屏后触发；失败降级不阻塞窗口，command() 随后返回失败信封。
   */
  start(): void {
    void this.ensureStarted().catch(() => {
      /* 终态 failed；诊断已落 lastError / 主进程日志，不向上抛 */
    })
  }

  /**
   * 崩溃重启上限内的 spawn→ready 循环。
   * attachTransport 抛出的 not-configured / spawn-failed 不可恢复，直接置 failed。
   */
  private async startCycle(): Promise<void> {
    const limit = this.restartLimit
    try {
      for (;;) {
        const outcome = await this.spawnAndAwait()
        if (outcome === 'ready') {
          this.currentState = 'ready'
          this.failureCode = null
          const startup = this.startupMs === null ? '?' : `${this.startupMs}ms`
          this.log('info', `[流水线] daemon 已就绪（pid=${this.transport?.pid ?? '?'}，启动耗时 ${startup}）。`)
          return
        }
        if (this.terminating) return
        const verdict = classifyClose(this.lastCloseCode)
        if (verdict.kind === 'config' || verdict.kind === 'clean') {
          this.currentState = 'failed'
          const reason = this.configFailureReason(verdict)
          this.errorMessage = reason
          this.failureCode = verdict.kind === 'config' ? verdict.errorCode : 'engine-error'
          throw new PipelineDaemonError(this.failureCode, reason)
        }
        if (this.restarts >= limit) {
          this.currentState = 'failed'
          const reason = `流水线 daemon 连续 ${this.restarts + 1} 次未就绪（${this.describeOutcome(outcome)}，退出码 ${this.lastCloseCode ?? 'null'}），已放弃自动重启。`
          this.errorMessage = reason
          this.failureCode = 'engine-error'
          throw new PipelineDaemonError('engine-error', reason)
        }
        this.restarts += 1
        this.log(
          'warn',
          `[流水线] daemon 未就绪（${this.describeOutcome(outcome)}，退出码 ${this.lastCloseCode ?? 'null'}），第 ${this.restarts}/${limit} 次重启。`
        )
        this.destroyTransport()
      }
    } catch (error) {
      this.currentState = 'failed'
      if (error instanceof PipelineDaemonError && !this.failureCode) {
        this.failureCode = error.code
      }
      if (!this.errorMessage) {
        this.errorMessage = error instanceof Error ? error.message : '流水线 daemon 启动失败。'
      }
      throw error
    }
  }

  /** 单次 spawn + ready 握手；closed / timeout 返回给上层按重启处理。 */
  private async spawnAndAwait(): Promise<ReadyOutcome> {
    // transport 注入（fake 单测）时不解析环境；生产在此解析 launch 配置。
    if (!this.deps.transport) this.resolveLaunch() // 提前把配置错误变成不可恢复失败
    this.attachTransport()
    this.currentState = 'starting'
    return new Promise<ReadyOutcome>((resolve) => {
      this.readySettle = resolve
      const timeout = this.readyTimeoutMs
      if (timeout > 0) {
        // 定时器保持 ref 句柄：ready 帧到达 / 超时 / dispose 都会 clearReadyTimer，
        // 不会残留；若 unref，fake transport 单测环境下事件循环提前排空，超时定时器永不触发。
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
      this.deps.transport ?? ((): PipelineTransport => createChildTransport(this.launchConfig))
    this.lineBuf = ''
    this.lastStateSeq = 0
    this.lastCloseCode = null
    const transport = factory()
    this.transport = transport
    // 数据 / stderr 回调同样按 transport 身份过滤，避免旧进程的残留帧污染新周期。
    transport.onData((chunk) => {
      if (transport === this.transport) this.consumeStdout(chunk)
    })
    transport.onStderr((line) => {
      if (transport === this.transport) this.log('info', `[daemon] ${line}`)
    })
    transport.onError((error) => {
      if (transport !== this.transport) return // 旧 transport 的迟来事件
      this.log('error', `[流水线] daemon 进程错误：${error.message}`)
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
    // 防御单帧无限增长（协议不该出现；只保留尾部 1 MiB）。
    if (this.lineBuf.length > 1024 * 1024) this.lineBuf = this.lineBuf.slice(-1024 * 1024)
  }

  private handleLine(line: string): void {
    const frame = parsePipelineFrame(line)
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
      if (!waiter) return // fire-and-forget 响应：静默丢弃
      this.waiters.delete(frame.requestId)
      clearTimeout(waiter.timer)
      waiter.resolve(frame)
      return
    }

    if (frame.kind === 'bye') {
      // 诊断事件：只记一条日志，不映射进 pipeline:state。
      this.log('info', `[daemon] 收到 bye 诊断帧（${frame.clean ? '干净' : '异常'}退出），不转发 pipeline:state。`)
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

    if (frame.kind === 'state') {
      // seq 单调水位：乱序 / 过期帧丢弃（D9）。
      if (frame.seq <= this.lastStateSeq) return
      this.lastStateSeq = frame.seq
      const payload: PipelineStateEvent = {
        type: 'pipeline:state',
        seq: frame.seq,
        ts: frame.ts,
        changed: frame.changed as Partial<PipelineStatus> & { jobs?: PipelineStateEvent['changed']['jobs'] },
        removed: frame.removed
      }
      this.deps.onState?.(payload)
      return
    }

    // log 帧逐条转发，不合并、不做 seq 水位拦截。
    const payload: PipelineLogEvent = {
      type: 'pipeline:log',
      seq: frame.seq,
      ts: frame.ts,
      scope: 'pipeline',
      level: frame.level,
      message: frame.message
    }
    this.deps.onLog?.(payload)
  }

  /** 就绪后崩溃 / 超宽限退出的统一入口（只处理当前 transport 的 close）。 */
  private handleClose(transport: PipelineTransport, code: number | null): void {
    if (transport !== this.transport) return // 旧 transport 的迟来 close，忽略
    if (this.terminating) return // 退出流程自行收口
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
      this.failWaiters(`流水线 daemon 已退出（code=${code ?? 'null'}）。`)
      this.currentState = 'failed'
      const reason = this.configFailureReason(verdict)
      this.errorMessage = reason
      this.failureCode = verdict.kind === 'config' ? verdict.errorCode : 'engine-error'
      this.log('error', `[流水线] ${reason}`)
      return
    }

    this.failWaiters(`流水线进程已退出（code=${code ?? 'null'}）。`)
    const limit = this.restartLimit
    if (this.restarts >= limit) {
      this.currentState = 'failed'
      const reason = `流水线进程崩溃且已达到重启上限（${limit} 次），不再自动重启。`
      this.errorMessage = reason
      this.failureCode = 'engine-error'
      this.log('error', `[流水线] ${reason}`)
      return
    }
    this.restarts += 1
    this.currentState = 'restarting'
    this.log('warn', `[流水线] 进程崩溃（code=${code ?? 'null'}），第 ${this.restarts}/${limit} 次自动重启。`)
    const previous = this.activeReady ?? Promise.resolve()
    this.activeReady = previous.then(
      () => this.startCycle(),
      () => this.startCycle()
    )
  }

  private configFailureReason(verdict: CloseVerdict): string {
    if (verdict.kind === 'config') {
      if (verdict.errorCode === 'already-running') {
        return `另一个流水线 daemon 实例正在运行（单实例冲突，退出码 ${verdict.exitCode ?? 2}），不再自动重启。`
      }
      return `流水线 daemon 拒绝在生产状态上启动（refuse-prod-state，退出码 ${verdict.exitCode ?? 3}），不再自动重启。`
    }
    return `流水线 daemon 干净退出（code=${verdict.exitCode ?? 'null'}），不再自动重启。`
  }

  private failWaiters(message: string): void {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new PipelineDaemonError('daemon-down', message))
    }
    this.waiters.clear()
  }

  /* ---------------- 请求 / 响应关联（按 requestId） ---------------- */

  private async rpc(
    op: PipelineOp,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<PipelineRespFrame> {
    await this.ensureStarted()
    const transport = this.transport
    if (!transport || this.currentState !== 'ready') {
      throw new PipelineDaemonError('daemon-down', '流水线 daemon 未就绪。')
    }
    const requestId = randomUUID()
    return new Promise<PipelineRespFrame>((resolve, reject) => {
      // 保持 ref 句柄：响应到达 / 超时 / daemon-down 都会 clearTimeout；unref 会让
      // fake transport 单测环境下超时定时器不触发（事件循环提前排空）。
      const timer = setTimeout(() => {
        this.waiters.delete(requestId)
        reject(new PipelineDaemonError('timeout', `流水线 daemon「${op}」请求超时（${timeoutMs} ms）。`))
      }, timeoutMs)
      this.waiters.set(requestId, { resolve, reject, timer })
      const sent = transport.write(JSON.stringify({ version: '1.0.0', requestId, op, params }))
      if (!sent) {
        this.waiters.delete(requestId)
        clearTimeout(timer)
        reject(new PipelineDaemonError('daemon-down', '流水线 daemon 管道写入失败（进程可能已退出）。'))
      }
    })
  }

  /* ---------------- 对外能力 ---------------- */

  /** pipeline:command 统一入口：本地校验 → rpc → 结果映射。绝不伪造成功。 */
  async command(action: PipelineCommandAction): Promise<PipelineCommandResult> {
    const parsed = parseAction(action, this.requestTimeoutMs)
    if (!parsed.ok) return parsed.error
    try {
      const resp = await this.rpc(parsed.op, parsed.params, parsed.timeoutMs)
      return respToResult(resp)
    } catch (error) {
      return this.commandErrorResult(error)
    }
  }

  private commandErrorResult(error: unknown): PipelineCommandResult {
    if (error instanceof PipelineDaemonError) {
      if (error.code === 'timeout') {
        return failedEnvelope('timeout', 'timeout', error.message, true)
      }
      if (error.code === 'already-running' || error.code === 'refuse-prod-state') {
        return failedEnvelope('failed', error.code, error.message, false)
      }
      if (error.code === 'not-configured' || error.code === 'spawn-failed' || error.code === 'engine-error') {
        return failedEnvelope('failed', 'engine-error', error.message, false)
      }
      if (error.code === 'daemon-down') {
        const configCode =
          this.failureCode === 'already-running' || this.failureCode === 'refuse-prod-state'
            ? this.failureCode
            : null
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
      error instanceof Error ? error.message : '流水线命令执行异常。',
      false
    )
  }

  /**
   * 退出收口（照 player-daemon / spike killPy）：quit 帧 → stdin EOF → 宽限 1.5s → killProcessTree。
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
    this.failWaiters('流水线正在关闭，未完成的请求已丢弃。')
    this.activeReady = null
    if (transport) {
      try {
        transport.write(JSON.stringify({ version: '1.0.0', requestId: randomUUID(), op: 'pipeline.quit', params: {} }))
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
    this.log('info', `[流水线] daemon 已终止（${reason}）。`)
  }

  /* ---------------- 私有杂项 ---------------- */

  private resolveLaunch(): PipelineLaunchConfig {
    // 注入 launch（单测 / 自检）保持原样：测试可自行传 sessionId 验证会话切换。
    if (this.deps.launch) return this.deps.launch
    return { ...resolvePipelineLaunchConfig(), sessionId: this.sessionId }
  }

  private get launchConfig(): PipelineLaunchConfig {
    return this.resolveLaunch()
  }

  private get readyTimeoutMs(): number {
    return this.deps.readyTimeoutMs ?? PIPELINE_READY_TIMEOUT_MS
  }

  private get requestTimeoutMs(): number {
    return this.deps.requestTimeoutMs ?? PIPELINE_REQUEST_TIMEOUT_MS
  }

  private get restartLimit(): number {
    return this.deps.restartLimit ?? PIPELINE_RESTART_LIMIT
  }

  private get quitGraceMs(): number {
    return this.deps.quitGraceMs ?? PIPELINE_QUIT_GRACE_MS
  }

  private describeOutcome(outcome: ReadyOutcome): string {
    return outcome === 'timeout' ? '握手超时' : '进程提前退出'
  }

  private log(level: 'info' | 'warn' | 'error', text: string): void {
    this.deps.log?.('pipeline', text, level)
  }
}

/** 响应帧 → 命令信封；失败 error 结构缺省按 internal 兜底，绝不静默丢失败。 */
function respToResult(resp: PipelineRespFrame): PipelineCommandResult {
  if (resp.ok) {
    return { ok: true, status: 'ok', error: null, result: (resp.result ?? null) as PipelineOpResult }
  }
  const error: PipelineServiceError = resp.error ?? {
    code: 'internal',
    message: '流水线 daemon 返回失败，但未提供错误信息。',
    detail: null,
    retryable: false
  }
  const status = resp.status === 'timeout' || resp.status === 'canceled' ? resp.status : 'failed'
  return { ok: false, status, error }
}

/* ------------------------------------------------------------------ *
 * 单例（照 player-daemon 生命周期模式：feature 装配时配置，退出 terminate）
 * ------------------------------------------------------------------ */

let singleton: PipelineDaemonService | null = null

/** 启动时配置单例（必须在首次使用前调用；重复调用直接替换）。 */
export function configurePipelineDaemon(deps: PipelineDaemonDeps): void {
  singleton = new PipelineDaemonService(deps)
}

/** 取单例（未配置时按缺省依赖惰性创建，生产路径应由 index.ts 先 configure）。 */
export function getPipelineDaemon(): PipelineDaemonService {
  if (!singleton) singleton = new PipelineDaemonService()
  return singleton
}

/** 应用退出钩子：terminate daemon（幂等）。 */
export function terminatePipelineDaemon(reason?: string): Promise<void> {
  if (!singleton) return Promise.resolve()
  return singleton.dispose(reason)
}

/** 测试隔离：丢弃单例（不 dispose；测试自行管理 transport）。 */
export function resetPipelineDaemonForTest(): void {
  singleton = null
}

/** pipeline:command handler 的便捷入口。 */
export function pipelineCommand(action: PipelineCommandAction): Promise<PipelineCommandResult> {
  return getPipelineDaemon().command(action)
}
