
/**
 * Python subtitle-service 主进程适配层（旧 calib / translate / transcribe 通道 + 新 compose）。
 *
 * 分工：
 * - `python-cli.ts` 负责进程、stdin/stdout、stderr 流、超时与进程树终止；
 * - 本文件负责请求信封、NDJSON 日志/进度、响应校验、旧 DTO 还原与错误码映射；
 * - IPC handler 只做参数传递与 runtime 事件转发，不再 import 任何 TS 引擎。
 *
 * 关键约束：
 * 1. 所有路径都必须是绝对路径；`out` 一律解析完成后才发请求；
 * 2. 翻译文件不做双语拆分：旧 CueDto 只能由 `segments` 生成；
 * 3. `timeout` / `canceled` 永远映射为 ok=false，partialOutput 只影响提示与字段，不改 ok；
 * 4. 字幕服务独立 32 MiB stdout 上限，超过上限绝不解析截断 JSON；
 * 5. DeepL 草稿只放进请求信封的 `secret`，随 stdin 进入 Python，不写 config、不进 argv/env。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import type {
  AppConfig,
  CalibRunOptions,
  CalibRunResult,
  CalibRow,
  ComposeRunOptions,
  ComposeRunResult,
  CueDto,
  LogLevel,
  LogScope,
  TranscribeJob,
  TranscribeRunOptions,
  TranscribeRunResult,
  TranslateConfig,
  TranslateRunOptions,
  TranslateRunResult
} from '../../shared/types'
import { getConfig } from './config'
import { readCalibContextTokens } from './calib-ai-config'
import { runComposeNative } from './compose-native'
import { describeBurnProfile, normalizeBurnProfile, type BurnProfileInput } from './compose-core'
import { msToTimecode, parseCues } from './srt'
import { siblingOutput, uniquePath } from './file-paths'
import {
  normalizeSubtitleLayout,
  serializeSubtitle,
  toPlatformEol,
  type SubtitleLayout
} from '../../shared/subtitle-export'
import { voiceprintDir } from './voiceprint'
import { syncAsrToEngine } from './asr-engine-sync'
import { readSettingsStore } from './settings-store'
import {
  resolveFilterDecision,
  runVoiceprintFilter,
  refilterFromJsonl,
  type VoiceprintFilterRequest,
  type VoiceprintFilterResult,
  type VoiceprintRefilterPolicy,
  type VoiceprintRefilterResult
} from './voiceprint-filter'
import {
  buildTranscribeStrategy,
  parseAgentJobInfo,
  type AgentStrategyInput,
  type AsrAgentJobInfo
} from './asr-agent'
import {
  PYTHON_ROOT_ENV,
  PythonCliError,
  createPythonCliRunner,
  defaultPythonExecutable,
  getPythonCliOverrides,
  type PythonCliOutcome
} from './python-cli'

/** 字幕服务入口（默认 <Python root>/src/features/_subtitle_cli.py）。 */
export const SUBTITLE_SERVICE_ENTRY_ENV = 'VT_SUBTITLE_SERVICE_ENTRY'
const SUBTITLE_CLI_ENTRY_REL = ['src', 'features', '_subtitle_cli.py'] as const

/** 独立 32 MiB stdout 上限（旧服务仍用 python-cli 的 128 KiB 默认）。 */
export const SUBTITLE_MAX_STDOUT_BYTES = 32 * 1024 * 1024

/** ADR 冻结的 180s 无输出判定。 */
export const SUBTITLE_IDLE_TIMEOUT_MS = 180_000

/** 各 op 的硬超时（0 = 不设自动截止，靠心跳/进程存活判断）。 */
export const SUBTITLE_OP_TIMEOUT_MS = {
  calibrate: 300_000,
  'calibrate-ai': 0,
  translate: 1_800_000,
  transcribe: 0,
  compose: 0
} as const satisfies Record<SubtitleOp, number>

export type SubtitleOp = 'calibrate' | 'calibrate-ai' | 'translate' | 'transcribe' | 'compose'

export type SubtitleErrorCode =
  | 'invalid-request'
  | 'not-found'
  | 'unreadable'
  | 'parse-error'
  | 'settings-not-ready'
  | 'ai-not-configured'
  | 'engine-unavailable'
  | 'secret-missing'
  | 'unsupported-override'
  | 'output-exists'
  | 'output-conflict'
  | 'invalid-output'
  | 'response-too-large'
  | 'engine-error'
  | 'timeout'
  | 'canceled'
  | 'internal'

export interface SubtitleServiceErrorPayload {
  code: SubtitleErrorCode
  message: string
  detail?: string | null
  retryable: boolean
  partialOutput?: boolean
}

export interface SubtitleEnvelope {
  version: '1.0.0'
  requestId: string
  op: SubtitleOp
  ok: boolean
  status: 'ok' | 'partial' | 'failed' | 'timeout' | 'canceled'
  error: SubtitleServiceErrorPayload | null
  result: Record<string, unknown> | null
}

export interface SubtitleServiceRequest {
  version: '1.0.0'
  requestId: string
  op: SubtitleOp
  params: Record<string, unknown>
}

/** 执行器入参：所有敏感串只在本层用于脱敏，不进入 argv/env。 */
export interface SubtitleServiceCall {
  request: SubtitleServiceRequest
  timeoutMs: number
  idleTimeoutMs: number
  maxStdoutBytes: number
  secrets: readonly string[]
  onStderrLine?: (line: string) => void
  signal?: AbortSignal
}

export type SubtitleServiceRunner = (call: SubtitleServiceCall) => Promise<PythonCliOutcome>

