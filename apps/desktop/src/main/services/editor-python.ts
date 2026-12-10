// @version 4.22.5

/**
 * Python editor-service 主进程适配层（editor.load / editor.save / editor.transform / editor.waveform）。
 *
 * 分工与 media-python.ts / subtitle-python.ts 一致：
 * - `python-cli.ts` 负责进程、stdin/stdout、stderr 流、超时与进程树终止；
 * - 本文件负责请求信封、NDJSON 日志/进度、响应校验与 wire → DTO 映射；
 * - IPC handler（ipc/features/edit.ts）只做参数传递与 runtime 事件转发；
 * - 引擎单源是 subtitle_editor_core（服务壳只包 JSON），TS 不重实现任何原语（ADR-0003 D1/D4）。
 *
 * ADR 冻结约束（docs/round6/editor-adr.md §4–§7）：
 * 1. 四类 op 超时：load / save / transform 30s、waveform 0（600s 看门狗在 Python 侧）；
 *    idle 看门狗 180s，心跳 15s；
 * 2. stdout 单响应上限 32 MiB，超限一律 response-too-large，绝不解析截断 JSON；
 * 3. 编辑 op 无 partial（响应 status 仅 ok / failed / timeout；变换要么全成要么报错回滚）；
 * 4. 业务空转不是错误：transform 空选中 / 无重叠 → 成功 changed:false + 提示文案入 label；
 *    波形无音轨 → 成功 hasAudio:false + peaks:[] + sampleCount:0（no-audio 不是错误码）；
 * 5. 错误码：load-failed / save-failed / invalid-cues / boundary-too-short / waveform-failed
 *    + 复用 invalid-request / not-found / unreadable / timeout / internal / response-too-large；
 * 6. 日志 / 进度事件固定 scope='edit'（D11），复用 subtitle:log / subtitle:progress，不新增通道；
 * 7. 入口候选只认 `_editor_cli|_editor_service.py`，默认 `src/features/_editor_cli.py`，
 *    VT_EDITOR_SERVICE_ENTRY 可覆盖；deps（runner / 回调）可注入，单测用 fake runner。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import type {
  AssStyle,
  EditorCue,
  EditorLoadResult,
  EditorMeta,
  EditorSaveFileEntry,
  EditorSaveOptions,
  EditorSaveResult,
  EditorServiceError,
  EditorStats,
  EditorTransformExtra,
  EditorTransformOptions,
  EditorTransformResult,
  EditorWaveformOptions,
  EditorWaveformResult,
  LogLevel,
  LogScope
} from '../../shared/types'
import {
  PYTHON_ROOT_ENV,
  PythonCliError,
  createPythonCliRunner,
  defaultPythonExecutable,
  getPythonCliOverrides,
  type PythonCliOutcome
} from './python-cli'

/** 编辑服务入口（默认 <Python root>/src/features/_editor_cli.py）。 */
export const EDITOR_SERVICE_ENTRY_ENV = 'VT_EDITOR_SERVICE_ENTRY'
const EDITOR_CLI_ENTRY_REL = ['src', 'features', '_editor_cli.py'] as const

/** 独立 32 MiB stdout 上限。 */
export const EDITOR_MAX_STDOUT_BYTES = 32 * 1024 * 1024

/** ADR 冻结的 180s 无事件判定（看门狗）。 */
export const EDITOR_IDLE_TIMEOUT_MS = 180_000

export type EditorOp = 'editor.load' | 'editor.save' | 'editor.transform' | 'editor.waveform'

/** 各 op 的硬超时（0 = 不设硬截止；waveform 由 Python 侧 600s 看门狗兜底，ADR D9/D12）。 */
export const EDITOR_OP_TIMEOUT_MS = {
  load: 30_000,
  save: 30_000,
  transform: 30_000,
  waveform: 0
} as const

/** op → 超时表键。 */
function editorOpTimeout(op: EditorOp): number {
  switch (op) {
    case 'editor.load':
      return EDITOR_OP_TIMEOUT_MS.load
    case 'editor.save':
      return EDITOR_OP_TIMEOUT_MS.save
    case 'editor.transform':
      return EDITOR_OP_TIMEOUT_MS.transform
    case 'editor.waveform':
      return EDITOR_OP_TIMEOUT_MS.waveform
  }
}

