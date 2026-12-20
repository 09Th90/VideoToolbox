
/**
 * Python media-service 主进程适配层（仅 download：probe / run / cancel / pause / resume）。
 *
 * 分工与 subtitle-python.ts 一致：
 * - `python-cli.ts` 负责进程、stdin/stdout、stderr 流、超时与进程树终止；
 * - `python-service-client.ts` 负责入口解析、请求信封、NDJSON、响应校验与统一脱敏；
 * - 本文件只保留 op 参数归一化、策略配置与 wire → DTO 映射；
 * - 下载队列（download-queue.ts）只编排 start/cancel 与并发，不解析信封；
 * - IPC handler 只做参数传递与 runtime 事件转发。
 *
 * merge / split / library 已固定走进程内 native 实现，本文件不再提供 Python 回退。
 *
 * ADR 冻结约束（docs/round5/media-adr.md §4–§6）：
 * 1. 下载各 op 超时：probe 120s / run 0 / cancel 30s / pause·resume 30s；idle 看门狗 180s；
 * 2. stdout 单响应上限 32 MiB，超限一律 response-too-large，绝不解析截断 JSON；
 * 3. 失败信封 result:null 时，把 jobId / error 提升为 DTO 顶层字段（DownloadRunResult / DownloadCancelResult）；
 * 4. 日志 / 进度事件固定 scope='download'（D11），不新增其他 scope。
 */
import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  DownloadCancelOptions,
  DownloadCancelResult,
  DownloadCancelState,
  DownloadControlOptions,
  DownloadControlResult,
  DownloadControlState,
  DownloadFormatOption,
  DownloadProbeResult,
  DownloadRunResult,
  DownloadStartOptions,
  MediaServiceError
} from '../../shared/contracts/media'
import type { PythonCliOutcome } from './python-cli'
import {
  createPythonServiceInvoker,
  createPythonServiceRunner,
  resolvePythonServiceConfig,
  type PythonServiceCall,
  type PythonServiceConfig,
  type PythonServiceEnvelope,
  type PythonServiceError,
  type PythonServiceRequest,
  type PythonServiceStatus
} from './python-service-client'

/** 媒体服务入口（默认 <Python root>/src/features/_media_cli.py）。 */
export const MEDIA_SERVICE_ENTRY_ENV = 'VT_MEDIA_SERVICE_ENTRY'
const MEDIA_ENTRY_SPEC = {
  envKey: MEDIA_SERVICE_ENTRY_ENV,
  entryPattern: /(?:^|[\\/])(?:_media_cli|_media_service)\.py$/,
  defaultRel: ['src', 'features', '_media_cli.py'],
  label: '媒体服务'
} as const

/** 独立 32 MiB stdout 上限。 */
export const MEDIA_MAX_STDOUT_BYTES = 32 * 1024 * 1024

/** ADR 冻结的 180s 无事件判定（看门狗）。 */
export const MEDIA_IDLE_TIMEOUT_MS = 180_000

export type MediaOp =
  | 'download-probe'
  | 'download-run'
  | 'download-cancel'
  | 'download-pause'
  | 'download-resume'

/** 各 op 的硬超时（0 = 不设硬截止，靠 15s 心跳 + 180s 看门狗；ADR §4.6）。 */
export const MEDIA_OP_TIMEOUT_MS = {
  probe: 120_000,
  run: 0,
  cancel: 30_000,
  control: 30_000
} as const

export type MediaErrorCode =
  | 'invalid-request'
  | 'not-found'
  | 'unreadable'
  | 'parse-error'
  | 'settings-not-ready'
  | 'engine-unavailable'
  | 'output-exists'
  | 'output-conflict'
  | 'invalid-output'
  | 'response-too-large'
  | 'engine-error'
  | 'timeout'
  | 'canceled'
  | 'internal'
  | 'probe-failed'
  | 'no-quality'
  | 'format-not-found'
  | 'download-failed'
  | 'duplicate-queue'

export type MediaErrorPayload = PythonServiceError<MediaErrorCode>
export type MediaEnvelope = PythonServiceEnvelope<MediaOp, MediaErrorCode>
export type MediaServiceRequest = PythonServiceRequest<MediaOp>

/** 执行器入参：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export type MediaServiceCall = Omit<PythonServiceCall<MediaOp>, 'secrets'>
export type MediaServiceRunner = (call: MediaServiceCall) => Promise<PythonCliOutcome>
export type MediaServiceConfig = PythonServiceConfig

/** 进度事件可选遥测（Python 解析不到时不带；旧消费方忽略）。 */
export interface MediaProgressMeta {
  speed?: number | null
  eta?: number | null
  stage?: string | null
}