/** 解析后的字幕服务定位信息。 */
export interface SubtitleServiceConfig {
  root: string
  executable: string
  entry: string
  env?: NodeJS.ProcessEnv
}

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = (value || '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

interface SubtitleEntryCandidate {
  label: string
  path: string
}

/**
 * 字幕服务入口候选（按优先级）：
 * 1. `configurePythonCli({ entry })` 的显式字幕入口（仅接受字幕服务文件名，避免误用 agent_cli）；
 * 2. `VT_SUBTITLE_SERVICE_ENTRY`；
 * 3. Python 工程自带的 `src/features/_subtitle_cli.py`（真实可直接执行的 CLP 壳）。
 *
 * `_subtitle_service.py` 是协议实现，不是带 `__main__` 的启动入口；默认必须走
 * `_subtitle_cli.py`，否则会回到不存在的 `<root>/src/subtitle_service.py` 死路径。
 */
function subtitleEntryCandidates(
  root: string,
  env: NodeJS.ProcessEnv,
  overrides: { entry?: string }
): SubtitleEntryCandidate[] {
  const candidates: SubtitleEntryCandidate[] = []
  const override = (overrides.entry || '').trim()
  if (override && /(?:^|[\\/])(?:_subtitle_cli|_subtitle_service)\.py$/.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }

  const envEntry = (env[SUBTITLE_SERVICE_ENTRY_ENV] || '').trim()
  if (envEntry) {
    candidates.push({ label: SUBTITLE_SERVICE_ENTRY_ENV, path: path.resolve(envEntry) })
  }

  candidates.push({
    label: '默认入口',
    path: path.join(root, ...SUBTITLE_CLI_ENTRY_REL)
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
 * 解析字幕服务入口。
 * root / executable 与 python-cli 共用同一套显式配置与环境变量，默认入口固定在
 * Python 工程实际存在的 `src/features/_subtitle_cli.py`。
 */
export function resolveSubtitleServiceConfig(
  env: NodeJS.ProcessEnv = process.env
): SubtitleServiceConfig {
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
  const candidates = subtitleEntryCandidates(root, env, overrides)
  const entry = candidates.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = candidates
      .map((candidate) => `- ${candidate.label}: ${candidate.path}`)
      .join('\n')
    throw new PythonCliError(
      'missing-entry',
      `字幕服务入口不存在。已检查以下候选：\n${checked}\n请检查 ${PYTHON_ROOT_ENV} 或 ${SUBTITLE_SERVICE_ENTRY_ENV}。`
    )
  }

  return { root, executable, entry, env: overrides.env }
}

/** 生产执行器：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export function createSubtitleServiceRunner(
  config: SubtitleServiceConfig
): SubtitleServiceRunner {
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
      redact: (text) => redactSecrets(text, call.secrets),
      onStderrLine: call.onStderrLine,
      signal: call.signal
    })
}

/** 日志/进度回调：handler 转成 runtime 事件，测试直接收集。 */
export interface SubtitleAdapterDeps {
  runner?: SubtitleServiceRunner
  config?: SubtitleServiceConfig
  getConfig?: () => AppConfig
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  /** 取消信号：由批量队列注入，最终传给 python-cli 终止进程树。 */
  signal?: AbortSignal
  /** 队列按并发槽静态切分的请求 RPM 预算（内部参数，不来自渲染层 DTO）。 */
  translateRpm?: number
  /** 队列配置的翻译分块重试上限（内部参数，不来自渲染层 DTO）。 */
  translateMaxRetries?: number
  now?: () => Date
  requestId?: () => string
  /**
   * 声纹筛选执行器（Round13）：缺省走 `voiceprint-filter.ts` 的真实 Python 链路；
   * 单测注入 fake，避免在测试里起真实解释器。
   */
  voiceprintFilter?: (request: VoiceprintFilterRequest) => Promise<VoiceprintFilterResult>
  /** 覆盖声纹目录（测试用）；缺省 `voiceprintDir()`。 */
  voiceprintDir?: string
  /**
   * 新链路（ASR Agent）声纹 0 重转写重算执行器：读 `subtitle.agent.jsonl` 重算 keep/review/drop；
   * 缺省走 `voiceprint-filter.refilterFromJsonl`（纯 TS、不起子进程）；单测可注入 fake。
   */
  refilterJsonl?: (
    jsonlPath: string,
    policy: VoiceprintRefilterPolicy
  ) => Promise<VoiceprintRefilterResult> | VoiceprintRefilterResult
  /**
   * 内嵌字幕原生执行器（单测注入 fake，避免真起 ffmpeg）；缺省 `runComposeNative`。
   */
  composeNative?: typeof runComposeNative
  /**
   * 主进程内部 strategy 覆盖（单测用，不来自 UI；整份覆盖、不回填语言/声纹；传 null 则不带 strategy）；
   * 缺省按自动检测到的语言与声纹筛选决策自动组装。
   */
  agentStrategy?: AgentStrategyInput | null
}

/** 密钥脱敏：最长优先替换，避免短串先替换破坏长串匹配。 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text
  const unique = Array.from(new Set(secrets.filter((secret) => typeof secret === 'string' && secret.length > 0)))
    .sort((a, b) => b.length - a.length)
  for (const secret of unique) result = result.split(secret).join('***')
  return result
}

function scopeForOp(op: SubtitleOp): LogScope {
  return op === 'calibrate' || op === 'calibrate-ai' ? 'calib' : op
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

function asInteger(value: unknown): number {
  return Math.max(0, Math.round(asNumber(value)))
}

function asBoolean(value: unknown): boolean {
  return value === true
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 把 CueDto 只从 segments 生成（禁止拆双语 SRT 文本）。 */
function cuesFromSegments(value: unknown): CueDto[] {
  const cues: CueDto[] = []
  for (const item of asArray(value)) {
    const segment = asRecord(item)
    if (!segment) continue
    const startMs = asInteger(segment.startMs)
    const endMs = Math.max(startMs, asInteger(segment.endMs))
    cues.push({
      no: asInteger(segment.no) || cues.length + 1,
      start: msToTimecode(startMs),
      end: msToTimecode(endMs),
      text: asString(segment.source),
      ...(typeof segment.translated === 'string' && segment.translated.length > 0
        ? { translated: segment.translated }
        : {})
    })
  }
  return cues
}

/** 响应信封的本地校验：requestId / version / op / ok 与 status / error / result 一致性。 */
function parseEnvelope(
  stdout: string,
  requestId: string,
  op: SubtitleOp
): SubtitleEnvelope | null {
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
  const status = asString(record.status) as SubtitleEnvelope['status']
  if (!['ok', 'partial', 'failed', 'timeout', 'canceled'].includes(status)) return null

  const result = record.result === null ? null : asRecord(record.result)
  let error: SubtitleServiceErrorPayload | null = null
  if (record.error !== null && record.error !== undefined) {
    const errorRecord = asRecord(record.error)
    if (!errorRecord || typeof errorRecord.code !== 'string' || typeof errorRecord.message !== 'string') {
      return null
    }
    error = {
      code: errorRecord.code as SubtitleErrorCode,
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
  op: SubtitleOp
  lastSeq: number
  secrets: readonly string[]
  onLog?: SubtitleAdapterDeps['onLog']
  onProgress?: SubtitleAdapterDeps['onProgress']
}

const LOG_LEVELS = new Set(['dim', 'info', 'ok', 'warn', 'err', 'think'])

/**
 * stderr NDJSON 单行处理。
 * 只有 `requestId` 匹配且 `seq` 严格递增的事件才会进入日志/进度；
 * 非 JSON 行或协议不合法的事件只作为脱敏后的诊断日志，绝不影响最终响应解析。
 */
function handleStderrLine(line: string, state: StderrState): void {
  const raw = line.trimEnd()
  if (!raw.trim()) return

  const scope = scopeForOp(state.op)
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
        state.onLog?.(scope, redactSecrets(message, state.secrets), level as LogLevel)
        return
      }
    }

    if (validProtocol && type === 'progress') {
      const label = asString(event.label)
      const pct = Math.max(0, Math.min(100, Math.round(asNumber(event.pct))))
      if (label) {
        state.lastSeq = seq
        state.onProgress?.(scope, redactSecrets(label, state.secrets), pct)
        return
      }
    }
  }

  // 非 JSON / 协议不符：只能作为日志，且先脱敏；不会污染响应。
  state.onLog?.(scope, redactSecrets(raw, state.secrets), 'dim')
}

interface InvokeOutcome {
  envelope: SubtitleEnvelope
  outcome: PythonCliOutcome | null
  expectedOutput: string | null
}

/** 统一调用：合成超时 / 取消 / 超限 / 解析失败的错误信封。 */
async function invokeSubtitleService(
  op: SubtitleOp,
  params: Record<string, unknown>,
  deps: SubtitleAdapterDeps,
  options: {
    secrets?: readonly string[]
    timeoutMs?: number
    expectedOutput?: string | null
  } = {}
): Promise<InvokeOutcome> {
  const requestId = deps.requestId?.() || randomUUID()
  const secrets = options.secrets ?? []
  const expectedOutput = options.expectedOutput ?? null
  const timeoutMs = options.timeoutMs ?? SUBTITLE_OP_TIMEOUT_MS[op]
  const request: SubtitleServiceRequest = { version: '1.0.0', requestId, op, params }

  const state: StderrState = {
    requestId,
    op,
    lastSeq: 0,
    secrets,
    onLog: deps.onLog,
    onProgress: deps.onProgress
  }

  let runner: SubtitleServiceRunner
  try {
    runner =
      deps.runner ??
      createSubtitleServiceRunner(deps.config ?? resolveSubtitleServiceConfig())
  } catch (error) {
    return {
      envelope: failureEnvelope(op, requestId, 'internal', errorMessage(error)),
      outcome: null,
      expectedOutput
    }
  }

  let outcome: PythonCliOutcome
  try {
    outcome = await runner({
      request,
      timeoutMs,
      idleTimeoutMs: SUBTITLE_IDLE_TIMEOUT_MS,
      maxStdoutBytes: SUBTITLE_MAX_STDOUT_BYTES,
      secrets,
      onStderrLine: (line) => handleStderrLine(line, state),
      signal: deps.signal
    })
  } catch (error) {
    return {
      envelope: failureEnvelope(op, requestId, 'internal', errorMessage(error)),
      outcome: null,
      expectedOutput
    }
  }

  if (outcome.canceled) {
    return {
      envelope: failureEnvelope(op, requestId, 'canceled', '调用已取消。', partialOutput(expectedOutput)),
      outcome,
      expectedOutput
    }
  }

  if (outcome.timedOut) {
    const idle = outcome.timeoutKind === 'idle'
    const message = idle
      ? `字幕服务超过 ${Math.round(SUBTITLE_IDLE_TIMEOUT_MS / 1000)}s 无任何输出，已终止进程树。`
      : '字幕服务超时，已终止进程树。'
    return {
      envelope: failureEnvelope(op, requestId, 'timeout', message, partialOutput(expectedOutput)),
      outcome,
      expectedOutput
    }
  }

  // 超限：绝不解析截断 JSON（哪怕截断文本看起来像合法信封）。
  if (outcome.stdoutLimitHit) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'response-too-large',
        '字幕服务响应超过 32 MiB，已按契约拒绝解析截断内容。',
        partialOutput(expectedOutput)
      ),
      outcome,
      expectedOutput
    }
  }

  const stdout = outcome.stdout.replace(/^\uFEFF/, '').trim()
  if (!stdout) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'internal',
        `字幕服务未返回响应（退出码 ${outcome.code ?? 'null'}）。`
      ),
      outcome,
      expectedOutput
    }
  }

  const envelope = parseEnvelope(stdout, requestId, op)
  if (!envelope) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'internal',
        '字幕服务返回的响应不符合 1.0.0 契约（JSON / requestId / status 校验失败）。'
      ),
      outcome,
      expectedOutput
    }
  }

  // 服务声明的 partialOutput 优先；否则本层探测预期输出是否存在。
  if (!envelope.ok && envelope.error && !envelope.error.partialOutput) {
    envelope.error.partialOutput = partialOutput(expectedOutput)
  }

  return { envelope, outcome, expectedOutput }
}