export type EditorErrorCode =
  | 'load-failed'
  | 'save-failed'
  | 'invalid-cues'
  | 'boundary-too-short'
  | 'waveform-failed'
  | 'invalid-request'
  | 'not-found'
  | 'unreadable'
  | 'timeout'
  | 'internal'
  | 'response-too-large'

export interface EditorErrorPayload {
  code: EditorErrorCode
  message: string
  detail?: string | null
  retryable: boolean
}

export interface EditorEnvelope {
  version: '1.0.0'
  requestId: string
  op: EditorOp
  ok: boolean
  status: 'ok' | 'failed' | 'timeout'
  error: EditorErrorPayload | null
  result: Record<string, unknown> | null
}

export interface EditorServiceRequest {
  version: '1.0.0'
  requestId: string
  op: EditorOp
  params: Record<string, unknown>
}

/** 执行器入参：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export interface EditorServiceCall {
  request: EditorServiceRequest
  timeoutMs: number
  idleTimeoutMs: number
  maxStdoutBytes: number
  onStderrLine?: (line: string) => void
  signal?: AbortSignal
}

export type EditorServiceRunner = (call: EditorServiceCall) => Promise<PythonCliOutcome>

/** 解析后的编辑服务定位信息。 */
export interface EditorServiceConfig {
  root: string
  executable: string
  entry: string
  env?: NodeJS.ProcessEnv
}