/** 日志/进度回调：handler 转成 runtime 事件，测试直接收集。 */
export interface MediaAdapterDeps {
  runner?: MediaServiceRunner
  config?: MediaServiceConfig
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number, meta?: MediaProgressMeta) => void
  now?: () => Date
  requestId?: () => string
}


/**
 * 解析媒体服务入口。root / executable 与 python-cli 共用同一套显式配置与环境变量。
 */
export function resolveMediaServiceConfig(
  env: NodeJS.ProcessEnv = process.env
): MediaServiceConfig {
  return resolvePythonServiceConfig({ ...MEDIA_ENTRY_SPEC, env })
}

/** 生产执行器：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export function createMediaServiceRunner(config: MediaServiceConfig): MediaServiceRunner {
  const shared = createPythonServiceRunner<MediaOp>(config)
  return (call) => shared({ ...call, secrets: [] })
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : 0
}

function asNullableNumber(value: unknown): number | null {
  // wire 侧的 null 必须保持 null（Number(null) 是 0，不能这样收敛）。
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asInteger(value: unknown): number {
  return Math.max(0, Math.round(asNumber(value)))
}

function asNullableInteger(value: unknown): number | null {
  const num = asNullableNumber(value)
  return num === null ? null : Math.max(0, Math.round(num))
}

function asBoolean(value: unknown): boolean {
  return value === true
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 输入选项中的可空字符串：空串 / 非字符串归一为 null。 */
function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * 输入选项中的可空数值：非有限数归一为 null。
 * 注意 null 必须保持 null（Number(null) 是 0，会把 download-run 的 height
 * 收敛成 0 而被服务端 360 下限拒绝——R5 集成修复，见 p5b 报告 §修复清单）。
 */
function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Math.floor(Number(value))
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, num))
}

/** 媒体服务事件固定 scope='download'（ADR D11）。 */
const MEDIA_SCOPE: LogScope = 'download'

const invokeMediaService = createPythonServiceInvoker<MediaOp, MediaErrorCode, PythonServiceStatus, MediaProgressMeta>({
  serviceName: '媒体服务',
  opTimeouts: {
    'download-probe': MEDIA_OP_TIMEOUT_MS.probe,
    'download-run': MEDIA_OP_TIMEOUT_MS.run,
    'download-cancel': MEDIA_OP_TIMEOUT_MS.cancel,
    'download-pause': MEDIA_OP_TIMEOUT_MS.control,
    'download-resume': MEDIA_OP_TIMEOUT_MS.control
  },
  idleTimeoutMs: MEDIA_IDLE_TIMEOUT_MS,
  maxStdoutBytes: MEDIA_MAX_STDOUT_BYTES,
  resolveConfig: () => resolveMediaServiceConfig(),
  scopeForOp: MEDIA_SCOPE,
  timeoutRetryable: true,
  progressMeta: (event) => {
    const speed =
      typeof event.speed === 'number' && Number.isFinite(event.speed) && event.speed >= 0
        ? event.speed
        : undefined
    const eta =
      typeof event.eta === 'number' && Number.isFinite(event.eta) && event.eta >= 0
        ? Math.round(event.eta)
        : undefined
    const stage =
      typeof event.stage === 'string' && event.stage.trim() ? event.stage.trim() : undefined
    return speed !== undefined || eta !== undefined || stage !== undefined
      ? { speed: speed ?? null, eta: eta ?? null, stage: stage ?? null }
      : undefined
  }
})

/** wire error → DTO MediaServiceError；缺省错误按 internal 兜底，绝不静默丢失败。 */
function mediaErrorFromEnvelope(error: MediaErrorPayload | null): MediaServiceError {
  if (!error) {
    return {
      code: 'internal',
      message: '媒体服务返回失败，但未提供错误信息。',
      detail: null,
      retryable: false
    }
  }
  return {
    code: error.code,
    message: error.message,
    detail: typeof error.detail === 'string' ? error.detail : null,
    retryable: error.retryable === true,
    ...(error.partialOutput === true ? { partialOutput: true } : {})
  }
}

/** 失败统一落日志：detail 走 dim，残留走 warn，摘要走 err（scope 固定 download）。 */
function reportMediaFailure(envelope: MediaEnvelope, deps: MediaAdapterDeps): void {
  const message = envelope.error?.message || '媒体服务返回失败。'
  if (envelope.error?.detail) deps.onLog?.(MEDIA_SCOPE, envelope.error.detail, 'dim')
  if (envelope.error?.partialOutput) {
    deps.onLog?.(
      MEDIA_SCOPE,
      `[残留] 失败时输出目录可能仍有文件（${envelope.error.code}）；不会视为成功，请检查后重试。`,
      'warn'
    )
  }
  deps.onLog?.(MEDIA_SCOPE, `[失败] ${message}`, 'err')
}