function errorMessage(error: unknown): string {
  if (error instanceof PythonCliError) return error.message
  if (error instanceof Error) return error.message
  return '字幕服务调用失败。'
}

function partialOutput(expectedOutput: string | null): boolean {
  if (!expectedOutput) return false
  try {
    return fs.existsSync(expectedOutput)
  } catch {
    return false
  }
}

function failureEnvelope(
  op: SubtitleOp,
  requestId: string,
  code: SubtitleErrorCode,
  message: string,
  partial = false
): SubtitleEnvelope {
  return {
    version: '1.0.0',
    requestId,
    op,
    ok: false,
    status: code === 'timeout' ? 'timeout' : code === 'canceled' ? 'canceled' : 'failed',
    error: { code, message, detail: null, retryable: false, ...(partial ? { partialOutput: true } : {}) },
    result: null
  }
}

/** 服务失败时统一转旧 DTO 的 error 文本，并把半成品情况写进日志。 */
function reportFailure(
  result: { ok: boolean; error?: string; errorCode?: string; partialOutput?: boolean },
  envelope: SubtitleEnvelope,
  scope: LogScope,
  deps: SubtitleAdapterDeps,
  secrets: readonly string[] = []
): void {
  const message = envelope.error?.message || '字幕服务返回失败。'
  result.error = message
  if (envelope.error?.code) result.errorCode = envelope.error.code
  if (envelope.error?.detail) {
    deps.onLog?.(scope, redactSecrets(envelope.error.detail, secrets), 'dim')
  }
  if (envelope.error?.partialOutput) {
    result.partialOutput = true
    deps.onLog?.(
      scope,
      `[半成品] 失败时可能已留下输出文件（${envelope.error.code}）；不会视为成功，请检查后重试。`,
      'warn'
    )
  }
  deps.onLog?.(scope, `[失败] ${message}`, 'err')
}

/* ------------------------------------------------------------------ *
 * calib（机械校准）
 * ------------------------------------------------------------------ */

/**
 * AI 校准 style 归一：旧 'term' 别名 → Python 规范 'term-locked'；空 / auto 回落 null。
 * 取值必须落在 Python `STYLES`（auto/term/rewrite/term-locked）内，否则不进 params。
 */
function canonicalAiStyle(value: unknown): string | null {
  const raw = String(value || '').trim()
  if (!raw || raw === 'auto') return null
  if (raw === 'term') return 'term-locked'
  if (raw === 'term-locked' || raw === 'rewrite') return raw
  return null
}

/** 已保存校准高级项快照；设置服务未就绪时返回 null（不伪造默认值）。 */
function calibSnapshot(deps: SubtitleAdapterDeps): CalibConfigSnapshot | null {
  let appConfig: AppConfig | null = null
  try {
    appConfig = deps.getConfig ? deps.getConfig() : getConfig()
  } catch {
    appConfig = null
  }
  if (!appConfig) return null
  const calib = appConfig.calib || ({} as AppConfig['calib'])
  const advanced = appConfig.calibAdvanced || ({} as AppConfig['calibAdvanced'])
  const subtitle = appConfig.subtitle || ({} as AppConfig['subtitle'])
  return {
    style: asString(calib.style),
    thinking: asBoolean(calib.thinking),
    webEnabled: asBoolean(calib.webEnabled),
    effort: asString(calib.effort),
    blockSize: asInteger(calib.blockSize),
    blockChars: asInteger(calib.blockChars),
    // 输入预算统一由「全局 AI → 上下文窗口」决定：旧配置里的超大值按窗口夹取，
    // 避免设置页出现「窗口 128K / 预算 1M」两套数字。
    contextTokens: (() => {
      const window = readCalibContextTokens({ env: process.env })
      const stored = asInteger(advanced.contextTokens)
      return stored > 0 ? Math.min(stored, window) : window
    })(),
    maxTokens: asInteger(advanced.maxTokens),
    mediaEnabled: asBoolean(advanced.mediaEnabled),
    thinkRounds: asInteger(advanced.thinkRounds),
    clusterEnabled: asBoolean(advanced.clusterEnabled),
    clusterMembers: asString(advanced.clusterMembers),
    clusterRounds: asInteger(advanced.clusterRounds),
    customPrompt: asString(subtitle.customPrompt)
  }
}

interface CalibConfigSnapshot {
  style: string
  thinking: boolean
  webEnabled: boolean
  effort: string
  blockSize: number
  blockChars: number
  contextTokens: number
  maxTokens: number
  mediaEnabled: boolean
  thinkRounds: number
  clusterEnabled: boolean
  clusterMembers: string
  clusterRounds: number
  customPrompt: string
}

/**
 * 不在校准 CLI 参数白名单内的高级项：逐条说明当前引擎为何不消费。
 * 键名与 settings/groups/calib.json、calib-advanced.json 一一对应。
 */
