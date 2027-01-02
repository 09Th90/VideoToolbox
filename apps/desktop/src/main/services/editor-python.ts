
/**
 * Python editor-service 主进程适配层（editor.load / editor.save / editor.transform / editor.waveform）。
 *
 * 分工与 media-python.ts / subtitle-python.ts 一致：
 * - `python-cli.ts` 负责进程、stdin/stdout、stderr 流、超时与进程树终止；
 * - `python-service-client.ts` 负责入口解析、请求信封、NDJSON、响应校验与统一脱敏；
 * - 本文件只保留 op 参数归一化、策略配置与 wire → DTO 映射；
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
import path from 'node:path'

import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  AssRenderStats,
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
  EditorWaveformResult
} from '../../shared/contracts/editor'
import type { PythonCliOutcome } from './python-cli'
import {
  createPythonServiceInvoker,
  createPythonServiceRunner,
  resolvePythonServiceConfig,
  type PythonServiceCall,
  type PythonServiceConfig,
  type PythonServiceEnvelope,
  type PythonServiceError,
  type PythonServiceRequest
} from './python-service-client'

/** 编辑服务入口（默认 <Python root>/src/features/_editor_cli.py）。 */
export const EDITOR_SERVICE_ENTRY_ENV = 'VT_EDITOR_SERVICE_ENTRY'
const EDITOR_ENTRY_SPEC = {
  envKey: EDITOR_SERVICE_ENTRY_ENV,
  entryPattern: /(?:^|[\\/])(?:_editor_cli|_editor_service)\.py$/,
  defaultRel: ['src', 'features', '_editor_cli.py'],
  label: '编辑服务'
} as const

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

export type EditorErrorPayload = PythonServiceError<EditorErrorCode>
export type EditorStatus = 'ok' | 'failed' | 'timeout'
export type EditorEnvelope = PythonServiceEnvelope<EditorOp, EditorErrorCode, EditorStatus>
export type EditorServiceRequest = PythonServiceRequest<EditorOp>

/** 执行器入参：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export type EditorServiceCall = Omit<PythonServiceCall<EditorOp>, 'secrets'>
export type EditorServiceRunner = (call: EditorServiceCall) => Promise<PythonCliOutcome>
export type EditorServiceConfig = PythonServiceConfig

/** 日志/进度回调：handler 转成 runtime 事件，测试直接收集。 */
export interface EditorAdapterDeps {
  runner?: EditorServiceRunner
  config?: EditorServiceConfig
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  now?: () => Date
  requestId?: () => string
}


/**
 * 解析编辑服务入口。root / executable 与 python-cli 共用同一套显式配置与环境变量。
 */
export function resolveEditorServiceConfig(
  env: NodeJS.ProcessEnv = process.env
): EditorServiceConfig {
  return resolvePythonServiceConfig({ ...EDITOR_ENTRY_SPEC, env })
}

/** 生产执行器：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export function createEditorServiceRunner(config: EditorServiceConfig): EditorServiceRunner {
  const shared = createPythonServiceRunner<EditorOp>(config)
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

/** 编辑服务四个 op 的事件全部固定 scope='edit'（ADR D11，播放器日志同样落 edit scope）。 */
const EDITOR_SCOPE: LogScope = 'edit'

const invokeEditorService = createPythonServiceInvoker<EditorOp, EditorErrorCode, EditorStatus>({
  serviceName: '编辑服务',
  opTimeouts: {
    'editor.load': EDITOR_OP_TIMEOUT_MS.load,
    'editor.save': EDITOR_OP_TIMEOUT_MS.save,
    'editor.transform': EDITOR_OP_TIMEOUT_MS.transform,
    'editor.waveform': EDITOR_OP_TIMEOUT_MS.waveform
  },
  idleTimeoutMs: EDITOR_IDLE_TIMEOUT_MS,
  maxStdoutBytes: EDITOR_MAX_STDOUT_BYTES,
  resolveConfig: () => resolveEditorServiceConfig(),
  scopeForOp: EDITOR_SCOPE,
  statuses: ['ok', 'failed', 'timeout'],
  allowPartialOutput: false,
  canceledAs: 'internal',
  timeoutRetryable: true
})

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
  if (rec.remaining !== undefined && rec.remaining !== null) {
    if (!isNonNegativeInt(rec.remaining)) return undefined
    extra.remaining = rec.remaining
  }
  return Object.keys(extra).length > 0 ? extra : undefined
}

