
/**
 * Python media-service 主进程适配层（download-probe / download-run / download-cancel / merge-run / split-run）。
 *
 * 分工与 subtitle-python.ts 一致：
 * - `python-cli.ts` 负责进程、stdin/stdout、stderr 流、超时与进程树终止；
 * - 本文件负责请求信封、NDJSON 日志/进度、响应校验与 wire → DTO 映射；
 * - 下载队列（download-queue.ts）只编排 start/cancel 与并发，不解析信封；
 * - IPC handler 只做参数传递与 runtime 事件转发。
 *
 * ADR 冻结约束（docs/round5/media-adr.md §4–§6）：
 * 1. 五类 op 超时：probe 120s / run 0 / cancel 30s / merge 0 / split 0；idle 看门狗 180s；
 * 2. stdout 单响应上限 32 MiB，超限一律 response-too-large，绝不解析截断 JSON；
 * 3. 失败信封 result:null 时，把 jobId / error 提升为 DTO 顶层字段（DownloadRunResult / DownloadCancelResult）；
 * 4. merge / split 的 partial 保留 result 且 error.code 固定 'partial'、partialOutput:true，
 *    绝不把 partial 当成功；
 * 5. split 结果 segments 必须等于 outputs.length，不等视为 internal（result 弃用）；
 * 6. 日志 / 进度事件固定 scope='download'（D11），不新增 merge/split scope；
 * 7. SplitRunOptions 缺省 mode='auto' / verify='quick'，必填化后再发送。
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
  MediaServiceError,
  MergeItemDto,
  MergePairDto,
  MergeResultDto,
  MergeRunOptions,
  MergeRunResult,
  SplitFailureDto,
  SplitOutputDto,
  SplitResultDto,
  SplitRunOptions,
  SplitRunResult
} from '../../shared/types'
import {
  PYTHON_ROOT_ENV,
  PythonCliError,
  createPythonCliRunner,
  defaultPythonExecutable,
  getPythonCliOverrides,
  type PythonCliOutcome
} from './python-cli'
import { runSplitNative } from './split-native'
import { runMergeNative } from './merge-native'

/**
 * 媒体引擎开关（Round13）：
 * - `native`（默认）：merge-run / split-run 走进程内原生执行器，不再起 Python 服务；
 * - `python`：回到 `_media_service.py`，用于一键回退与差分对照。
 *   **@deprecated** 仅保留回退与差分对照，计划 v4.26.0 移除；新代码一律走 native。
 *
 * 优先级：显式 deps.engine > 注入 deps.runner（等价 Python wire 路径，保住既有单测语义）
 * > 环境变量 `VT_MEDIA_ENGINE` > 默认 native。
 * 下载三链路（probe/run/cancel）不受此开关影响，始终走 Python（yt-dlp 生态，见决策文档）。
 */
export const MEDIA_ENGINE_ENV = 'VT_MEDIA_ENGINE'
export type MediaEngine = 'native' | 'python'
let warnedMediaPythonFallback = false

export function resolveMediaEngine(deps: MediaAdapterDeps = {}): MediaEngine {
  if (deps.engine === 'native' || deps.engine === 'python') return deps.engine
  if (deps.runner) return 'python'
  const raw = (process.env[MEDIA_ENGINE_ENV] || '').trim().toLowerCase()
  if (raw === 'python') {
    if (!warnedMediaPythonFallback) {
      warnedMediaPythonFallback = true
      console.warn(
        '[media] VT_MEDIA_ENGINE=python 已废弃（计划 v4.26.0 移除），仅保留回退/差分对照；默认走 native。'
      )
    }
    return 'python'
  }
  return 'native'
}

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
  | 'merge-run'
  | 'split-run'

/** 各 op 的硬超时（0 = 不设硬截止，靠 15s 心跳 + 180s 看门狗；ADR §4.6）。 */
export const MEDIA_OP_TIMEOUT_MS = {
  probe: 120_000,
  run: 0,
  cancel: 30_000,
  control: 30_000,
  merge: 0,
  split: 0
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
    case 'merge-run':
      return MEDIA_OP_TIMEOUT_MS.merge
    case 'split-run':
      return MEDIA_OP_TIMEOUT_MS.split
  }
}