/** 日志/进度回调：handler 转成 runtime 事件，测试直接收集。 */
export interface EditorAdapterDeps {
  runner?: EditorServiceRunner
  config?: EditorServiceConfig
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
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

interface EditorEntryCandidate {
  label: string
  path: string
}

/**
 * 编辑服务入口候选（按优先级）：
 * 1. `configurePythonCli({ entry })` 的显式编辑入口（只接受 `_editor_cli|_editor_service.py` 文件名）；
 * 2. `VT_EDITOR_SERVICE_ENTRY`；
 * 3. Python 工程默认壳 `src/features/_editor_cli.py`（可能由并行任务稍后落地）。
 */
function editorEntryCandidates(
  root: string,
  env: NodeJS.ProcessEnv,
  overrides: { entry?: string }
): EditorEntryCandidate[] {
  const candidates: EditorEntryCandidate[] = []
  const override = (overrides.entry || '').trim()
  if (override && /(?:^|[\\/])(?:_editor_cli|_editor_service)\.py$/.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }

  const envEntry = (env[EDITOR_SERVICE_ENTRY_ENV] || '').trim()
  if (envEntry) {
    candidates.push({ label: EDITOR_SERVICE_ENTRY_ENV, path: path.resolve(envEntry) })
  }

  candidates.push({
    label: '默认入口',
    path: path.join(root, ...EDITOR_CLI_ENTRY_REL)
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
 * 解析编辑服务入口。root / executable 与 python-cli 共用同一套显式配置与环境变量。
 */
export function resolveEditorServiceConfig(
  env: NodeJS.ProcessEnv = process.env
): EditorServiceConfig {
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
  const candidates = editorEntryCandidates(root, env, overrides)
  const entry = candidates.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = candidates
      .map((candidate) => `- ${candidate.label}: ${candidate.path}`)
      .join('\n')
    throw new PythonCliError(
      'missing-entry',
      `编辑服务入口不存在。已检查以下候选：\n${checked}\n请检查 ${PYTHON_ROOT_ENV} 或 ${EDITOR_SERVICE_ENTRY_ENV}。`
    )
  }

  return { root, executable, entry, env: overrides.env }
}

/** 生产执行器：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export function createEditorServiceRunner(config: EditorServiceConfig): EditorServiceRunner {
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

function asNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : 0
}

function asNullableNumber(value: unknown): number | null {
  // wire 侧的 null 必须保持 null（Number(null) 是 0，不能这样收敛）。
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 信封 / result 字段的严格整数判定（int 毫秒契约，不接受浮点 / 负数 / 字符串）。 */
function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** 响应信封的本地校验：requestId / version / op 回显，ok 与 status / error / result 一致性。 */
function parseEnvelope(
  stdout: string,
  requestId: string,
  op: EditorOp
): EditorEnvelope | null {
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
  // 编辑 op 无 partial / canceled（ADR §4）：出现即视为契约违约。
  const status = asString(record.status) as EditorEnvelope['status']
  if (!['ok', 'failed', 'timeout'].includes(status)) return null

  const result = record.result === null ? null : asRecord(record.result)
  let error: EditorErrorPayload | null = null
  if (record.error !== null && record.error !== undefined) {
    const errorRecord = asRecord(record.error)
    if (!errorRecord || typeof errorRecord.code !== 'string' || typeof errorRecord.message !== 'string') {
      return null
    }
    error = {
      code: errorRecord.code as EditorErrorCode,
      message: errorRecord.message,
      detail: typeof errorRecord.detail === 'string' ? errorRecord.detail : null,
      retryable: errorRecord.retryable === true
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
  onLog?: EditorAdapterDeps['onLog']
  onProgress?: EditorAdapterDeps['onProgress']
}

const LOG_LEVELS = new Set(['dim', 'info', 'ok', 'warn', 'err'])

/** 编辑服务四个 op 的事件全部固定 scope='edit'（ADR D11，播放器日志同样落 edit scope）。 */
const EDITOR_SCOPE: LogScope = 'edit'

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
        state.onLog?.(EDITOR_SCOPE, message, level as LogLevel)
        return
      }
    }

    if (validProtocol && type === 'progress') {
      const label = asString(event.label)
      const pct = Math.max(0, Math.min(100, Math.round(asNumber(event.pct))))
      if (label) {
        state.lastSeq = seq
        state.onProgress?.(EDITOR_SCOPE, label, pct)
        return
      }
    }
  }

  // 非 JSON / 协议不符：只能作为日志，不会污染响应。
  state.onLog?.(EDITOR_SCOPE, raw, 'dim')
}

interface InvokeOutcome {
  envelope: EditorEnvelope
  outcome: PythonCliOutcome | null
}

/** 统一调用：合成 canceled / timeout（含 idle 加固文案）/ response-too-large / internal 错误信封。 */
async function invokeEditorService(
  op: EditorOp,
  params: Record<string, unknown>,
  deps: EditorAdapterDeps,
  options: {
    timeoutMs?: number
    requestId?: string
  } = {}
): Promise<InvokeOutcome> {
  const requestId = options.requestId || deps.requestId?.() || randomUUID()
  const timeoutMs = options.timeoutMs !== undefined ? Math.max(0, Math.floor(options.timeoutMs)) : editorOpTimeout(op)
  const request: EditorServiceRequest = { version: '1.0.0', requestId, op, params }

  const state: StderrState = {
    requestId,
    lastSeq: 0,
    onLog: deps.onLog,
    onProgress: deps.onProgress
  }

  let runner: EditorServiceRunner
  try {
    runner =
      deps.runner ??
      createEditorServiceRunner(deps.config ?? resolveEditorServiceConfig())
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
      idleTimeoutMs: EDITOR_IDLE_TIMEOUT_MS,
      maxStdoutBytes: EDITOR_MAX_STDOUT_BYTES,
      onStderrLine: (line) => handleStderrLine(line, state)
    })
  } catch (error) {
    return {
      envelope: failureEnvelope(op, requestId, 'internal', errorMessage(error)),
      outcome: null
    }
  }

  if (outcome.canceled) {
    // 编辑 op 无取消语义（无并发取消通道）；canceled 只能来自注入 runner，按内部错误兜底。
    return {
      envelope: failureEnvelope(op, requestId, 'internal', '调用已取消。'),
      outcome
    }
  }

  if (outcome.timedOut) {
    const idle = outcome.timeoutKind === 'idle'
    const message = idle
      ? `编辑服务超过 ${Math.round(EDITOR_IDLE_TIMEOUT_MS / 1000)}s 无任何输出，已终止进程树。`
      : '编辑服务超时，已终止进程树。'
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
        '编辑服务响应超过 32 MiB，已按契约拒绝解析截断内容。'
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
        `编辑服务未返回响应（退出码 ${outcome.code ?? 'null'}）。`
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
        '编辑服务返回的响应不符合 1.0.0 契约（JSON / requestId / status 校验失败）。'
      ),
      outcome
    }
  }

  return { envelope, outcome }
}

function errorMessage(error: unknown): string {
  if (error instanceof PythonCliError) return error.message
  if (error instanceof Error) return error.message
  return '编辑服务调用失败。'
}

function failureEnvelope(
  op: EditorOp,
  requestId: string,
  code: EditorErrorCode,
  message: string
): EditorEnvelope {
  return {
    version: '1.0.0',
    requestId,
    op,
    ok: false,
    status: code === 'timeout' ? 'timeout' : 'failed',
    error: {
      code,
      message,
      detail: null,
      // timeout 可重试；internal / 超限 / 取消不重试。
      retryable: code === 'timeout'
    },
    result: null
  }
}