const CALIB_UNSUPPORTED_REASONS: ReadonlyArray<{ key: string; reason: string }> = [
  { key: 'thinking', reason: '思考开关由引擎自身设置仓库读取，单次 CLI 作业不接受覆盖' },
  { key: 'webEnabled', reason: '联网检索由引擎自身设置仓库读取，单次 CLI 作业不接受覆盖' },
  { key: 'effort', reason: '推理强度由引擎自身设置仓库读取，单次 CLI 作业不接受覆盖' },
  { key: 'blockSize', reason: '分块条数由引擎设置仓库持有，校准 CLI 参数白名单未开放该覆盖' },
  { key: 'blockChars', reason: '分块字符预算由引擎设置仓库持有，校准 CLI 参数白名单未开放该覆盖' },
  { key: 'contextTokens', reason: '输入上下文预算由引擎设置仓库持有，校准 CLI 不随作业下发' },
  { key: 'maxTokens', reason: '输出 token 上限由引擎设置仓库持有，校准 CLI 不随作业下发' },
  { key: 'thinkRounds', reason: '思考轮次由引擎内部兜底与设置仓库控制，CLI 不随作业下发' },
  { key: 'clusterEnabled', reason: '集群评审是 Agent 托管模式能力，单次 CLI 进程不支持多模型协作' },
  { key: 'clusterMembers', reason: '集群成员名单仅 Agent 托管模式生效，单次 CLI 进程不读取' },
  { key: 'clusterRounds', reason: '评审-整改轮次仅 Agent 托管模式生效，单次 CLI 进程不读取' },
  { key: 'mediaEnabled', reason: '音画证据需在页面选择证据媒体文件；开关本身不是路径，CLI mediaPath 无法据此取值' }
]

/** 把未被当前引擎消费的高级项逐条写进日志（键 + 原因），不伪造对应参数。 */
function logUnsupportedCalibItems(
  deps: SubtitleAdapterDeps,
  scope: LogScope,
  active: ReadonlyArray<keyof CalibConfigSnapshot>
): void {
  const activeSet = new Set(active)
  for (const item of CALIB_UNSUPPORTED_REASONS) {
    if (!activeSet.has(item.key as keyof CalibConfigSnapshot)) continue
    deps.onLog?.(scope, `[高级项·当前引擎不覆盖] ${item.key}：${item.reason}`, 'dim')
  }
}

export async function calibrateSubtitle(
  options: CalibRunOptions,
  deps: SubtitleAdapterDeps = {}
): Promise<CalibRunResult> {
  const src = (options.src || '').trim()
  const mode = options.mode || 'bi'
  const statsOnly = Boolean(options.statsOnly)
  const scope: LogScope = 'calib'

  if (!src) {
    return { ok: false, userError: true, error: '请先选择一个 .srt 字幕文件' }
  }
  if (!fs.existsSync(src)) {
    return { ok: false, userError: true, error: `字幕文件不存在：${src}` }
  }

  let out: string | null = null
  let report: string | null = null
  if (!statsOnly) {
    const base = options.out || siblingOutput(src, '.calib')
    out = uniquePath(base)
    if (options.report !== false) {
      report = out.slice(0, out.length - path.extname(out).length) + '.md'
    }
  }

  const params: Record<string, unknown> = {
    src,
    mode,
    fixEn: Boolean(options.fixEn),
    statsOnly,
    out,
    outputPolicy: 'unique',
    report,
    timeoutMs: SUBTITLE_OP_TIMEOUT_MS.calibrate
  }

  // 机械校准（calibrate）白名单只认 src/mode/fixEn/statsOnly/out/report；
  // 风格 / 思考 / 联网 / 强度 / 分块 / token / 集群等高级项均不进入本次参数。
  const snap = calibSnapshot(deps)
  if (snap) {
    logUnsupportedCalibItems(deps, scope, [
      'style',
      'thinking',
      'webEnabled',
      'effort',
      'blockSize',
      'blockChars',
      'contextTokens',
      'maxTokens',
      'thinkRounds',
      'clusterEnabled',
      'clusterMembers',
      'clusterRounds',
      'mediaEnabled'
    ])
  }

  deps.onLog?.(scope, `[校准] 模式: ${mode}${options.fixEn ? ' + 英文行修正(--fix-en)' : ''}`, 'dim')
  deps.onLog?.(scope, `[校准] 输入: ${path.basename(src)}`, 'dim')
  if (out) deps.onLog?.(scope, `[校准] 输出: ${out}`, 'dim')

  const { envelope } = await invokeSubtitleService('calibrate', params, deps, {
    expectedOutput: out
  })

  if (!envelope.ok || !envelope.result) {
    const result: CalibRunResult = { ok: false, userError: envelope.error?.code === 'not-found' }
    reportFailure(result, envelope, scope, deps)
    if (envelope.error?.partialOutput && out) result.out = out
    return result
  }

  const data = envelope.result
  const rows: CalibRow[] = []
  for (const item of asArray(data.rows)) {
    const row = asRecord(item)
    if (!row) continue
    rows.push({
      no: asInteger(row.no),
      old: asString(row.old),
      new: asString(row.new),
      ref: asString(row.ref)
    })
  }
  const hits: Record<string, number> = {}
  const hitsRecord = asRecord(data.hits)
  if (hitsRecord) {
    for (const [key, value] of Object.entries(hitsRecord)) hits[key] = asInteger(value)
  }

  const finalOut = asNullableString(data.output) || out || ''
  const finalReport = asNullableString(data.report) || report || ''
  const seconds = asNumber(data.seconds).toFixed(2)

  const result: CalibRunResult = {
    ok: true,
    mode: asString(data.modeInput) || mode,
    statsOnly,
    out: finalOut,
    report: finalReport,
    changes: asInteger(data.changes),
    hits,
    rows,
    seconds
  }

  deps.onLog?.(scope, `[校准] 存在术语表错误形式的块: ${formatHits(hits)}`, 'dim')
  if (finalOut) {
    deps.onLog?.(
      scope,
      `已写入：${finalOut}（${result.changes} 处文本改动，序号/时间轴/空行/换行/BOM 保持原样）`,
      'ok'
    )
  }
  if (finalReport) deps.onLog?.(scope, `报告：${finalReport}（${result.changes} 处文本改动）`, 'dim')
  return result
}

/** AI 多轮复校：第 1 轮可指定新 out；第 >1 轮沿用上一轮产物并覆盖。 */
export async function calibrateAiSubtitle(
  options: CalibRunOptions,
  deps: SubtitleAdapterDeps = {}
): Promise<CalibRunResult> {
  const src = (options.src || '').trim()
  const mode = options.mode || 'bi'
  const round = Math.max(1, Math.floor(options.round || 1))
  const scope: LogScope = 'calib'

  if (!src) {
    return { ok: false, userError: true, error: '请先选择一个 .srt 字幕文件' }
  }
  if (!fs.existsSync(src)) {
    return { ok: false, userError: true, error: `字幕文件不存在：${src}` }
  }

  const resumeFrom = round > 1 ? src : null
  const defaultOut = round > 1 ? src : siblingOutput(src, '.ai')
  const out = round > 1 ? defaultOut : uniquePath(options.out || defaultOut)
  const report =
    options.report === false
      ? null
      : out.slice(0, out.length - path.extname(out).length) + '.md'

  // 已保存高级项 → calibrate-ai 参数白名单映射：
  //   style          ← calib.style（term 归一为 term-locked；空/auto 回落 null）
  //   taskInstruction← subtitle.customPrompt（文稿提示，空串回落 null）
  // 其余高级项不在白名单，逐条记录原因，不伪造参数。
  const snap = calibSnapshot(deps)
  const style = snap ? canonicalAiStyle(snap.style) : null
  const taskInstruction = snap && snap.customPrompt.trim() ? snap.customPrompt.trim() : null

  const params: Record<string, unknown> = {
    src,
    mode,
    out,
    outputPolicy: round > 1 ? 'overwrite' : 'unique',
    report,
    fixEn: Boolean(options.fixEn),
    round,
    resumeFrom,
    style,
    prevChanges: [],
    title: null,
    mediaPath: null,
    taskInstruction,
    timeoutMs: SUBTITLE_OP_TIMEOUT_MS['calibrate-ai']
  }

  deps.onLog?.(scope, `[AI 校准] 第 ${round} 轮，输入: ${path.basename(src)}`, 'dim')
  deps.onLog?.(scope, `[AI 校准] 输出: ${out}`, 'dim')
  deps.onLog?.(
    scope,
    `[AI 校准] 风格: ${style || '自动'}；文稿提示: ${taskInstruction ? '已带入' : '未设置'}`,
    'dim'
  )
  if (snap) {
    logUnsupportedCalibItems(deps, scope, [
      'thinking',
      'webEnabled',
      'effort',
      'blockSize',
      'blockChars',
      'contextTokens',
      'maxTokens',
      'thinkRounds',
      'clusterEnabled',
      'clusterMembers',
      'clusterRounds',
      'mediaEnabled'
    ])
  }

  const { envelope } = await invokeSubtitleService('calibrate-ai', params, deps, {
    expectedOutput: out
  })

  if (!envelope.ok || !envelope.result) {
    const result: CalibRunResult = { ok: false, userError: envelope.error?.code === 'not-found' }
    reportFailure(result, envelope, scope, deps)
    if (envelope.error?.partialOutput && out) result.out = out
    return result
  }

  const data = envelope.result
  const finalOut = asNullableString(data.output) || out
  const finalReport = asNullableString(data.report) || report || ''
  const result: CalibRunResult = {
    ok: true,
    mode: asString(data.modeInput) || mode,
    out: finalOut,
    report: finalReport,
    round: asInteger(data.round) || round,
    scriptChanges: asInteger(data.scriptChanges),
    aiChanges: asInteger(data.aiChanges),
    rejected: asInteger(data.rejected),
    seconds: asNumber(data.seconds).toFixed(2)
  }

  deps.onLog?.(
    scope,
    `[AI 校准] 完成：脚本 ${result.scriptChanges} 处 / AI ${result.aiChanges} 处 / 拒绝 ${result.rejected} 条`,
    'ok'
  )
  if (finalReport) deps.onLog?.(scope, `[AI 校准] 报告：${finalReport}`, 'dim')
  return result
}

