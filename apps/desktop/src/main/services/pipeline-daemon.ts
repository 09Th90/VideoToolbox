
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
} from '../../shared/contracts/pipeline'
import {
  PYTHON_ROOT_ENV,
  defaultPythonExecutable,
  getPythonCliOverrides
} from './python-cli'
import {
  DaemonError,
  EXIT_CODES,
  StdioDaemonSupervisor,
  assertNoForbiddenFlags,
  createNodeStdioTransport,
  type DaemonReadyOutcome,
  type StdioDaemonTransport
} from './stdio-daemon-supervisor'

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
export class PipelineDaemonError extends DaemonError<PipelineSupervisorErrorCode> {}

/* ------------------------------------------------------------------ *
 * transport 抽象（生产 = Python 子进程；测试注入 fake）
 * ------------------------------------------------------------------ */

/**
 * daemon 传输通道：一行一个 JSON 帧。
 * write(line) 接收不含换行符的完整帧文本，实现负责追加行分隔（'\n'）；
 * onData 回调收到原始 UTF-8 文本块（可能一次含多行 / 半行，行缓冲在客户端）。
 */
export type PipelineTransport = StdioDaemonTransport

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

/** 流水线 daemon 反向调用主进程校准桥的结果信封（`pipeline:callResp` 载荷）。 */
export interface PipelineCalibCallOutcome {
  ok: boolean
  result?: unknown
  error?: { code: string; message: string }
}

export type PipelineCalibCallHandler = (
  method: string,
  params: Record<string, unknown>
) => Promise<PipelineCalibCallOutcome>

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
  /** daemon 反向调用（calib.round.* / ai.chat / ai.status）→ 主进程内置 Hermes 校准桥 / 当前设置源 AI。 */
  onCalibCall?: PipelineCalibCallHandler
  /** daemon transport 重建/处置时回收上一会话遗留的流水线校准作业。 */
  onCalibCancelAll?: () => void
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

/** daemon → 主进程校准调用（内部双向帧；仅流水线校准阶段使用）。 */
export type PipelineCallFrame = {
  kind: 'call'
  id: string
  method: string
  params: Record<string, unknown>
}

/** 主进程 → daemon 的校准调用响应（仅作解析/测试覆盖；daemon 不会发出该帧）。 */
export type PipelineCallRespFrame = {
  kind: 'callResp'
  id: string
  ok: boolean
  result?: unknown
  error?: { code: string; message: string }
}

type ParsedPipelineFrame =
  | PipelineRespFrame
  | PipelineReadyFrame
  | PipelineStateFrame
  | PipelineLogFrame
  | PipelineByeFrame
  | PipelineCallFrame
  | PipelineCallRespFrame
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

  if (type === 'pipeline:call') {
    const id = asString(record.id)
    const method = asString(record.method)
    if (!id || !method) return null
    return {
      kind: 'call',
      id,
      method,
      params: asRecord(record.params) ?? {}
    }
  }

  if (type === 'pipeline:callResp') {
    const id = asString(record.id)
    if (!id) return null
    const errorRecord = asRecord(record.error)
    return {
      kind: 'callResp',
      id,
      ok: record.ok === true,
      result: record.result === undefined ? null : record.result,
      error: errorRecord
        ? {
            code: asString(errorRecord.code) || 'internal',
            message: asString(errorRecord.message) || '流水线校准调用失败。'
          }
        : undefined
    }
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
 * 启动参数解析（照 player-daemon 入口候选模式；不写死本机路径）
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
  assertNoForbiddenFlags(
    argv,
    FORBIDDEN_PROD_FLAGS,
    (message) => new PipelineDaemonError('spawn-failed', message)
  )
}

/** 生产 transport 工厂：argv 与环境照 player-daemon 口径（显式 UTF-8）。 */
export function createChildTransport(launch: PipelineLaunchConfig): PipelineTransport {
  const argv = buildPipelineArgv(launch)
  // 非测试隔离 launch 必须过白名单；测试注入 launch 显式标记 testIsolation 才放行 fake 旗标。
  if (!launch.testIsolation) assertProductionArgvAllowed(argv)

  return createNodeStdioTransport({
    executable: launch.executable,
    args: argv,
    cwd: launch.root,
    env: launch.env,
    onSpawnError: (executable, error) => new PipelineDaemonError(
      'spawn-failed',
      `无法启动流水线 daemon（${executable}）：${(error as Error).message}`
    )
  })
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
  if (code === EXIT_CODES.OK) return { kind: 'clean', exitCode: code }
  if (code === EXIT_CODES.ALREADY_RUNNING) {
    return { kind: 'config', exitCode: code, errorCode: 'already-running' }
  }
  if (code === EXIT_CODES.REFUSE_PROD_STATE) {
    return { kind: 'config', exitCode: code, errorCode: 'refuse-prod-state' }
  }
  return { kind: 'crash', exitCode: code }
}