/** wire error → DTO EditorServiceError；缺省错误按 internal 兜底，绝不静默丢失败。 */
function editorErrorFromEnvelope(error: EditorErrorPayload | null): EditorServiceError {
  if (!error) {
    return {
      code: 'internal',
      message: '编辑服务返回失败，但未提供错误信息。',
      detail: null,
      retryable: false
    }
  }
  return {
    code: error.code,
    message: error.message,
    detail: typeof error.detail === 'string' ? error.detail : null,
    retryable: error.retryable === true
  }
}

/** 失败统一落日志：detail 走 dim，摘要走 err（scope 固定 edit）。 */
function reportEditorFailure(envelope: EditorEnvelope, deps: EditorAdapterDeps): void {
  const message = envelope.error?.message || '编辑服务返回失败。'
  if (envelope.error?.detail) deps.onLog?.(EDITOR_SCOPE, envelope.error.detail, 'dim')
  deps.onLog?.(EDITOR_SCOPE, `[失败] ${message}`, 'err')
}

/* ------------------------------------------------------------------ *
 * wire → DTO 严格解析（result 字段缺失 / 类型不符 → null → internal，
 * 绝不静默补默认值：编辑 op 无 partial，坏 result 必须显式失败）
 * ------------------------------------------------------------------ */

function parseEditorCue(value: unknown): EditorCue | null {
  const rec = asRecord(value)
  if (!rec) return null
  if (!isNonNegativeInt(rec.startMs) || !isNonNegativeInt(rec.endMs)) return null
  if (typeof rec.text !== 'string') return null
  // speaker 引擎口径：空串 = 无归属；wire 缺省归一为 ''。
  const speaker = typeof rec.speaker === 'string' ? rec.speaker : ''
  return { startMs: rec.startMs, endMs: rec.endMs, text: rec.text, speaker }
}

function parseEditorCues(value: unknown): EditorCue[] | null {
  if (!Array.isArray(value)) return null
  const cues: EditorCue[] = []
  for (const item of value) {
    const cue = parseEditorCue(item)
    if (!cue) return null
    cues.push(cue)
  }
  return cues
}

function parseEditorStats(value: unknown): EditorStats | null {
  const rec = asRecord(value)
  if (!rec) return null
  if (
    !isNonNegativeInt(rec.nCues) ||
    !isNonNegativeInt(rec.totalChars) ||
    !isNonNegativeInt(rec.overlaps) ||
    !isNonNegativeInt(rec.tooShort)
  ) {
    return null
  }
  return {
    nCues: rec.nCues,
    totalChars: rec.totalChars,
    overlaps: rec.overlaps,
    tooShort: rec.tooShort
  }
}

/** 样式 21 键逐字校验（颜色字符串 / 数值 / 布尔 / 枚举 / pos 可空），坏键集 → null。 */
function parseAssStyle(value: unknown): AssStyle | null {
  const rec = asRecord(value)
  if (!rec) return null
  const strings: Array<keyof AssStyle> = ['font', 'color', 'outline_color', 'back_color']
  for (const key of strings) {
    if (typeof rec[key] !== 'string' || (rec[key] as string).length === 0) return null
  }
  const numbers: Array<keyof AssStyle> = [
    'size', 'outline', 'shadow', 'margin_v', 'margin_l', 'margin_r',
    'scale_x', 'scale_y', 'spacing'
  ]
  for (const key of numbers) {
    if (typeof rec[key] !== 'number' || !Number.isFinite(rec[key] as number)) return null
  }
  const booleans: Array<keyof AssStyle> = ['bold', 'italic', 'underline', 'strikeout']
  for (const key of booleans) {
    if (typeof rec[key] !== 'boolean') return null
  }
  const alignment = rec.alignment
  if (typeof alignment !== 'number' || !Number.isInteger(alignment) || alignment < 1 || alignment > 9) {
    return null
  }
  const borderStyle = rec.border_style
  if (borderStyle !== 1 && borderStyle !== 3) return null
  const pos = (key: 'pos_x' | 'pos_y'): number | null => {
    const raw = rec[key]
    if (raw === null || raw === undefined) return null
    return asNullableNumber(raw)
  }
  return {
    font: rec.font as string,
    size: rec.size as number,
    color: rec.color as string,
    outline_color: rec.outline_color as string,
    outline: rec.outline as number,
    shadow: rec.shadow as number,
    bold: rec.bold as boolean,
    italic: rec.italic as boolean,
    underline: rec.underline as boolean,
    strikeout: rec.strikeout as boolean,
    alignment,
    margin_v: rec.margin_v as number,
    margin_l: rec.margin_l as number,
    margin_r: rec.margin_r as number,
    scale_x: rec.scale_x as number,
    scale_y: rec.scale_y as number,
    spacing: rec.spacing as number,
    border_style: borderStyle,
    back_color: rec.back_color as string,
    pos_x: pos('pos_x'),
    pos_y: pos('pos_y')
  }
}