function formatHits(hits: Record<string, number>): string {
  const keys = Object.keys(hits)
  if (!keys.length) return '无（已统一）'
  return '{' + keys.map((key) => JSON.stringify(key) + ': ' + hits[key]).join(', ') + '}'
}

/* ------------------------------------------------------------------ *
 * translate
 * ------------------------------------------------------------------ */

const TRANSLATE_ENGINES = new Set(['bing', 'google', 'deeplx', 'deepl'])

/** Python 内置 DeepLx 端点；自定义端点 R4-01 前返回 unsupported-override。 */
const PYTHON_DEEPLX_DEFAULT = 'https://api.deeplx.org/translate'

const SUFFIX: Record<string, string> = {
  简体中文: '.zh',
  繁体中文: '.zh-tw',
  英语: '.en',
  日语: '.ja',
  韩语: '.ko'
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Math.floor(Number(value))
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, num))
}

export function targetSuffix(target: string): string {
  const trimmed = target.trim()
  if (SUFFIX[trimmed]) return SUFFIX[trimmed]
  if (/^[a-zA-Z]{2,8}(-[a-zA-Z]{2,8})?$/.test(trimmed)) return '.' + trimmed.toLowerCase()
  return '.zh'
}

/**
 * 翻译产物按「字幕排布」重排。
 *
 * Python `translate` 命令固定按 ORIGINAL_ON_TOP（原文在上、译文在下）落盘
 * （`features/_api/commands/translate.py`），而 Python GUI 的翻译任务是把
 * `SubtitleConfig.subtitle_layout`（默认 TRANSLATE_ON_TOP）交给 `ASRData.save`
 * 出主输出（`vt_engine/pipeline.py`）。TS 壳以 `config.subtitle.layout` 为唯一真值，
 * 因此引擎产物落盘后在这里做一次等价重排，让「排布」同时作用于 保存▾ 与翻译直出的 .srt。
 *
 * 返回非空字符串表示未重排的原因（只记日志，不影响翻译成功）。
 */
export function applySubtitleLayoutToOutput(
  out: string,
  cues: CueDto[],
  layout: SubtitleLayout
): string | null {
  // 引擎原稿就是「原文在上」，与目标一致时不重写，避免无意义地改动文件。
  if (layout === '原文在上') return null
  if (path.extname(out).toLowerCase() !== '.srt') {
    return `输出不是 .srt（${path.extname(out) || '无扩展名'}），排布「${layout}」未重排`
  }
  if (cues.length === 0) return '没有可重排的 cue，保留引擎原稿'
  try {
    fs.writeFileSync(out, toPlatformEol(serializeSubtitle(cues, { format: 'srt', layout })), 'utf8')
  } catch (error) {
    return `重排写入失败（${error instanceof Error ? error.message : String(error)}），保留引擎原稿`
  }
  return null
}

export interface TranslatePlan {
  engine: string
  target: string
  threads: number
  deeplxEndpoint: string
  secret: { deeplKey: string } | null
  deeplPro: boolean
}

/** 翻译参数预检：批量在扫描前先跑一次，避免每个文件重复报同一个配置错误。 */
export function resolveTranslatePlan(
  options: TranslateRunOptions,
  appConfig: AppConfig
): { ok: true; plan: TranslatePlan } | { ok: false; error: string } {
  const merged: TranslateConfig = { ...appConfig.translate, ...(options.options || {}) }
  const engine = (merged.service || '').trim() || 'bing'
  if (!TRANSLATE_ENGINES.has(engine)) {
    return { ok: false, error: `不支持的翻译引擎：${engine}` }
  }

  const target = (merged.target || '').trim() || '简体中文'
  const threads = clampInt(merged.threads, 1, 16, 4)
  const deeplxEndpoint = (merged.deeplxEndpoint || '').trim()
  if (engine === 'deeplx' && deeplxEndpoint && deeplxEndpoint !== PYTHON_DEEPLX_DEFAULT) {
    return {
      ok: false,
      error: `DeepLx 自定义端点暂不支持（Python 服务只接受内置 ${PYTHON_DEEPLX_DEFAULT}）：${deeplxEndpoint}`
    }
  }

  const secret = engine === 'deepl' ? { deeplKey: (merged.deeplKey || '').trim() } : null
  if (secret && !secret.deeplKey) {
    return { ok: false, error: 'DeepL 已启用但未配置密钥：请先在设置页填写 DeepL Key。' }
  }

  return {
    ok: true,
    plan: {
      engine,
      target,
      threads,
      deeplxEndpoint,
      secret,
      deeplPro: Boolean(merged.deeplPro)
    }
  }
}