/* ------------------------------------------------------------------ *
 * download-probe（画质探测）
 * ------------------------------------------------------------------ */

const URL_PATTERN = /^https?:\/\//i

function probeFailure(
  envelope: MediaEnvelope,
  deps: MediaAdapterDeps
): DownloadProbeResult {
  reportMediaFailure(envelope, deps)
  return {
    ok: false,
    status: envelope.status === 'timeout' ? 'timeout' : 'failed',
    error: mediaErrorFromEnvelope(envelope.error)
  }
}

export async function downloadProbe(
  url: string,
  deps: MediaAdapterDeps = {}
): Promise<DownloadProbeResult> {
  const trimmed = (url || '').trim()
  if (!trimmed) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '请先输入视频链接。', detail: null, retryable: false }
    }
  }
  if (!URL_PATTERN.test(trimmed)) {
    return {
      ok: false,
      status: 'failed',
      error: {
        code: 'invalid-request',
        message: '链接必须以 http:// 或 https:// 开头。',
        detail: null,
        retryable: false
      }
    }
  }

  const params: Record<string, unknown> = {
    url: trimmed,
    timeoutMs: MEDIA_OP_TIMEOUT_MS.probe
  }
  deps.onLog?.(MEDIA_SCOPE, '[探测] 开始解析画质', 'dim')

  const { envelope } = await invokeMediaService('download-probe', params, deps)

  if (!envelope.ok || !envelope.result) return probeFailure(envelope, deps)

  const data = envelope.result
  const formats: DownloadFormatOption[] = []
  for (const item of asArray(data.formats)) {
    const rec = asRecord(item)
    if (!rec) continue
    formats.push({
      formatId: asString(rec.formatId),
      height: asInteger(rec.height),
      fps: asNullableNumber(rec.fps),
      filesize: asNullableInteger(rec.filesize),
      filesizeApprox: asNullableInteger(rec.filesizeApprox),
      ext: asNullableString(rec.ext),
      vcodec: asNullableString(rec.vcodec),
      acodec: asNullableString(rec.acodec)
    })
  }

  deps.onLog?.(MEDIA_SCOPE, `[探测] ${asString(data.title)}：${formats.length} 档可用画质`, 'ok')
  return {
    ok: true,
    title: asString(data.title),
    durationSec: asNullableNumber(data.durationSec),
    webpageUrl: asNullableString(data.webpageUrl),
    formats,
    recommendedFormatId: asString(data.recommendedFormatId),
    error: null
  }
}

/* ------------------------------------------------------------------ *
 * download-run（单任务下载；队列负责并发，这里只负责一次 op 调用）
 * ------------------------------------------------------------------ */

export async function downloadRun(
  options: DownloadStartOptions,
  deps: MediaAdapterDeps = {}
): Promise<DownloadRunResult> {
  const jobId = (options.jobId || '').trim()
  const url = (options.url || '').trim()
  if (!jobId) {
    return {
      ok: false,
      status: 'failed',
      jobId: '',
      error: { code: 'invalid-request', message: '下载任务缺少 jobId。', detail: null, retryable: false }
    }
  }
  if (!url || !URL_PATTERN.test(url)) {
    return {
      ok: false,
      status: 'failed',
      jobId,
      error: {
        code: 'invalid-request',
        message: '链接必须以 http:// 或 https:// 开头。',
        detail: null,
        retryable: false
      }
    }
  }

  // ADR §4.2：download-run 的 requestId 建议等于 jobId，便于跨进程取消关联。
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : MEDIA_OP_TIMEOUT_MS.run
  const params: Record<string, unknown> = {
    jobId,
    url,
    formatId: nullableString(options.formatId),
    height: nullableNumber(options.height),
    dir: nullableString(options.dir),
    withSubs: options.withSubs === true,
    withDanmaku: options.withDanmaku === true,
    timeoutMs
  }

  deps.onLog?.(MEDIA_SCOPE, '[下载] 任务开始', 'dim')

  const { envelope } = await invokeMediaService('download-run', params, deps, {
    requestId: jobId,
    timeoutMs
  })

  if (!envelope.ok || !envelope.result) {
    // 失败信封 result:null → jobId / error 提升为 DTO 顶层（ADR §6.2）。
    // 服务违约返回 partial 时映射为 failed（partialOutput 保留），绝不当作成功。
    const status: 'failed' | 'timeout' | 'canceled' =
      envelope.status === 'timeout' ? 'timeout' : envelope.status === 'canceled' ? 'canceled' : 'failed'
    reportMediaFailure(envelope, deps)
    return { ok: false, status, jobId, error: mediaErrorFromEnvelope(envelope.error) }
  }

  const data = envelope.result
  const result: DownloadRunResult = {
    ok: true,
    status: 'ok',
    jobId: asString(data.jobId) || jobId,
    title: asString(data.title),
    durationSec: asNullableNumber(data.durationSec),
    dir: asString(data.dir),
    video: asString(data.video),
    nFiles: asInteger(data.nFiles),
    error: null
  }
  deps.onLog?.(MEDIA_SCOPE, `[完成] ${result.title || jobId} → ${result.dir || '(未返回目录)'}`, 'ok')
  return result
}