function parseEditorMeta(value: unknown): EditorMeta | null {
  const rec = asRecord(value)
  if (!rec) return null
  if (typeof rec.encoding !== 'string' || rec.encoding.length === 0) return null
  if (rec.newline !== '\r\n' && rec.newline !== '\n') return null
  if (typeof rec.hasBom !== 'boolean') return null
  if (typeof rec.path !== 'string' || rec.path.length === 0) return null
  if (!isNonNegativeInt(rec.skippedLines)) return null
  return {
    encoding: rec.encoding,
    newline: rec.newline,
    hasBom: rec.hasBom,
    path: rec.path,
    skippedLines: rec.skippedLines
  }
}

/** transform extra：按出现字段解析，全缺省返回 undefined（不能编造字段）。 */
function parseTransformExtra(value: unknown): EditorTransformExtra | undefined {
  if (value === null || value === undefined) return undefined
  const rec = asRecord(value)
  if (!rec) return undefined
  const extra: EditorTransformExtra = {}
  if (rec.index !== undefined && rec.index !== null) {
    if (!isNonNegativeInt(rec.index)) return undefined
    extra.index = rec.index
  }
  if (rec.fixed !== undefined && rec.fixed !== null) {
    if (!isNonNegativeInt(rec.fixed)) return undefined
    extra.fixed = rec.fixed
  }
  if (rec.stats !== undefined && rec.stats !== null) {
    const stats = parseEditorStats(rec.stats)
    if (!stats) return undefined
    extra.stats = stats
  }
  if (rec.ass !== undefined && rec.ass !== null) {
    if (typeof rec.ass !== 'string' || rec.ass.length === 0) return undefined
    extra.ass = rec.ass
  }
  return Object.keys(extra).length > 0 ? extra : undefined
}

/* ------------------------------------------------------------------ *
 * editor.load
 * ------------------------------------------------------------------ */

export async function editorLoad(
  file: string,
  deps: EditorAdapterDeps = {}
): Promise<EditorLoadResult> {
  const trimmed = (file || '').trim()
  if (!trimmed) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '请先选择要编辑的字幕文件。', detail: null, retryable: false }
    }
  }

  deps.onLog?.(EDITOR_SCOPE, `[编辑] 打开字幕：${path.basename(trimmed)}`, 'dim')

  const { envelope } = await invokeEditorService('editor.load', { file: trimmed }, deps)

  if (!envelope.ok || !envelope.result) {
    reportEditorFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      error: editorErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  const cues = parseEditorCues(data.cues)
  if (!cues) return failureNoDto(envelope, deps, '编辑服务返回的 cues 不符合契约（int 毫秒 / speaker 字符串）。')
  const meta = parseEditorMeta(data.meta)
  if (!meta) return failureNoDto(envelope, deps, '编辑服务返回的 meta 不符合契约（encoding / newline / hasBom / path / skippedLines）。')
  const style = parseAssStyle(data.style)
  if (!style) return failureNoDto(envelope, deps, '编辑服务返回的 style 不符合契约（21 键 AssStyle）。')
  const stats = parseEditorStats(data.stats)
  if (!stats) return failureNoDto(envelope, deps, '编辑服务返回的 stats 不符合契约。')

  const skipped = meta.skippedLines > 0 ? `（跳过 ${meta.skippedLines} 行）` : ''
  deps.onLog?.(EDITOR_SCOPE, `[完成] 载入 ${stats.nCues} 条${skipped}`, 'ok')
  return { ok: true, status: 'ok', cues, meta, style, stats, error: null }
}