export async function translateSubtitle(
  options: TranslateRunOptions,
  deps: SubtitleAdapterDeps = {}
): Promise<TranslateRunResult> {
  const src = (options.src || '').trim()
  const scope: LogScope = 'translate'
  if (!src) return { ok: false, error: '请先选择一个 .srt 字幕文件' }
  if (!fs.existsSync(src)) return { ok: false, error: `字幕文件不存在：${src}` }

  const appConfig = deps.getConfig ? deps.getConfig() : getConfig()
  const planned = resolveTranslatePlan(options, appConfig)
  if (!planned.ok) return { ok: false, error: planned.error }
  const { engine, target, threads, secret } = planned.plan

  let out: string
  let outputPolicy: 'unique' | 'overwrite'
  if (options.out && options.out.trim()) {
    out = options.out.trim()
    outputPolicy = 'overwrite'
  } else {
    out = uniquePath(siblingOutput(src, targetSuffix(target)))
    outputPolicy = 'unique'
  }

  const rpm = clampInt(deps.translateRpm, 1, 600, 60)
  const maxRetries = clampInt(deps.translateMaxRetries, 0, 5, 2)
  const params: Record<string, unknown> = {
    src,
    out,
    outputPolicy,
    target,
    engine,
    threads,
    batch: 20,
    deeplPro: planned.plan.deeplPro,
    deeplxEndpoint: engine === 'deeplx' ? null : null,
    secret,
    rpm,
    maxRetries,
    timeoutMs: SUBTITLE_OP_TIMEOUT_MS.translate
  }

  deps.onLog?.(scope, `[翻译] 引擎: ${engine} / 目标: ${target} / 线程: ${threads}（限速 ${rpm} RPM，分块重试 ${maxRetries} 次）`, 'dim')
  deps.onLog?.(scope, `[翻译] 输出: ${out}`, 'dim')

  const { envelope } = await invokeSubtitleService('translate', params, deps, {
    secrets: secret ? [secret.deeplKey] : [],
    expectedOutput: out
  })

  if (!envelope.result) {
    const result: TranslateRunResult = { ok: false }
    reportFailure(result, envelope, scope, deps, secret ? [secret.deeplKey] : [])
    if (envelope.error?.partialOutput) {
      result.partialOutput = true
      result.out = out
    }
    return result
  }

  const data = envelope.result
  const cues = cuesFromSegments(data.segments)
  const errors = asInteger(data.errors)
  const total = asInteger(data.total)
  const result: TranslateRunResult = {
    ok: true,
    out: asNullableString(data.output) || out,
    errors,
    total,
    cues
  }

  // 排布真值在 config.subtitle.layout：引擎按「原文在上」落盘，这里按用户选择重排。
  const layout = normalizeSubtitleLayout(appConfig.subtitle?.layout)
  const outPath = result.out || out
  const layoutIssue = applySubtitleLayoutToOutput(outPath, cues, layout)
  if (layoutIssue) {
    deps.onLog?.(scope, `[排布] ${layoutIssue}`, 'warn')
  } else if (layout !== '原文在上') {
    deps.onLog?.(scope, `[排布] 输出已按「${layout}」重排：${outPath}`, 'dim')
  }

  const failedChunks = asInteger(data.failedChunks)
  const status = envelope.status
  if (status === 'partial' || failedChunks > 0 || errors > 0) {
    deps.onLog?.(
      scope,
      `[完成·部分] 已译 ${Math.max(0, total - errors)}/${total} 条；` +
        `失败 ${errors} 条 / ${failedChunks} 块，输出为部分结果：${result.out}`,
      'warn'
    )
  } else {
    deps.onLog?.(scope, `[完成] 已译 ${total} 条 → ${result.out}`, 'ok')
  }
  return result
}

/* ------------------------------------------------------------------ *
 * transcribe
 * ------------------------------------------------------------------ */

/** 与旧 TS 一致的界面语言标签 → ISO 码。 */
const LANG_CODE: Record<string, string> = {
  自动检测: '', 自动: '', auto: '',
  英语: 'en', '英语（English）': 'en', en: 'en',
  日语: 'ja', 日本語: 'ja', ja: 'ja',
  韩语: 'ko', ko: 'ko',
  中文: 'zh', 简体中文: 'zh', zh: 'zh'
}

/** 旧 ASR 非 language 覆盖键：只记录 override-ignored，不透传给 Python。 */
const IGNORED_ASR_OVERRIDES = [
  'mode',
  'baseUrl',
  'key',
  'model',
  'prompt',
  'protocol',
  'smartSplit',
  'wordTimestamps',
  'localModel',
  'localModelDir'
] as const

/* ------------------------------------------------------------------ *
 * 声纹筛选执行链（Round13 / W2 补齐）
 * ------------------------------------------------------------------ */

/**
 * 转录完成后的声纹筛选。
 *
 * 触发条件（缺一不跑，且**根本不起进程**）：
 * 1. `VT_VOICEPRINT_FILTER` 不为 `off`；
 * 2. `selection.json.auto_filter === true`；
 * 3. `selection.json.enabled` 归一后非空。
 *
 * 失败 / 熔断只落日志：绝不删除或改写已产出的 SRT（处置权在 Python `filter_srt`，
 * 熔断时它自己把候选写到 `_疑似误杀.srt`）。
 */
/**
 * 新链路（ASR Agent）：用 `jobs[i].agent.jsonl` 重算声纹筛选（0 重转写、0 子进程）。
 * 阈值 / 熔断 / 输出命名与旧链 `filter_srt` 同一口径（见 voiceprint-filter.ts）。
 */
async function refilterAgentVoiceprint(
  agent: AsrAgentJobInfo,
  job: TranscribeJob,
  dir: string,
  decision: { templates: string[]; mode: 'precision' | 'recall' },
  deps: SubtitleAdapterDeps
): Promise<VoiceprintRefilterResult> {
  const jsonl = agent.jsonl
  if (!jsonl) {
    return { ok: false, code: 'engine-error', error: `agent 运行 ${agent.runId} 缺少 subtitle.agent.jsonl` }
  }
  const policy: VoiceprintRefilterPolicy = {
    srtPath: job.out,
    templates: decision.templates,
    mode: decision.mode,
    voiceprintDir: dir
  }
  try {
    if (deps.refilterJsonl) return await deps.refilterJsonl(jsonl, policy)
    return refilterFromJsonl(jsonl, policy)
  } catch (error) {
    return { ok: false, code: 'engine-error', error: `声纹 JSONL 重算异常：${(error as Error).message}` }
  }
}

async function applyVoiceprintFilter(
  files: string[],
  jobs: TranscribeJob[],
  deps: SubtitleAdapterDeps,
  agentByJob?: Map<string, AsrAgentJobInfo>
): Promise<void> {
  const scope: LogScope = 'transcribe'
  const env = process.env
  if ((env.VT_VOICEPRINT_FILTER || '').trim().toLowerCase() === 'off') {
    deps.onLog?.(scope, '[声纹] 执行链已关闭（VT_VOICEPRINT_FILTER=off）', 'dim')
    return
  }

  let dir: string
  try {
    dir = deps.voiceprintDir || voiceprintDir()
  } catch (error) {
    deps.onLog?.(scope, `[声纹] 跳过：声纹目录不可用（${(error as Error).message}）`, 'dim')
    return
  }

  const decision = resolveFilterDecision(dir, env)
  if (!decision.run) {
    deps.onLog?.(scope, `[声纹] 跳过：${decision.reason}`, 'dim')
    return
  }

  const byName = new Map<string, string>()
  for (const file of files) byName.set(path.basename(file), file)

  for (const job of jobs) {
    if (job.error || !job.out) continue
    const src = byName.get(job.name)
    if (!src) {
      deps.onLog?.(scope, `[声纹] 跳过 ${job.name}：找不到对应的转录源文件`, 'warn')
      continue
    }

    const agent = agentByJob?.get(job.name)
    const useAgentJsonl = Boolean(agent && agent.jsonl && fs.existsSync(agent.jsonl))
    deps.onLog?.(
      scope,
      `[声纹] 开始筛选 ${job.name}（模板 ${decision.templates.length} 个 / ${decision.mode}` +
        `${useAgentJsonl ? ' / 新链路 JSONL 重算' : ''}）`,
      'dim'
    )
    let result: VoiceprintFilterResult | VoiceprintRefilterResult
    if (agent && useAgentJsonl) {
      result = await refilterAgentVoiceprint(agent, job, dir, decision, deps)
    } else {
      const request: VoiceprintFilterRequest = {
        src,
        srtPath: job.out,
        templates: decision.templates,
        mode: decision.mode
      }
      result = deps.voiceprintFilter
        ? await deps.voiceprintFilter(request)
        : await runVoiceprintFilter(request)
    }

    if (!result.ok) {
      deps.onLog?.(scope, `[声纹] 筛选失败（${result.code}）：${result.error}；原字幕保留未改动。`, 'warn')
      if (result.detail) deps.onLog?.(scope, result.detail, 'dim')
      continue
    }

    const stats = result.stats
    if (stats.aborted) {
      deps.onLog?.(
        scope,
        `[声纹] 疑似误杀：保留率 ${(stats.keepRatio * 100).toFixed(1)}% 低于熔断线 ` +
          `${(stats.minKeepRatio * 100).toFixed(1)}%，成品未改动` +
          (stats.keptPath ? `；候选另存 ${path.basename(stats.keptPath)}` : ''),
        'warn'
      )
      continue
    }
    deps.onLog?.(
      scope,
      `[声纹] 完成：保留 ${stats.keep} / 存疑 ${stats.review} / 丢弃 ${stats.drop}` +
        `（共 ${stats.total}），产物 ${stats.out ? path.basename(stats.out) : '无'}` +
        (stats.reviewPath ? `；待复核 ${path.basename(stats.reviewPath)}` : ''),
      'ok'
    )
  }
}