/** 合并 / 切片的默认整批超时（0 = 只靠心跳 / 看门狗）。 */
export const MEDIA_BATCH_TIMEOUT_MS = 0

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
  | 'merge-failed'
  | 'split-failed'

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
  /** 引擎选择（缺省按 `resolveMediaEngine` 解析） */
  engine?: MediaEngine
  /** native 执行器的 ffmpeg / ffprobe / 数据根注入（测试用） */
  ffmpeg?: string
  ffprobe?: string
  dataRoot?: string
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

/** 媒体服务三个功能的事件全部固定 scope='download'（ADR D11）。 */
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

/** partial 统一落日志：保留已成功产物，但绝不当作成功。 */
function reportMediaPartial(envelope: MediaEnvelope, deps: MediaAdapterDeps): void {
  const message = envelope.error?.message || '部分成功。'
  if (envelope.error?.detail) deps.onLog?.(MEDIA_SCOPE, envelope.error.detail, 'dim')
  deps.onLog?.(MEDIA_SCOPE, `[部分成功] ${message}（已产出的文件保留，不会视为完成）`, 'warn')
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

/* ------------------------------------------------------------------ *
 * merge-run（音画合并；partial 保留 result，绝不当成功）
 * ------------------------------------------------------------------ */

function mergeFailure(
  envelope: MediaEnvelope,
  deps: MediaAdapterDeps
): MergeRunResult {
  if (envelope.status === 'partial' && envelope.result) {
    const result = mergeResultFromWire(envelope.result)
    if (!result) {
      reportMediaFailure(envelope, deps)
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'internal', message: '合并服务返回的 result 不符合契约。', detail: null, retryable: false }
      }
    }
    reportMediaPartial(envelope, deps)
    const error = mediaErrorFromEnvelope(envelope.error)
    return {
      ok: false,
      status: 'partial',
      result,
      // ADR §6.2：partial 的 error.code 固定 'partial'、partialOutput:true。
      error: { ...error, code: 'partial', partialOutput: true }
    }
  }
  reportMediaFailure(envelope, deps)
  return {
    ok: false,
    status: envelope.status === 'timeout' ? 'timeout' : 'failed',
    result: null,
    error: mediaErrorFromEnvelope(envelope.error)
  }
}

function mergeResultFromWire(data: Record<string, unknown>): MergeResultDto | null {
  const items: MergeItemDto[] = []
  for (const item of asArray(data.items)) {
    const rec = asRecord(item)
    if (!rec) continue
    items.push({
      video: asString(rec.video),
      audio: asString(rec.audio),
      subtitle: asNullableString(rec.subtitle),
      subtitleType: rec.subtitleType === 'srt' || rec.subtitleType === 'ass' ? rec.subtitleType : null,
      output: asNullableString(rec.output),
      ok: asBoolean(rec.ok),
      mode: mergeItemMode(rec.mode),
      durationSec: asNullableNumber(rec.durationSec),
      size: asNullableInteger(rec.size),
      error: asNullableString(rec.error)
    })
  }

  const mode = data.mode === 'manual' ? 'manual' : 'auto'
  const outDir = asString(data.outDir)
  if (!outDir) return null
  return {
    mode,
    outDir,
    okCount: asInteger(data.okCount),
    failCount: asInteger(data.failCount),
    items,
    warnings: asArray(data.warnings).filter((item): item is string => typeof item === 'string' && item.length > 0)
  }
}

function mergeItemMode(value: unknown): MergeItemDto['mode'] {
  return value === 'copy' || value === 'reencode' || value === 'mkv' || value === 'burn' ? value : 'none'
}