/** 坏 result 的统一出口：不返回 DTO，只报 internal 失败。 */
function failureNoDto(
  envelope: EditorEnvelope,
  deps: EditorAdapterDeps,
  message: string
): { ok: false; status: 'failed' | 'timeout'; error: EditorServiceError } {
  reportEditorFailure(
    { ...envelope, error: { code: 'internal', message, detail: null, retryable: false } },
    deps
  )
  return {
    ok: false,
    status: envelope.status === 'timeout' ? 'timeout' : 'failed',
    error: { code: 'internal', message, detail: null, retryable: false }
  }
}

/* ------------------------------------------------------------------ *
 * editor.save
 * ------------------------------------------------------------------ */

export async function editorSave(
  options: EditorSaveOptions,
  deps: EditorAdapterDeps = {}
): Promise<EditorSaveResult> {
  const file = (options.file || '').trim()
  if (!file) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '请先选择保存目标文件。', detail: null, retryable: false }
    }
  }
  const cues = Array.isArray(options.cues) ? options.cues : null
  if (!cues) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '保存请求缺少 cue 数据。', detail: null, retryable: false }
    }
  }
  const meta = asRecord(options.meta)
  const newline = meta && (meta.newline === '\r\n' || meta.newline === '\n') ? meta.newline : null
  if (!newline || typeof meta?.hasBom !== 'boolean') {
    return {
      ok: false,
      status: 'failed',
      error: {
        code: 'invalid-request',
        message: '保存请求缺少字节形态 meta（newline / hasBom）。',
        detail: null,
        retryable: false
      }
    }
  }

  const mode = options.mode
  if (mode !== 'save' && mode !== 'export-srt' && mode !== 'export-ass') {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '保存模式必须是 save / export-srt / export-ass。', detail: null, retryable: false }
    }
  }

  const params: Record<string, unknown> = {
    file,
    cues,
    meta: { newline, hasBom: meta.hasBom },
    mode,
    speakerMode: options.speakerMode === 'split' ? 'split' : 'merged',
    persistStyle: options.persistStyle === true
  }
  if (options.style) params.style = options.style

  deps.onLog?.(EDITOR_SCOPE, `[保存] ${mode} → ${path.basename(file)}`, 'dim')

  const { envelope } = await invokeEditorService('editor.save', params, deps)

  if (!envelope.ok || !envelope.result) {
    reportEditorFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      error: editorErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  const files: EditorSaveFileEntry[] = []
  for (const item of asArray(data.files)) {
    const rec = asRecord(item)
    if (!rec || typeof rec.path !== 'string' || rec.path.length === 0) {
      return failureNoDto(envelope, deps, '编辑服务返回的 files 不符合契约（path / bytes / nCues）。')
    }
    if (!isNonNegativeInt(rec.bytes) || !isNonNegativeInt(rec.nCues)) {
      return failureNoDto(envelope, deps, '编辑服务返回的 files 不符合契约（path / bytes / nCues）。')
    }
    files.push({ path: rec.path, bytes: rec.bytes, nCues: rec.nCues })
  }
  if (files.length === 0) {
    return failureNoDto(envelope, deps, '编辑服务返回的 files 为空（至少应写出一个文件）。')
  }
  if (typeof data.bakCreated !== 'boolean') {
    return failureNoDto(envelope, deps, '编辑服务返回的 bakCreated 不符合契约（boolean）。')
  }

  deps.onLog?.(
    EDITOR_SCOPE,
    `[完成] 写出 ${files.length} 个文件${data.bakCreated === true ? '（已留 .bak）' : ''}`,
    'ok'
  )
  return { ok: true, status: 'ok', files, bakCreated: data.bakCreated, error: null }
}

/* ------------------------------------------------------------------ *
 * editor.transform
 * ------------------------------------------------------------------ */