/**
 * 主进程内部 strategy 组装（前端 UI 不变，不改请求 DTO）：
 * - 语言：UI 语言下拉选中的 ISO 码带进 `strategy.language`（新链路按它强制语种）；
 * - 声纹：声纹筛选开关开启且名单非空时带 `strategy.voiceprint`（新链路声纹流与转写并行吃同一份 PCM）。
 * 两者都没有返回 null：请求里不带 strategy，由 Python 侧 `VT_ASR_AGENT_ENGINE` > `asr_agent.json` > 代码默认决定引擎。
 */
function resolveInternalAgentStrategy(
  language: string | null,
  deps: SubtitleAdapterDeps
): Record<string, unknown> | null {
  if (deps.agentStrategy !== undefined) {
    return deps.agentStrategy ? buildTranscribeStrategy({ language, ...deps.agentStrategy }) : null
  }
  let voiceprint: AgentStrategyInput['voiceprint'] = null
  try {
    if ((process.env.VT_VOICEPRINT_FILTER || '').trim().toLowerCase() !== 'off') {
      const dir = deps.voiceprintDir || voiceprintDir()
      const decision = resolveFilterDecision(dir, process.env)
      if (decision.run) voiceprint = { templates: decision.templates, mode: decision.mode }
    }
  } catch {
    voiceprint = null
  }
  return buildTranscribeStrategy({ language, voiceprint })
}

export async function transcribeSubtitles(
  options: TranscribeRunOptions,
  deps: SubtitleAdapterDeps = {}
): Promise<TranscribeRunResult> {
  const scope: LogScope = 'transcribe'
  const files = Array.from(new Set((options.files || []).map((file) => (file || '').trim()).filter(Boolean)))

  const ignored = IGNORED_ASR_OVERRIDES.filter((key) => {
    const value = options.options?.[key as keyof typeof options.options]
    return value !== undefined && value !== null && value !== ''
  })
  if (ignored.length) {
    deps.onLog?.(
      scope,
      `[override-ignored] 旧 ASR 只允许 language 覆盖；忽略：${ignored.join(', ')}`,
      'warn'
    )
  }

  if (!files.length) {
    return { ok: true, jobs: [], activeCues: null, activeName: '', failed: 0, total: 0 }
  }

  const missing = files.find((file) => !fs.existsSync(file))
  if (missing) {
    return {
      ok: false,
      jobs: files.map((file) => ({ name: path.basename(file), error: '文件不存在' })),
      activeCues: null,
      activeName: '',
      failed: files.length,
      total: files.length
    }
  }

  const languageLabel = (options.options?.language || '').trim()
  const language = LANG_CODE[languageLabel] ?? (languageLabel || null)
  const format = options.format === 'vtt' ? 'vtt' : 'srt'

  const params: Record<string, unknown> = {
    files: files.map((file) => ({ src: file, out: null })),
    language: language || null,
    format,
    outputPolicy: 'unique',
    timeoutMs: SUBTITLE_OP_TIMEOUT_MS.transcribe
  }
  const strategy = resolveInternalAgentStrategy(language, deps)
  if (strategy) params.strategy = strategy

  deps.onLog?.(scope, `[转写] ${files.length} 个文件 / 语言: ${language || '自动检测'}`, 'dim')

  // 转录前把当前「云端 / 本地」重新钉到引擎配置：用户可能没再点保存，
  // 或引擎配置被旧版 GUI 改过；这里兜底保证「界面显示什么就跑什么」。
  const asrSync = await syncAsrToEngine(readSettingsStore().asr, { env: process.env })
  if (asrSync.ok && asrSync.changed) {
    deps.onLog?.(scope, `[ASR 同步] ${asrSync.detail || '已同步到转录引擎'}`, 'dim')
  } else if (!asrSync.ok) {
    deps.onLog?.(scope, `[ASR 同步] 跳过：${asrSync.error || '未知原因'}`, 'warn')
  }

  const expectedOutput =
    files.length === 1
      ? uniquePath(
          path.join(
            path.dirname(files[0]),
            path.basename(files[0], path.extname(files[0]) || '') + `.${format}`
          )
        )
      : null
  const { envelope } = await invokeSubtitleService('transcribe', params, deps, {
    expectedOutput
  })

  if (!envelope.result) {
    const result: TranscribeRunResult = {
      ok: false,
      jobs: files.map((file) => ({ name: path.basename(file), error: '转写失败' })),
      activeCues: null,
      activeName: '',
      failed: files.length,
      total: files.length
    }
    reportFailure(result, envelope, scope, deps)
    return result
  }

  const data = envelope.result
  const jobs: TranscribeJob[] = []
  const agentByJob = new Map<string, AsrAgentJobInfo>()
  for (const item of asArray(data.jobs)) {
    const job = asRecord(item)
    if (!job) continue
    const name = asString(job.name)
    const agent = parseAgentJobInfo(job.agent)
    if (agent) {
      agentByJob.set(name, agent)
      deps.onLog?.(
        scope,
        `[新链路] ${name} → runId ${agent.runId}` +
          (agent.degraded.length ? `，降级 ${agent.degraded.join(', ')}` : ''),
        agent.degraded.length ? 'warn' : 'dim'
      )
    }
    jobs.push({
      name,
      out: asNullableString(job.output) || undefined,
      count: job.count === null || job.count === undefined ? undefined : asInteger(job.count),
      language: asNullableString(job.language) || undefined,
      duration: job.durationSec === null || job.durationSec === undefined
        ? undefined
        : Math.round(asNumber(job.durationSec)),
      error: asNullableString(job.error) || undefined
    })
  }

  const active = asRecord(data.active)
  const activeName = active ? asString(active.name) : ''
  let activeCues: CueDto[] | null = null
  if (active) {
    const output = asNullableString(active.output) || ''
    if (output) {
      try {
        activeCues = parseCues(fs.readFileSync(output)).map((cue) => ({
          no: cue.no,
          start: cue.start,
          end: cue.end,
          text: cue.text.trim()
        }))
      } catch {
        deps.onLog?.(scope, `[转写] 无法读取活动字幕：${output}`, 'warn')
      }
    }
  }

  const result: TranscribeRunResult = {
    ok: envelope.status === 'ok' && asInteger(data.failed) === 0,
    jobs,
    activeCues,
    activeName,
    failed: asInteger(data.failed),
    total: asInteger(data.total) || files.length
  }

  if (result.ok) {
    deps.onLog?.(scope, `[完成] 成功 ${result.total - result.failed}/${result.total} 个文件`, 'ok')
  } else {
    deps.onLog?.(
      scope,
      `[完成·部分] 成功 ${Math.max(0, result.total - result.failed)}/${result.total} 个文件；失败 ${result.failed} 个`,
      'warn'
    )
  }

  // 声纹筛选执行链（Round13）：开关关闭 / 名单为空时零进程、零改动。
  // 新链路 job 带 `agent.jsonl` 时走 JSONL 0 重转写重算；旧链 job 仍走 filter_srt。
  await applyVoiceprintFilter(files, jobs, deps, agentByJob)

  return result
}

