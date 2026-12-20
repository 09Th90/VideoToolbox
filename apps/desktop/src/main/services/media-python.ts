
/**
 * Python media-service 主进程适配层（仅 download：probe / run / cancel / pause / resume）。
 *
 * 分工与 subtitle-python.ts 一致：
 * - `python-cli.ts` 负责进程、stdin/stdout、stderr 流、超时与进程树终止；
 * - 本文件负责请求信封、NDJSON 日志/进度、响应校验与 wire → DTO 映射；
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
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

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
  LogLevel,
  LogScope,
  MediaServiceError
} from '../../shared/types'
import {
  PYTHON_ROOT_ENV,
  PythonCliError,
  createPythonCliRunner,
  defaultPythonExecutable,
  getPythonCliOverrides,
  type PythonCliOutcome
} from './python-cli'

/** 媒体服务入口（默认 <Python root>/src/features/_media_cli.py）。 */
export const MEDIA_SERVICE_ENTRY_ENV = 'VT_MEDIA_SERVICE_ENTRY'
const MEDIA_CLI_ENTRY_REL = ['src', 'features', '_media_cli.py'] as const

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

/** op → 超时表键。 */
function mediaOpTimeout(op: MediaOp): number {
  switch (op) {
    case 'download-probe':
      return MEDIA_OP_TIMEOUT_MS.probe
    case 'download-run':
      return MEDIA_OP_TIMEOUT_MS.run
    case 'download-cancel':
      return MEDIA_OP_TIMEOUT_MS.cancel
    case 'download-pause':
    case 'download-resume':
      return MEDIA_OP_TIMEOUT_MS.control
  }
}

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

export interface MediaErrorPayload {
  code: MediaErrorCode
  message: string
  detail?: string | null
  retryable: boolean
  partialOutput?: boolean
}

export interface MediaEnvelope {
  version: '1.0.0'
  requestId: string
  op: MediaOp
  ok: boolean
  status: 'ok' | 'partial' | 'failed' | 'timeout' | 'canceled'
  error: MediaErrorPayload | null
  result: Record<string, unknown> | null
}

export interface MediaServiceRequest {
  version: '1.0.0'
  requestId: string
  op: MediaOp
  params: Record<string, unknown>
}