export async function editorTransform(
  options: EditorTransformOptions,
  deps: EditorAdapterDeps = {}
): Promise<EditorTransformResult> {
  if (!Array.isArray(options.cues)) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '变换请求缺少 cue 数据。', detail: null, retryable: false }
    }
  }
  const action = asRecord(options.action)
  if (!action || typeof action.type !== 'string' || action.type.length === 0) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '变换请求缺少 action 或 action.type。', detail: null, retryable: false }
    }
  }

  const actionType = action.type
  const params: Record<string, unknown> = { cues: options.cues, action: options.action }

  deps.onLog?.(EDITOR_SCOPE, `[变换] ${actionType}`, 'dim')

  const { envelope } = await invokeEditorService('editor.transform', params, deps)

  if (!envelope.ok || !envelope.result) {
    reportEditorFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      error: editorErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  const cues = parseEditorCues(data.cues)
  if (!cues) return failureNoDto(envelope, deps, '编辑服务返回的 cues 不符合契约（int 毫秒 / speaker 字符串）。')
  if (typeof data.changed !== 'boolean') {
    return failureNoDto(envelope, deps, '编辑服务返回的 changed 不符合契约（boolean）。')
  }
  if (typeof data.label !== 'string' || data.label.length === 0) {
    // label 对齐 Qt 撤销标签表 / 状态栏提示文案，缺省即契约违约。
    return failureNoDto(envelope, deps, '编辑服务返回的 label 不符合契约（非空字符串）。')
  }
  const extra = parseTransformExtra(data.extra)
  if (data.extra !== undefined && data.extra !== null && extra === undefined) {
    return failureNoDto(envelope, deps, '编辑服务返回的 extra 不符合契约（index / fixed / stats / ass）。')
  }

  deps.onLog?.(EDITOR_SCOPE, `[完成] ${data.label}${data.changed ? '' : '（未变更）'}`, data.changed ? 'ok' : 'dim')
  return {
    ok: true,
    status: 'ok',
    cues,
    changed: data.changed,
    label: data.label,
    ...(extra ? { extra } : {}),
    error: null
  }
}

/* ------------------------------------------------------------------ *
 * editor.waveform（无音轨 = 成功 hasAudio:false + peaks:[]，no-audio 不是错误码）
 * ------------------------------------------------------------------ */

export async function editorWaveform(
  options: EditorWaveformOptions,
  deps: EditorAdapterDeps = {}
): Promise<EditorWaveformResult> {
  const file = (options.file || '').trim()
  if (!file) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'invalid-request', message: '请先选择要提取波形的媒体文件。', detail: null, retryable: false }
    }
  }

  const peaksPerSec = Math.max(1, Math.min(2000, Math.round(asNumber(options.peaksPerSec)) || 200))
  const params: Record<string, unknown> = { file, peaksPerSec }

  deps.onLog?.(EDITOR_SCOPE, `[波形] ${path.basename(file)} / ${peaksPerSec}pps`, 'dim')

  const { envelope } = await invokeEditorService('editor.waveform', params, deps, {
    timeoutMs: EDITOR_OP_TIMEOUT_MS.waveform
  })

  if (!envelope.ok || !envelope.result) {
    reportEditorFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      error: editorErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  if (typeof data.hasAudio !== 'boolean') {
    return failureNoDto(envelope, deps, '编辑服务返回的 hasAudio 不符合契约（boolean）。')
  }
  if (!Array.isArray(data.peaks) || data.peaks.some((peak) => typeof peak !== 'number' || !Number.isFinite(peak))) {
    return failureNoDto(envelope, deps, '编辑服务返回的 peaks 不符合契约（number 数组）。')
  }
  if (typeof data.durationSec !== 'number' || !Number.isFinite(data.durationSec) || data.durationSec < 0) {
    return failureNoDto(envelope, deps, '编辑服务返回的 durationSec 不符合契约（非负数）。')
  }
  if (!isNonNegativeInt(data.sampleCount)) {
    return failureNoDto(envelope, deps, '编辑服务返回的 sampleCount 不符合契约（非负整数）。')
  }
  if (!data.hasAudio && (data.peaks.length > 0 || data.sampleCount !== 0)) {
    return failureNoDto(envelope, deps, '编辑服务返回的 hasAudio=false 但 peaks / sampleCount 不为空（无音轨口径违约）。')
  }

  deps.onLog?.(
    EDITOR_SCOPE,
    data.hasAudio
      ? `[完成] 波形 ${data.sampleCount} 峰值 / ${data.durationSec}s`
      : '[完成] 该媒体没有音频轨',
    'ok'
  )
  return {
    ok: true,
    status: 'ok',
    peaks: data.peaks as number[],
    durationSec: data.durationSec,
    hasAudio: data.hasAudio,
    sampleCount: data.sampleCount,
    error: null
  }
}

/** 供日志与诊断使用：当前 scope 常量（编辑 4 op + 播放器共用）。 */
export const EDITOR_LOG_SCOPE: LogScope = EDITOR_SCOPE