/* ------------------------------------------------------------------ *
 * compose（新增）
 * ------------------------------------------------------------------ */

const COMPOSE_CONTAINERS = new Set(['mp4', 'mkv'])

/**
 * 内嵌字幕入口。
 *
 * 编辑页的硬字幕烧录会在合成前用「当前字幕 + 当前样式」实时渲染一份临时 `.ass`，
 * 并带 `removeSubAfter: true` 交给这里；无论合成成功、失败还是参数校验没过，
 * 都在 finally 里把这份临时文件删掉，避免 `.vt_edit_burn_*.ass` 留在用户字幕目录里。
 * 只删绝对路径且扩展名为 `.ass` 的 `sub`，不碰用户的 srt/ass 文件。
 */
export async function composeSubtitles(
  options: ComposeRunOptions,
  deps: SubtitleAdapterDeps = {}
): Promise<ComposeRunResult> {
  try {
    return await composeSubtitlesInner(options, deps)
  } finally {
    if (options.removeSubAfter === true) {
      const sub = (options.sub || '').trim()
      if (sub && path.isAbsolute(sub) && path.extname(sub).toLowerCase() === '.ass') {
        try {
          fs.rmSync(sub, { force: true })
        } catch (error) {
          deps.onLog?.('compose', `[清理] 临时字幕删除失败：${(error as Error).message}`, 'warn')
        }
      }
    }
  }
}

async function composeSubtitlesInner(
  options: ComposeRunOptions,
  deps: SubtitleAdapterDeps = {}
): Promise<ComposeRunResult> {
  const scope: LogScope = 'compose'
  const video = (options.video || '').trim()
  const sub = (options.sub || '').trim()
  if (!video || !sub) return { ok: false, error: '请选择视频与字幕文件。' }
  if (!path.isAbsolute(video) || !path.isAbsolute(sub)) {
    return { ok: false, error: '视频与字幕必须使用绝对路径。' }
  }
  if (!fs.existsSync(video)) return { ok: false, error: `视频不存在：${video}` }
  if (!fs.existsSync(sub)) return { ok: false, error: `字幕不存在：${sub}` }

  const audio = (options.audio || '').trim()
  if (audio) {
    if (!path.isAbsolute(audio)) return { ok: false, error: '音轨必须使用绝对路径。' }
    if (!fs.existsSync(audio)) return { ok: false, error: `音轨不存在：${audio}` }
  }

  const container = options.container || 'mp4'
  if (!COMPOSE_CONTAINERS.has(container)) {
    return { ok: false, error: `不支持的容器：${container}` }
  }

  // 契约里没有独立的容器 / 编码字段：mkv 走服务既有的 mode=mkv（软字幕 mux 到 MKV），
  // 其余编码覆盖只能记录 override-ignored，不许静默假装生效。
  const requestedMode = options.mode || 'soft'
  if (requestedMode !== 'soft' && requestedMode !== 'burn' && requestedMode !== 'mkv') {
    return { ok: false, error: `不支持的内嵌模式：${requestedMode}` }
  }
  const mode =
    requestedMode === 'mkv' || (container === 'mkv' && requestedMode === 'soft')
      ? 'mkv'
      : requestedMode
  const targetContainer = mode === 'mkv' ? 'mkv' : container

  // 编码覆盖：硬烧（burn，含带音轨的硬烧）真的会重编码，所以这些字段必须生效；
  // soft / mkv 只搬轨道，编码参数无从谈起，仍然只记 override-ignored，不许假装生效。
  const burnOverride: BurnProfileInput = {}
  if (options.encoder) burnOverride.encoder = options.encoder
  if (options.crf !== undefined) burnOverride.crf = options.crf
  if (options.preset) burnOverride.preset = options.preset
  if (options.bitrate !== undefined) burnOverride.bitrate = options.bitrate
  if (options.tenBit !== undefined) burnOverride.tenBit = options.tenBit

  const ignored: string[] = []
  const willReencode = mode === 'burn' || Boolean(audio)
  if (options.videoCodec) {
    if (!willReencode) {
      ignored.push(`videoCodec=${options.videoCodec}（${mode} 只搬轨道）`)
    } else if (options.videoCodec === 'h265') {
      if (!burnOverride.encoder) burnOverride.encoder = 'libx265'
    } else if (options.videoCodec === 'h264') {
      if (!burnOverride.encoder) burnOverride.encoder = 'libx264'
    } else {
      ignored.push('videoCodec=copy（硬烧必须重编码）')
    }
  }
  if (options.audioCodec && options.audioCodec !== 'aac') {
    ignored.push(`audioCodec=${options.audioCodec}`)
  }
  if (!willReencode) {
    for (const key of ['encoder', 'crf', 'preset', 'bitrate', 'tenBit'] as const) {
      if (burnOverride[key] !== undefined) ignored.push(`${key}（仅硬烧生效）`)
    }
    if (ignored.length) {
      deps.onLog?.(
        scope,
        `[override-ignored] ${mode} 不重编码；忽略：${ignored.join(', ')}`,
        'warn'
      )
    }
  } else if (ignored.length) {
    deps.onLog?.(scope, `[override-ignored] 忽略：${ignored.join(', ')}`, 'warn')
  }

  let out: string | null = null
  if (options.out && options.out.trim()) {
    out = options.out.trim()
    if (!path.isAbsolute(out)) return { ok: false, error: '输出路径必须是绝对路径。' }
    const ext = path.extname(out).toLowerCase()
    if (ext !== '.mp4' && ext !== '.mkv') {
      return { ok: false, error: '输出扩展名必须是 .mp4 或 .mkv。' }
    }
    if ((ext === '.mkv') !== (targetContainer === 'mkv')) {
      return { ok: false, error: `输出扩展名与容器不一致：${targetContainer} / ${out}` }
    }
  }

  deps.onLog?.(scope, `[内嵌] ${mode} / ${targetContainer} / 视频: ${path.basename(video)}`, 'dim')
  if (out) deps.onLog?.(scope, `[内嵌] 输出: ${out}`, 'dim')
  if (willReencode) {
    // 配方打出来，成片体积异常时第一时间能对上「是什么参数出来的」。
    try {
      deps.onLog?.(scope, `[内嵌] 编码：${describeBurnProfile(normalizeBurnProfile(burnOverride))}`, 'dim')
    } catch (error) {
      return { ok: false, error: `编码参数非法：${(error as Error).message}` }
    }
  }

  // 合成已原生化（W2-3）：不再 spawn Python，行为照 _op_compose / compose.py。
  const native = await (deps.composeNative ?? runComposeNative)(
    {
      video,
      sub,
      audio: audio || null,
      mode,
      out,
      outputPolicy: 'unique',
      burn: burnOverride
    },
    {
      onProgress: (pct) => deps.onProgress?.(scope, '合成', pct)
    }
  )

  if (!native.ok) {
    const result: ComposeRunResult = { ok: false, code: native.code, error: native.error }
    deps.onLog?.(scope, `[失败] ${native.error}`, 'err')
    if (native.partialOutput) {
      result.partialOutput = true
      if (out) result.out = out
      deps.onLog?.(
        scope,
        `[半成品] 失败时可能已留下输出文件（${native.code}）；不会视为成功，请检查后重试。`,
        'warn'
      )
    }
    return result
  }

  const result: ComposeRunResult = {
    ok: true,
    out: native.output,
    mode: native.mode,
    container: native.container
  }
  deps.onLog?.(scope, `[完成] 已生成：${result.out}`, 'ok')
  return result
}