/** 手动模式字幕对：SSA 归一为 ass；其它扩展名视为无字幕并记 warning（schema 冻结口径）。 */
function normalizeMergePair(
  pair: MergePairDto,
  deps: MediaAdapterDeps,
  index: number
): Record<string, unknown> | null {
  const video = (pair.video || '').trim()
  const audio = (pair.audio || '').trim()
  if (!video || !audio) return null

  const subtitleRaw = nullableString(pair.subtitle)
  let subtitle: string | null = null
  let subtitleType: 'srt' | 'ass' | null = null
  if (subtitleRaw) {
    const ext = path.extname(subtitleRaw).toLowerCase()
    if (ext === '.srt') {
      subtitle = subtitleRaw
      subtitleType = pair.subtitleType === 'ass' || pair.subtitleType === 'srt' ? pair.subtitleType : 'srt'
    } else if (ext === '.ass' || ext === '.ssa') {
      subtitle = subtitleRaw
      subtitleType = 'ass'
    } else {
      deps.onLog?.(
        MEDIA_SCOPE,
        `[合并] 第 ${index + 1} 对字幕 ${path.basename(subtitleRaw)} 不是 srt/ass，按无字幕处理。`,
        'warn'
      )
    }
  }

  const audioType = pair.audioType === 'm4a' || pair.audioType === 'weba' ? pair.audioType : 'auto'
  return { video, audio, subtitle, subtitleType, audioType }
}

export async function mergeRun(
  options: MergeRunOptions,
  deps: MediaAdapterDeps = {}
): Promise<MergeRunResult> {
  const requestId = deps.requestId?.() || randomUUID()
  const mode = options.mode === 'manual' ? 'manual' : options.mode === 'auto' ? 'auto' : null
  if (!mode) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: { code: 'invalid-request', message: '合并模式必须是 auto 或 manual。', detail: null, retryable: false }
    }
  }

  const inputDir = nullableString(options.inputDir)
  const pairOptions = Array.isArray(options.pairs) ? options.pairs : []
  const selection = Array.isArray(options.selection)
    ? options.selection.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : []

  if (mode === 'auto') {
    if (!inputDir) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'invalid-request', message: '自动模式必须提供待合并目录 inputDir。', detail: null, retryable: false }
      }
    }
    if (pairOptions.length > 0) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'invalid-request', message: '自动模式不允许传入 pairs。', detail: null, retryable: false }
      }
    }
  } else {
    if (inputDir) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'invalid-request', message: '手动模式不允许传入 inputDir。', detail: null, retryable: false }
      }
    }
    if (pairOptions.length < 1) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'invalid-request', message: '手动模式至少需要一对视频与音轨。', detail: null, retryable: false }
      }
    }
    if (selection.length > 0) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'invalid-request', message: '手动模式不允许传入 selection。', detail: null, retryable: false }
      }
    }
    if (options.force === true) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'invalid-request', message: '手动模式不允许 force=true。', detail: null, retryable: false }
      }
    }
  }

  // 原生引擎（Round13）：进程内直调 merge-native，不再起 Python 服务。
  // 入参校验仍由上面的本地逻辑先做（与旧适配层文案一致），通过后再交原生执行器。
  if (resolveMediaEngine(deps) === 'native') {
    try {
      return await runMergeNative(options, {
        onLog: deps.onLog,
        onProgress: deps.onProgress,
        ffmpeg: deps.ffmpeg,
        ffprobe: deps.ffprobe
      })
    } catch (error) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: {
          code: 'internal',
          message: `合并原生执行器异常：${errorMessage(error)}`,
          detail: null,
          retryable: false
        }
      }
    }
  }

  const assMode = options.assMode === 'mkv' || options.assMode === 'ignore' ? options.assMode : 'burn'
  const pairs: Record<string, unknown>[] = []
  if (mode === 'manual') {
    for (let index = 0; index < pairOptions.length; index += 1) {
      const normalized = normalizeMergePair(pairOptions[index], deps, index)
      if (!normalized) {
        return {
          ok: false,
          status: 'failed',
          result: null,
          error: {
            code: 'invalid-request',
            message: `第 ${index + 1} 对缺少视频或音轨路径。`,
            detail: null,
            retryable: false
          }
        }
      }
      pairs.push(normalized)
    }
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : MEDIA_BATCH_TIMEOUT_MS
  const params: Record<string, unknown> = {
    mode,
    inputDir,
    pairs,
    selection,
    outDir: nullableString(options.outDir),
    assMode,
    force: options.force === true,
    timeoutMs
  }

  deps.onLog?.(
    MEDIA_SCOPE,
    mode === 'auto'
      ? `[合并] 自动配对：${inputDir}`
      : `[合并] 手动配对：${pairs.length} 对`,
    'dim'
  )

  const { envelope } = await invokeMediaService('merge-run', params, deps, { requestId, timeoutMs })

  if (!envelope.ok) return mergeFailure(envelope, deps)

  const result = envelope.result ? mergeResultFromWire(envelope.result) : null
  if (!result) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: { code: 'internal', message: '合并服务返回的 result 不符合契约。', detail: null, retryable: false }
    }
  }

  deps.onLog?.(
    MEDIA_SCOPE,
    `[完成] 合并 ${result.okCount}/${result.items.length} 对 → ${result.outDir}`,
    'ok'
  )
  return { ok: true, status: 'ok', result, error: null }
}