/* ------------------------------------------------------------------ *
 * download-cancel（取消；幂等，not-running / cancelling 都不算失败）
 * ------------------------------------------------------------------ */

const CANCEL_STATES = new Set<string>(['cancelled', 'cancelling', 'completed', 'failed', 'not-running'])

export async function downloadCancel(
  options: DownloadCancelOptions,
  deps: MediaAdapterDeps = {}
): Promise<DownloadCancelResult> {
  const jobId = (options.jobId || '').trim()
  if (!jobId) {
    return {
      ok: false,
      status: 'failed',
      jobId: '',
      error: { code: 'invalid-request', message: '取消请求缺少 jobId。', detail: null, retryable: false }
    }
  }

  const waitMs = clampInt(options.waitMs, 0, 30000, 5000)
  const timeoutMs = clampInt(options.timeoutMs, 0, MEDIA_OP_TIMEOUT_MS.cancel, MEDIA_OP_TIMEOUT_MS.cancel)
  const params: Record<string, unknown> = { jobId, waitMs, timeoutMs }

  const { envelope } = await invokeMediaService('download-cancel', params, deps, { timeoutMs })

  if (!envelope.ok || !envelope.result) {
    reportMediaFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      jobId,
      error: mediaErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  const state = asString(data.state)
  if (!CANCEL_STATES.has(state)) {
    return {
      ok: false,
      status: 'failed',
      jobId,
      error: {
        code: 'internal',
        message: '取消响应的 state 不符合契约（应为 cancelled / cancelling / completed / failed / not-running）。',
        detail: null,
        retryable: false
      }
    }
  }

  deps.onLog?.(MEDIA_SCOPE, `[取消] ${jobId}：${state}`, 'dim')
  return {
    ok: true,
    jobId: asString(data.jobId) || jobId,
    accepted: asBoolean(data.accepted),
    state: state as DownloadCancelState,
    error: null
  }
}

/* ------------------------------------------------------------------ *
 * download-pause / download-resume（跨进程控制文件；幂等）
 * ------------------------------------------------------------------ */

const CONTROL_STATES = new Set<string>([
  'paused',
  'pausing',
  'running',
  'resuming',
  'cancelling',
  'cancelled',
  'completed',
  'failed',
  'not-running'
])

async function downloadControl(
  op: 'download-pause' | 'download-resume',
  options: DownloadControlOptions,
  deps: MediaAdapterDeps = {}
): Promise<DownloadControlResult> {
  const jobId = (options?.jobId || '').trim()
  if (!jobId) {
    return {
      ok: false,
      status: 'failed',
      jobId: '',
      error: { code: 'invalid-request', message: '控制请求缺少 jobId。', detail: null, retryable: false }
    }
  }
  const waitMs = clampInt(options.waitMs, 0, 30000, 10000)
  const timeoutMs = clampInt(options.timeoutMs, 0, MEDIA_OP_TIMEOUT_MS.control, MEDIA_OP_TIMEOUT_MS.control)
  const params: Record<string, unknown> = { jobId, waitMs, timeoutMs }
  const { envelope } = await invokeMediaService(op, params, deps, { timeoutMs })

  if (!envelope.ok || !envelope.result) {
    reportMediaFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      jobId,
      error: mediaErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  const state = asString(data.state)
  if (!CONTROL_STATES.has(state)) {
    return {
      ok: false,
      status: 'failed',
      jobId,
      error: {
        code: 'internal',
        message: '控制响应的 state 不符合契约。',
        detail: null,
        retryable: false
      }
    }
  }
  deps.onLog?.(MEDIA_SCOPE, `[${op === 'download-pause' ? '暂停' : '恢复'}] ${jobId}：${state}`, 'dim')
  return {
    ok: true,
    jobId: asString(data.jobId) || jobId,
    accepted: asBoolean(data.accepted),
    state: state as DownloadControlState,
    error: null
  }
}

export function downloadPause(
  options: DownloadControlOptions,
  deps: MediaAdapterDeps = {}
): Promise<DownloadControlResult> {
  return downloadControl('download-pause', options, deps)
}

export function downloadResume(
  options: DownloadControlOptions,
  deps: MediaAdapterDeps = {}
): Promise<DownloadControlResult> {
  return downloadControl('download-resume', options, deps)
}