/** 执行器入参：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export interface MediaServiceCall {
  request: MediaServiceRequest
  timeoutMs: number
  idleTimeoutMs: number
  maxStdoutBytes: number
  onStderrLine?: (line: string) => void
  signal?: AbortSignal
}

export type MediaServiceRunner = (call: MediaServiceCall) => Promise<PythonCliOutcome>

/** 解析后的媒体服务定位信息。 */
export interface MediaServiceConfig {
  root: string
  executable: string
  entry: string
  env?: NodeJS.ProcessEnv
}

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

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = (value || '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

interface MediaEntryCandidate {
  label: string
  path: string
}

/**
 * 媒体服务入口候选（按优先级）：
 * 1. `configurePythonCli({ entry })` 的显式媒体入口（只接受 `_media_cli|_media_service.py` 文件名）；
 * 2. `VT_MEDIA_SERVICE_ENTRY`；
 * 3. Python 工程默认壳 `src/features/_media_cli.py`（可能由并行任务稍后落地）。
 */
function mediaEntryCandidates(
  root: string,
  env: NodeJS.ProcessEnv,
  overrides: { entry?: string }
): MediaEntryCandidate[] {
  const candidates: MediaEntryCandidate[] = []
  const override = (overrides.entry || '').trim()
  if (override && /(?:^|[\\/])(?:_media_cli|_media_service)\.py$/.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }

  const envEntry = (env[MEDIA_SERVICE_ENTRY_ENV] || '').trim()
  if (envEntry) {
    candidates.push({ label: MEDIA_SERVICE_ENTRY_ENV, path: path.resolve(envEntry) })
  }

  candidates.push({
    label: '默认入口',
    path: path.join(root, ...MEDIA_CLI_ENTRY_REL)
  })

  const seen = new Set<string>()
  return candidates.filter((candidate) => {
    const key = path.resolve(candidate.path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * 解析媒体服务入口。root / executable 与 python-cli 共用同一套显式配置与环境变量。
 */
export function resolveMediaServiceConfig(
  env: NodeJS.ProcessEnv = process.env
): MediaServiceConfig {
  const overrides = getPythonCliOverrides()
  const rawRoot = firstNonEmpty([overrides.root, env[PYTHON_ROOT_ENV]])
  if (!rawRoot) {
    throw new PythonCliError(
      'not-configured',
      `未配置 Python 根目录：请设置 ${PYTHON_ROOT_ENV}，或在启动时调用 configurePythonCli({ root })。`
    )
  }

  const root = path.resolve(rawRoot)
  if (!fs.existsSync(root)) {
    throw new PythonCliError('missing-root', `Python 根目录不存在：${root}。`)
  }

  const executable = firstNonEmpty([
    overrides.executable,
    env['VT_PYTHON_EXE'],
    defaultPythonExecutable(root)
  ])
  const candidates = mediaEntryCandidates(root, env, overrides)
  const entry = candidates.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = candidates
      .map((candidate) => `- ${candidate.label}: ${candidate.path}`)
      .join('\n')
    throw new PythonCliError(
      'missing-entry',
      `媒体服务入口不存在。已检查以下候选：\n${checked}\n请检查 ${PYTHON_ROOT_ENV} 或 ${MEDIA_SERVICE_ENTRY_ENV}。`
    )
  }

  return { root, executable, entry, env: overrides.env }
}

/** 生产执行器：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export function createMediaServiceRunner(config: MediaServiceConfig): MediaServiceRunner {
  const cli = createPythonCliRunner({
    root: config.root,
    executable: config.executable,
    entry: config.entry,
    timeoutMs: 0,
    env: config.env
  })

  return (call) =>
    cli({
      args: [],
      stdin: JSON.stringify(call.request),
      timeoutMs: call.timeoutMs,
      idleTimeoutMs: call.idleTimeoutMs,
      maxStdoutBytes: call.maxStdoutBytes,
      onStderrLine: call.onStderrLine,
      signal: call.signal
    })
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

/** 响应信封的本地校验：requestId / version / op 回显，ok 与 status / error / result 一致性。 */
function parseEnvelope(
  stdout: string,
  requestId: string,
  op: MediaOp
): MediaEnvelope | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
  } catch {
    return null
  }
  const record = asRecord(parsed)
  if (!record) return null

  if (record.version !== '1.0.0' || record.requestId !== requestId || record.op !== op) return null
  if (typeof record.ok !== 'boolean') return null
  const status = asString(record.status) as MediaEnvelope['status']
  if (!['ok', 'partial', 'failed', 'timeout', 'canceled'].includes(status)) return null

  const result = record.result === null ? null : asRecord(record.result)
  let error: MediaErrorPayload | null = null
  if (record.error !== null && record.error !== undefined) {
    const errorRecord = asRecord(record.error)
    if (!errorRecord || typeof errorRecord.code !== 'string' || typeof errorRecord.message !== 'string') {
      return null
    }
    error = {
      code: errorRecord.code as MediaErrorCode,
      message: errorRecord.message,
      detail: typeof errorRecord.detail === 'string' ? errorRecord.detail : null,
      retryable: errorRecord.retryable === true,
      ...(errorRecord.partialOutput === true ? { partialOutput: true } : {})
    }
  }

  if (record.ok) {
    if (status !== 'ok' || error !== null || result === null) return null
  } else {
    if (status === 'ok' || error === null) return null
  }

  return {
    version: '1.0.0',
    requestId,
    op,
    ok: record.ok,
    status,
    error,
    result
  }
}

interface StderrState {
  requestId: string
  lastSeq: number
  onLog?: MediaAdapterDeps['onLog']
  onProgress?: MediaAdapterDeps['onProgress']
}

const LOG_LEVELS = new Set(['dim', 'info', 'ok', 'warn', 'err'])

/** 媒体服务事件固定 scope='download'（ADR D11）。 */
const MEDIA_SCOPE: LogScope = 'download'

/**
 * stderr NDJSON 单行处理。
 * 只有 `requestId` 匹配且 `seq` 严格递增的事件才会进入日志/进度；
 * 非 JSON 行或协议不合法的事件只作为诊断日志，绝不影响最终响应解析。
 */
function handleStderrLine(line: string, state: StderrState): void {
  const raw = line.trimEnd()
  if (!raw.trim()) return

  let event: Record<string, unknown> | null = null
  try {
    event = asRecord(JSON.parse(raw))
  } catch {
    event = null
  }

  if (event) {
    const seq = typeof event.seq === 'number' && Number.isInteger(event.seq) ? event.seq : -1
    const type = asString(event.type)
    const validProtocol =
      event.requestId === state.requestId &&
      seq > state.lastSeq &&
      seq >= 1 &&
      (type === 'log' || type === 'progress')

    if (validProtocol && type === 'log') {
      const message = asString(event.message)
      const level = asString(event.level)
      if (message && LOG_LEVELS.has(level)) {
        state.lastSeq = seq
        state.onLog?.(MEDIA_SCOPE, message, level as LogLevel)
        return
      }
    }

    if (validProtocol && type === 'progress') {
      const label = asString(event.label)
      const pct = Math.max(0, Math.min(100, Math.round(asNumber(event.pct))))
      if (label) {
        state.lastSeq = seq
        const speed = typeof event.speed === 'number' && Number.isFinite(event.speed) && event.speed >= 0
          ? event.speed
          : undefined
        const eta = typeof event.eta === 'number' && Number.isFinite(event.eta) && event.eta >= 0
          ? Math.round(event.eta)
          : undefined
        const stage = typeof event.stage === 'string' && event.stage.trim() ? event.stage.trim() : undefined
        const meta: MediaProgressMeta | undefined =
          speed !== undefined || eta !== undefined || stage !== undefined
            ? { speed: speed ?? null, eta: eta ?? null, stage: stage ?? null }
            : undefined
        if (meta) state.onProgress?.(MEDIA_SCOPE, label, pct, meta)
        else state.onProgress?.(MEDIA_SCOPE, label, pct)
        return
      }
    }
  }

  // 非 JSON / 协议不符：只能作为日志，不会污染响应。
  state.onLog?.(MEDIA_SCOPE, raw, 'dim')
}

interface InvokeOutcome {
  envelope: MediaEnvelope
  outcome: PythonCliOutcome | null
}

/** 统一调用：合成 canceled / timeout（含 idle 加固文案）/ response-too-large / internal 错误信封。 */
async function invokeMediaService(
  op: MediaOp,
  params: Record<string, unknown>,
  deps: MediaAdapterDeps,
  options: {
    timeoutMs?: number
    requestId?: string
  } = {}
): Promise<InvokeOutcome> {
  const requestId = options.requestId || deps.requestId?.() || randomUUID()
  const timeoutMs = options.timeoutMs !== undefined ? Math.max(0, Math.floor(options.timeoutMs)) : mediaOpTimeout(op)
  const request: MediaServiceRequest = { version: '1.0.0', requestId, op, params }

  const state: StderrState = {
    requestId,
    lastSeq: 0,
    onLog: deps.onLog,
    onProgress: deps.onProgress
  }

  let runner: MediaServiceRunner
  try {
    runner =
      deps.runner ??
      createMediaServiceRunner(deps.config ?? resolveMediaServiceConfig())
  } catch (error) {
    return {
      envelope: failureEnvelope(op, requestId, 'internal', errorMessage(error)),
      outcome: null
    }
  }

  let outcome: PythonCliOutcome
  try {
    outcome = await runner({
      request,
      timeoutMs,
      idleTimeoutMs: MEDIA_IDLE_TIMEOUT_MS,
      maxStdoutBytes: MEDIA_MAX_STDOUT_BYTES,
      onStderrLine: (line) => handleStderrLine(line, state)
    })
  } catch (error) {
    return {
      envelope: failureEnvelope(op, requestId, 'internal', errorMessage(error)),
      outcome: null
    }
  }

  if (outcome.canceled) {
    return {
      envelope: failureEnvelope(op, requestId, 'canceled', '调用已取消。'),
      outcome
    }
  }

  if (outcome.timedOut) {
    const idle = outcome.timeoutKind === 'idle'
    const message = idle
      ? `媒体服务超过 ${Math.round(MEDIA_IDLE_TIMEOUT_MS / 1000)}s 无任何输出，已终止进程树。`
      : '媒体服务超时，已终止进程树。'
    return {
      envelope: failureEnvelope(op, requestId, 'timeout', message),
      outcome
    }
  }

  // 超限：绝不解析截断 JSON（哪怕截断文本看起来像合法信封）。
  if (outcome.stdoutLimitHit) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'response-too-large',
        '媒体服务响应超过 32 MiB，已按契约拒绝解析截断内容。'
      ),
      outcome
    }
  }

  const stdout = outcome.stdout.replace(/^\uFEFF/, '').trim()
  if (!stdout) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'internal',
        `媒体服务未返回响应（退出码 ${outcome.code ?? 'null'}）。`
      ),
      outcome
    }
  }

  const envelope = parseEnvelope(stdout, requestId, op)
  if (!envelope) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'internal',
        '媒体服务返回的响应不符合 1.0.0 契约（JSON / requestId / status 校验失败）。'
      ),
      outcome
    }
  }

  return { envelope, outcome }
}

function errorMessage(error: unknown): string {
  if (error instanceof PythonCliError) return error.message
  if (error instanceof Error) return error.message
  return '媒体服务调用失败。'
}

function failureEnvelope(
  op: MediaOp,
  requestId: string,
  code: MediaErrorCode,
  message: string
): MediaEnvelope {
  return {
    version: '1.0.0',
    requestId,
    op,
    ok: false,
    status: code === 'timeout' ? 'timeout' : code === 'canceled' ? 'canceled' : 'failed',
    error: {
      code,
      message,
      detail: null,
      // timeout 可重试（ADR §4.4 示例口径）；internal / 超限 / 取消不重试。
      retryable: code === 'timeout'
    },
    result: null
  }
}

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