/* ------------------------------------------------------------------ *
 * split-run（视频切片；segments 必须等于 outputs.length）
 * ------------------------------------------------------------------ */

function splitFailure(
  envelope: MediaEnvelope,
  deps: MediaAdapterDeps
): SplitRunResult {
  if (envelope.status === 'partial' && envelope.result) {
    const result = splitResultFromWire(envelope.result)
    if (!result) {
      reportMediaFailure(envelope, deps)
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: { code: 'internal', message: '切片服务返回的 result 不符合契约。', detail: null, retryable: false }
      }
    }
    // ADR §6.2：segments 必须等于 outputs.length，partial 信封同样校验（与 ok 分支同口径）。
    if (result.segments !== result.outputs.length) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: {
          code: 'internal',
          message: `切片服务返回的 segments（${result.segments}）与 outputs 数量（${result.outputs.length}）不一致。`,
          detail: null,
          retryable: false
        }
      }
    }
    reportMediaPartial(envelope, deps)
    const error = mediaErrorFromEnvelope(envelope.error)
    return {
      ok: false,
      status: 'partial',
      result,
      error: { ...error, code: 'partial', partialOutput: true }
    }
  }
  if (envelope.status === 'canceled' && envelope.result) {
    const result = splitResultFromWire(envelope.result)
    if (result && result.segments === result.outputs.length) {
      deps.onLog?.(
        MEDIA_SCOPE,
        `[取消] 切片已取消，已保留 ${result.segments}/${result.plannedSegments} 段`,
        'warn'
      )
      return {
        ok: false,
        status: 'canceled',
        result,
        error: mediaErrorFromEnvelope(envelope.error)
      }
    }
  }
  reportMediaFailure(envelope, deps)
  return {
    ok: false,
    status:
      envelope.status === 'timeout'
        ? 'timeout'
        : envelope.status === 'canceled'
          ? 'canceled'
          : 'failed',
    result: null,
    error: mediaErrorFromEnvelope(envelope.error)
  }
}

function splitResultFromWire(data: Record<string, unknown>): SplitResultDto | null {
  const source = asString(data.source)
  const outDir = asString(data.outDir)
  if (!source || !outDir) return null

  const outputs: SplitOutputDto[] = []
  for (const item of asArray(data.outputs)) {
    const rec = asRecord(item)
    if (!rec) continue
    // ADR §5.5：每段必须 verified:true；未过校验的段不得出现在 outputs。
    if (rec.verified !== true) continue
    const mode = rec.mode === 'encode' ? 'encode' : 'copy'
    outputs.push({
      index: asInteger(rec.index),
      path: asString(rec.path),
      mode,
      seconds: asNumber(rec.seconds),
      size: asInteger(rec.size),
      verified: true
    })
  }

  const failed: SplitFailureDto[] = []
  for (const item of asArray(data.failed)) {
    const rec = asRecord(item)
    if (!rec) continue
    failed.push({
      index: asInteger(rec.index),
      start: asNumber(rec.start),
      end: asNumber(rec.end),
      error: asString(rec.error)
    })
  }

  return {
    source,
    outDir,
    plannedSegments: asInteger(data.plannedSegments),
    segments: asInteger(data.segments),
    outputs,
    warnings: asArray(data.warnings).filter((item): item is string => typeof item === 'string' && item.length > 0),
    failed
  }
}