export class PipelineDaemonService {
  private readonly deps: PipelineDaemonInternalDeps
  private readonly supervisor: StdioDaemonSupervisor<NonNullable<ParsedPipelineFrame>, PipelineTransport, PipelineDaemonError>
  private errorMessage: string | null = null
  /** failed 终态对应的 supervisor 错误码（配置性失败透传 already-running / refuse-prod-state）。 */
  private failureCode: PipelineSupervisorErrorCode | null = null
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
    this.supervisor = new StdioDaemonSupervisor<NonNullable<ParsedPipelineFrame>, PipelineTransport, PipelineDaemonError>({
      readyTimeoutMs: this.readyTimeoutMs,
      restartLimit: this.restartLimit,
      quitGraceMs: this.quitGraceMs,
      postKillMs: TERMINATE_POST_KILL_MS,
      sleep: deps.sleep,
      createTransport: () =>
        this.deps.transport ? this.deps.transport() : createChildTransport(this.launchConfig),
      parseFrame: (line) => parsePipelineFrame(line),
      inspectFrame: (frame) =>
        frame.kind === 'resp'
          ? {
              isResponse: true,
              requestId: frame.requestId === null ? null : frame.requestId
            }
          : { isResponse: false, requestId: null },
      onEventFrame: (frame) => this.handleEventFrame(frame),
      // 退出码 0 干净退出 / 2 already-running / 3 refuse-prod-state 不重启；1 及其他非零计崩溃。
      shouldRestart: (exitCode) => classifyClose(exitCode).kind === 'crash',
      onNonFrameLine: (text) => this.log('info', `[daemon] ${text}`),
      onStderrLine: (line) => this.log('info', `[daemon] ${line}`),
      onProcessError: (error) => this.log('error', `[流水线] daemon 进程错误：${error.message}`),
      onResponseMissingId: () => this.log('info', '[daemon] 响应缺少关联 requestId，已丢弃。'),
      onTransportAttached: () => {
        this.lastStateSeq = 0
        // 新 daemon 会话（首次启动或崩溃重启）不会再有旧会话的阶段线程接收结果，
        // 回收上一会话遗留的流水线校准作业，避免占住内核导致新任务一直 busy。
        try {
          this.deps.onCalibCancelAll?.()
        } catch (error) {
          this.log('warn', `[流水线] 回收旧校准作业失败：${error instanceof Error ? error.message : String(error)}`)
        }
      },
      onReady: () => {
        this.failureCode = null
        const startup = this.startupMs === null ? '?' : `${this.startupMs}ms`
        this.log(
          'info',
          `[流水线] daemon 已就绪（pid=${this.supervisor.transport?.pid ?? '?'}，启动耗时 ${startup}）。`
        )
      },
      onStartRestart: (info) => {
        this.log(
          'warn',
          `[流水线] daemon 未就绪（${this.describeOutcome(info.outcome)}，退出码 ${info.exitCode ?? 'null'}），第 ${info.restarts}/${info.limit} 次重启。`
        )
      },
      makeNonRestartError: (exitCode) => {
        const verdict = classifyClose(exitCode)
        const reason = this.configFailureReason(verdict)
        this.errorMessage = reason
        this.failureCode = verdict.kind === 'config' ? verdict.errorCode : 'engine-error'
        return new PipelineDaemonError(this.failureCode, reason)
      },
      makeExhaustedError: (info) => {
        const reason = `流水线 daemon 连续 ${info.restarts + 1} 次未就绪（${this.describeOutcome(info.outcome)}，退出码 ${info.exitCode ?? 'null'}），已放弃自动重启。`
        this.errorMessage = reason
        this.failureCode = 'engine-error'
        return new PipelineDaemonError('engine-error', reason)
      },
      onStartFailure: (error) => {
        if (error instanceof PipelineDaemonError && !this.failureCode) {
          this.failureCode = error.code
        }
        if (!this.errorMessage) {
          this.errorMessage = error instanceof Error ? error.message : '流水线 daemon 启动失败。'
        }
      },
      onRuntimeNonRestart: (exitCode) => {
        const verdict = classifyClose(exitCode)
        const reason = this.configFailureReason(verdict)
        this.errorMessage = reason
        this.failureCode = verdict.kind === 'config' ? verdict.errorCode : 'engine-error'
        this.log('error', `[流水线] ${reason}`)
      },
      onRuntimeExhausted: (info) => {
        const reason = `流水线进程崩溃且已达到重启上限（${info.limit} 次），不再自动重启。`
        this.errorMessage = reason
        this.failureCode = 'engine-error'
        this.log('error', `[流水线] ${reason}`)
      },
      onRuntimeRestart: (info) => {
        this.log(
          'warn',
          `[流水线] 进程崩溃（code=${info.exitCode ?? 'null'}），第 ${info.restarts}/${info.limit} 次自动重启。`
        )
      },
      closedWaitersMessage: (exitCode, willRestart) =>
        willRestart
          ? `流水线进程已退出（code=${exitCode ?? 'null'}）。`
          : `流水线 daemon 已退出（code=${exitCode ?? 'null'}）。`,
      closingWaitersMessage: () => '流水线正在关闭，未完成的请求已丢弃。',
      notReadyMessage: () => '流水线 daemon 未就绪。',
      terminatingMessage: () => '流水线正在关闭，无法开始新的会话。',
      failedMessage: () =>
        '流水线 daemon 处于失败状态（已达崩溃重启上限或启动失败）；先 dispose 才能重新尝试。',
      requestTimeoutMessage: (label, timeoutMs) =>
        `流水线 daemon「${label}」请求超时（${timeoutMs} ms）。`,
      writeFailedMessage: () => '流水线 daemon 管道写入失败（进程可能已退出）。',
      makeError: (code, message) =>
        new PipelineDaemonError(code === 'timeout' ? 'timeout' : 'daemon-down', message),
      quitFrame: () =>
        JSON.stringify({ version: '1.0.0', requestId: randomUUID(), op: 'pipeline.quit', params: {} }),
      resetRestartsOnTerminate: true,
      onDisposed: (reason) => {
        this.errorMessage = null
        this.failureCode = null
        try {
          this.deps.onCalibCancelAll?.()
        } catch (error) {
          this.log('warn', `[流水线] 终止时回收校准作业失败：${error instanceof Error ? error.message : String(error)}`)
        }
        this.log('info', `[流水线] daemon 已终止（${reason}）。`)
      }
    })
  }

  /** 冻结门面：当前 daemon 状态。 */
  get state(): PipelineDaemonState {
    return this.supervisor.state as PipelineDaemonState
  }

  /** 冻结门面：最后一次失败原因（未失败为 null）。 */
  get lastError(): string | null {
    return this.errorMessage
  }

  get ready(): boolean {
    return this.supervisor.state === 'ready'
  }

  get restartCount(): number {
    return this.supervisor.restartCount
  }

  /** 懒启动（幂等）：首屏后触发；失败降级不阻塞窗口，command() 随后返回失败信封。 */
  start(): void {
    this.supervisor.start()
  }

  private handleEventFrame(frame: NonNullable<ParsedPipelineFrame>): void {
    if (frame.kind === 'resp' || frame.kind === 'callResp') return
    if (frame.kind === 'call') {
      void this.dispatchCalibCall(frame)
      return
    }
    if (frame.kind === 'bye') {
      // 诊断事件：只记一条日志，不映射进 pipeline:state。
      this.log('info', `[daemon] 收到 bye 诊断帧（${frame.clean ? '干净' : '异常'}退出），不转发 pipeline:state。`)
      return
    }

    if (frame.kind === 'ready') {
      this.startupMs = frame.startupMs
      this.supervisor.completeReady()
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

  /** 处理 daemon 反向校准调用：异步执行后按调用 id 回写 `pipeline:callResp`，不阻塞帧循环。 */
  private async dispatchCalibCall(frame: PipelineCallFrame): Promise<void> {
    let outcome: PipelineCalibCallOutcome
    const handler = this.deps.onCalibCall
    if (!handler) {
      outcome = {
        ok: false,
        error: { code: 'unavailable', message: '当前主进程未装配内置 Hermes 校准桥。' }
      }
    } else {
      try {
        outcome = await handler(frame.method, frame.params)
      } catch (error) {
        outcome = {
          ok: false,
          error: {
            code: 'internal',
            message: error instanceof Error ? error.message : '流水线校准调用异常。'
          }
        }
      }
    }
    const transport = this.supervisor.transport
    const response = JSON.stringify(
      outcome.ok
        ? { type: 'pipeline:callResp', id: frame.id, ok: true, result: outcome.result ?? null }
        : {
            type: 'pipeline:callResp',
            id: frame.id,
            ok: false,
            error: outcome.error ?? { code: 'internal', message: '流水线校准调用失败。' }
          }
    )
    let written = false
    try {
      written = transport ? transport.write(response) : false
    } catch {
      written = false
    }
    if (!written) {
      this.log('warn', `[流水线] 校准调用响应写回失败（${frame.method}，id=${frame.id}）。`)
    }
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

  /* ---------------- 请求 / 响应关联（按 requestId） ---------------- */

  private rpc(
    op: PipelineOp,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<PipelineRespFrame> {
    const requestId = randomUUID()
    return this.supervisor.request(
      op,
      requestId,
      () => JSON.stringify({ version: '1.0.0', requestId, op, params }),
      timeoutMs
    ) as Promise<PipelineRespFrame>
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
  dispose(reason = '应用退出'): Promise<void> {
    return this.supervisor.terminate(reason)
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

  private describeOutcome(outcome: DaemonReadyOutcome): string {
    return outcome === 'timeout' ? '握手超时' : '进程提前退出'
  }

  private log(level: 'info' | 'warn' | 'error', text: string): void {
    this.deps.log?.('pipeline', text, level)
  }
}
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