/* ------------------------------------------------------------------ *
 * editor.load
 * ------------------------------------------------------------------ */

export async function editorLoad(
  file: string,
  deps: EditorAdapterDeps = {},
  kind?: 'subtitle' | 'danmaku'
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

  const { envelope } = await invokeEditorService(
    'editor.load',
    kind !== undefined ? { file: trimmed, kind } : { file: trimmed },
    deps
  )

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
  const loadKind = data.kind === 'subtitle' || data.kind === 'danmaku' ? data.kind : undefined
  const warnings = Array.isArray(data.warnings)
    ? data.warnings.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    : []
  return {
    ok: true,
    status: 'ok',
    cues,
    meta,
    style,
    stats,
    ...(loadKind ? { kind: loadKind } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    error: null
  }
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

function parseAssRenderStats(value: unknown): AssRenderStats | undefined {
  if (value === null || value === undefined) return undefined
  const rec = asRecord(value)
  if (!rec) return undefined
  if (
    !isNonNegativeInt(rec.rendered) ||
    !isNonNegativeInt(rec.total) ||
    !isNonNegativeInt(rec.delayed) ||
    !isNonNegativeInt(rec.lanes) ||
    typeof rec.maxDelaySec !== 'number' ||
    !Number.isFinite(rec.maxDelaySec) ||
    rec.maxDelaySec < 0
  ) {
    return undefined
  }
  return {
    rendered: rec.rendered,
    total: rec.total,
    delayed: rec.delayed,
    lanes: rec.lanes,
    maxDelaySec: rec.maxDelaySec
  }
}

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
  if (typeof options.persistStyleFor === 'string' && options.persistStyleFor.trim()) {
    params.persistStyleFor = options.persistStyleFor.trim()
  }
  if (options.style) params.style = options.style
  if (Array.isArray(options.tracks) && options.tracks.length > 0) {
    // export-ass 多轨：每条轨道的 cues 用自己的样式渲染（弹幕 / 字幕 / 多字幕轨独立）。
    params.tracks = options.tracks.map((track) => ({
      cues: track.cues,
      ...(track.style ? { style: track.style } : {}),
      ...(track.kind ? { kind: track.kind } : {})
    }))
  }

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
  const encoding = data.encoding === 'utf-8' || data.encoding === 'utf-8-sig' ? data.encoding : undefined
  const assStats = parseAssRenderStats(data.assStats)
  if (data.assStats !== undefined && data.assStats !== null && !assStats) {
    return failureNoDto(envelope, deps, '编辑服务返回的 assStats 不符合契约。')
  }
  return {
    ok: true,
    status: 'ok',
    files,
    bakCreated: data.bakCreated,
    ...(encoding ? { encoding } : {}),
    ...(assStats ? { assStats } : {}),
    error: null
  }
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
  let indexMap: number[] | undefined
  if (data.indexMap !== undefined && data.indexMap !== null) {
    if (
      !Array.isArray(data.indexMap) ||
      data.indexMap.length !== options.cues.length ||
      !data.indexMap.every(
        (v) =>
          typeof v === 'number' &&
          Number.isInteger(v) &&
          v >= -1 &&
          (v === -1 || v < cues.length)
      )
    ) {
      return failureNoDto(envelope, deps, '编辑服务返回的 indexMap 不符合契约。')
    }
    indexMap = data.indexMap as number[]
  }

  deps.onLog?.(EDITOR_SCOPE, `[完成] ${data.label}${data.changed ? '' : '（未变更）'}`, data.changed ? 'ok' : 'dim')
  return {
    ok: true,
    status: 'ok',
    cues,
    changed: data.changed,
    label: data.label,
    ...(extra ? { extra } : {}),
    ...(indexMap ? { indexMap } : {}),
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