export async function splitRun(
  options: SplitRunOptions,
  deps: MediaAdapterDeps = {},
  signal?: AbortSignal
): Promise<SplitRunResult> {
  const requestId = deps.requestId?.() || randomUUID()
  const file = (options.file || '').trim()
  if (!file) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: { code: 'invalid-request', message: '请先选择要切片的视频文件。', detail: null, retryable: false }
    }
  }

  const points = nullableString(options.points)
  const durations = nullableString(options.durations)
  if (points && durations) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: 'invalid-request',
        message: 'points 与 durations 只能二选一，不能同时提供。',
        detail: null,
        retryable: false
      }
    }
  }
  if (!points && !durations) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: 'invalid-request',
        message: '必须提供切点 points 或分段时长 durations 之一。',
        detail: null,
        retryable: false
      }
    }
  }

  // 原生引擎（Round13）：进程内直调 split-native，不再起 Python 服务。
  if (resolveMediaEngine(deps) === 'native') {
    try {
      return await runSplitNative(
        { ...options, file, points: points || null, durations: durations || null },
        {
          onLog: deps.onLog,
          onProgress: deps.onProgress,
          ffmpeg: deps.ffmpeg,
          ffprobe: deps.ffprobe,
          dataRoot: deps.dataRoot
        },
        signal
      )
    } catch (error) {
      return {
        ok: false,
        status: 'failed',
        result: null,
        error: {
          code: 'internal',
          message: `切片原生执行器异常：${errorMessage(error)}`,
          detail: null,
          retryable: false
        }
      }
    }
  }

  // 缺省必填化后再发送（ADR §5.5）：mode 默认 auto，verify 默认 quick。
  const mode = options.mode === 'copy' || options.mode === 'encode' ? options.mode : 'auto'
  const verify = options.verify === 'full' ? 'full' : 'quick'
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : MEDIA_BATCH_TIMEOUT_MS
  const cancelJobId = (options.jobId || '').trim()
  const params: Record<string, unknown> = {
    file,
    points,
    durations,
    mode,
    verify,
    out: nullableString(options.out),
    timeoutMs,
    ...(cancelJobId ? { jobId: cancelJobId } : {})
  }

  deps.onLog?.(
    MEDIA_SCOPE,
    `[切片] ${path.basename(file)} / ${mode} / ${verify}${points ? ' / 切点' : ' / 时长'}`,
    'dim'
  )

  // Python 回退的取消：JobManager abort 时调用 download-cancel 写
  // data/media_jobs/<jobId>/cancel.request，Python 侧 _op_split_run 轮询该文件。
  let removeAbort: (() => void) | null = null
  if (signal && cancelJobId) {
    const requestCancel = (): void => {
      void downloadCancel(
        { jobId: cancelJobId, waitMs: 5000 },
        { runner: deps.runner, config: deps.config, dataRoot: deps.dataRoot }
      ).catch(() => undefined)
    }
    if (signal.aborted) requestCancel()
    else {
      signal.addEventListener('abort', requestCancel, { once: true })
      removeAbort = () => signal.removeEventListener('abort', requestCancel)
    }
  }

  let envelope: MediaEnvelope
  try {
    ;({ envelope } = await invokeMediaService('split-run', params, deps, { requestId, timeoutMs }))
  } finally {
    removeAbort?.()
  }

  if (!envelope.ok) return splitFailure(envelope, deps)

  const result = envelope.result ? splitResultFromWire(envelope.result) : null
  if (!result) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: { code: 'internal', message: '切片服务返回的 result 不符合契约。', detail: null, retryable: false }
    }
  }
  if (result.segments !== result.outputs.length) {
    // ADR §6.2：split 的 segments 必须等于 outputs.length，不等视为内部错误。
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: 'internal',
        message: `切片服务返回的 segments（${result.segments}）与 outputs 数量（${result.outputs.length}）不一致。`,
        detail: null,
        retryable: false
      }
    }
  }

  deps.onLog?.(
    MEDIA_SCOPE,
    `[完成] 切片 ${result.segments}/${result.plannedSegments} 段 → ${result.outDir}`,
    'ok'
  )
  return { ok: true, status: 'ok', result, error: null }
}
