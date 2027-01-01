
/**
 * 字幕积木的唯一宿主服务边界。
 *
 * 只有本文件可以碰 `SubtitleApi`（components / hooks 一律不得出现 window.*、
 * Node / Electron 或兄弟页面 import）。所有调用都返回服务原意；桥缺失、
 * 字段不合法或宿主未实现时返回可读失败，绝不伪造成功。
 */
import type { SubtitleApi } from '../../../../shared/contracts/ipc-api'
import type { PickMediaResult } from '../../../../shared/contracts/media'
import type {
  CalibAgentCommandResult,
  CalibAgentEvent,
  CalibAgentStartOptions,
  CalibEventKind,
  CalibJobDoneInfo,
  CalibLogTone,
  CalibProbeResult
} from '../../../../shared/contracts/calib'
import type {
  AiSettingsView,
  AppConfig,
  CalibSettingsView,
  HermesSettingsView,
  SettingsGetResult,
  SettingsPatch,
  SettingsPatchResult,
  TranslateConfig
} from '../../../../shared/contracts/settings'
import type {
  CalibModeInfo,
  CalibRunOptions,
  CalibRunResult,
  ComposeRunOptions,
  CueDto,
  FfmpegSelfCheck,
  FileMeta,
  PickSrtResult,
  SaveSrtOptions,
  SaveSrtResult,
  SubtitleSummaryRunResult,
  TranscribeRunResult,
  TranslateBatchInfo,
  TranslateRunResult,
  VoiceprintCallResult
} from '../../../../shared/contracts/subtitle'
import type { FeatureConfigApi } from '../../app/feature-types'
import type {
  ComposeInputs,
  ComposeOutcome,
  TranslateDraft,
  TranslatePreview
} from './types'

interface PickFilesResult {
  ok: boolean
  files: FileMeta[]
  error?: string
}

/** 从拖拽的 FileList 取路径：解析函数由 App 壳层注入，积木自己不碰 filePath。 */
export function pathsFromDroppedFiles(
  files: readonly File[],
  resolve: ((file: File) => string) | undefined
): string[] {
  if (!resolve) return []
  const paths: string[] = []
  for (const file of files) {
    const path = resolve(file).trim()
    if (path && !paths.includes(path)) paths.push(path)
  }
  return paths
}

export async function pickTaskFiles(api: SubtitleApi): Promise<PickFilesResult> {
  try {
    const result = await api.pickVideos()
    return { ok: result.ok, files: result.files ?? [] }
  } catch (error) {
    return { ok: false, files: [], error: '选择音视频失败：' + errorText(error) }
  }
}

export async function probeFiles(api: SubtitleApi, paths: string[]): Promise<PickFilesResult> {
  if (paths.length === 0) return { ok: true, files: [] }
  try {
    const result = await api.probe(paths)
    return { ok: result.ok, files: result.files ?? [] }
  } catch (error) {
    return { ok: false, files: [], error: '读取媒体信息失败：' + errorText(error) }
  }
}

export async function pickSubtitleFile(
  api: SubtitleApi,
  options: { title?: string; withCues?: boolean; defaultPath?: string; path?: string } = {}
): Promise<PickSrtResult> {
  try {
    return await api.pickSrt(options)
  } catch (error) {
    return { ok: false, canceled: false, error: '选择字幕失败：' + errorText(error) }
  }
}

/**
 * 已知路径直接读取（拖拽 / 首页带入）：不下发 defaultPath，宿主因此不弹框。
 * 路径解析仍由调用方经壳层注入的 filePathForDroppedFile 完成。
 */
export async function readSubtitlePath(
  api: SubtitleApi,
  path: string,
  withCues = true
): Promise<PickSrtResult> {
  return pickSubtitleFile(api, { path: path.trim(), withCues })
}

/** 拖拽字幕校验：翻译段支持 .srt / .vtt / .ass / .ssa / .json 及目录；校准段仍严格单文件 .srt。 */
export function subtitleDropIssue(
  path: string,
  mode: 'translate' | 'calib' = 'calib'
): string | null {
  const value = path.trim()
  if (!value) return '没有取到文件路径'
  if (mode === 'translate') {
    // 支持多格式字幕与目录；非字幕扩展名交由主进程扫描给出明确跳过原因。
    return null
  }
  if (/\.ass$/i.test(value) || /\.ssa$/i.test(value)) {
    return '.ass / .ssa 字幕请先转成 .srt 再拖入'
  }
  if (!/\.srt$/i.test(value)) return '只能拖入 .srt 字幕文件'
  return null
}

export async function saveSubtitleFile(
  api: SubtitleApi,
  input: SaveSrtOptions
): Promise<SaveSrtResult> {
  try {
    return await api.saveSrt(input)
  } catch (error) {
    return { ok: false, canceled: false, error: '保存字幕失败：' + errorText(error) }
  }
}

export async function loadCalibModes(api: SubtitleApi): Promise<CalibModeInfo[]> {
  return api.calibModes()
}

/** 发布总结：桥缺失时如实报错，不让界面以为已经生成。 */
export async function runSubtitleSummary(
  api: SubtitleApi,
  sourcePath: string
): Promise<SubtitleSummaryRunResult> {
  if (typeof api.summaryRun !== 'function') {
    return { ok: false, error: '宿主未提供 summaryRun：无法生成总结' }
  }
  try {
    return await api.summaryRun({ path: sourcePath.trim() })
  } catch (error) {
    return { ok: false, error: '生成总结失败：' + errorText(error) }
  }
}

export async function checkFfmpeg(api: SubtitleApi): Promise<FfmpegSelfCheck> {
  return api.ffmpegCheck()
}

export async function runCalib(
  api: SubtitleApi,
  options: CalibRunOptions
): Promise<CalibRunResult> {
  return api.calibRun(options)
}

export async function pickMediaPath(
  api: SubtitleApi,
  title: string
): Promise<PickMediaResult> {
  try {
    return await api.pickMedia({ title })
  } catch (error) {
    return { ok: false, canceled: false, error: '文件选择失败：' + errorText(error) }
  }
}

/**
 * 转录请求只带 language；source / model / smartSplit / wordTimestamps 不出现，
 * 避免“可编辑但被服务忽略”的假控件。其余参数由设置页 ASR 组持有。
 */
export async function runTranscribe(
  api: SubtitleApi,
  files: string[],
  language: string,
  format: 'srt' | 'vtt' = 'srt'
): Promise<TranscribeRunResult> {
  return api.transcribeRun({ files, options: { language }, format })
}

/** 翻译草稿 → 运行参数；enabled 不下发（它不是执行开关），deeplKey 只在 deepl 时进入本次请求。 */
export function buildTranslateRunOptions(draft: TranslateDraft): Partial<TranslateConfig> {
  const options: Partial<TranslateConfig> = {
    service: draft.service,
    target: draft.target.trim(),
    threads: draft.threads,
    deeplxEndpoint: draft.deeplxEndpoint.trim(),
    deeplPro: draft.deeplPro
  }
  if (draft.service === 'deepl' && draft.deeplKey.trim()) {
    options.deeplKey = draft.deeplKey.trim()
  }
  return options
}

/** 保存翻译偏好：显式不携带 deeplKey（旧配置里已有的密钥也不回写、不清空）。 */
export function buildTranslatePreferencePatch(draft: TranslateDraft): {
  translate: Partial<TranslateConfig>
} {
  return {
    translate: {
      service: draft.service,
      enabled: draft.enabled,
      target: draft.target,
      threads: draft.threads,
      deeplxEndpoint: draft.deeplxEndpoint.trim(),
      deeplPro: draft.deeplPro
    }
  }
}

export async function saveTranslatePreferences(
  config: FeatureConfigApi,
  draft: TranslateDraft
): Promise<AppConfig> {
  return config.save(buildTranslatePreferencePatch(draft))
}

export async function runTranslate(
  api: SubtitleApi,
  src: string,
  draft: TranslateDraft
): Promise<TranslatePreview> {
  const raw = await api.translateRun({ src, options: buildTranslateRunOptions(draft) })
  return normalizeTranslateResult(raw)
}

/** 批量预览：不映射 cues，避免把某个文件的译文显示在另一个文件名下。 */
export interface TranslateBatchPreview {
  ok: boolean
  error?: string
  out?: string
  batch?: TranslateBatchInfo
}

export function normalizeTranslateBatchResult(raw: unknown): TranslateBatchPreview {
  if (!isRecord(raw)) {
    return { ok: false, error: '翻译服务返回了非对象结果' }
  }
  const batch = isRecord(raw.batch) ? (raw.batch as unknown as TranslateBatchInfo) : undefined
  if (!batch) {
    return { ok: false, error: '当前宿主未启用批量翻译，请更新应用后再试。' }
  }
  return {
    ok: raw.ok === true,
    ...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : {}),
    ...(typeof raw.out === 'string' && raw.out ? { out: raw.out } : {}),
    batch
  }
}

/**
 * 批量翻译：paths 可同时包含文件与文件夹；递归与过滤由主进程负责。
 * 不走 normalizeTranslateResult，因为批量结果不返回 cues。
 */
export async function runTranslateBatch(
  api: SubtitleApi,
  paths: string[],
  draft: TranslateDraft
): Promise<TranslateBatchPreview> {
  const raw = await api.translateRun({
    src: paths[0] || '',
    paths,
    recursive: true,
    options: buildTranslateRunOptions(draft)
  })
  return normalizeTranslateBatchResult(raw)
}

/** 任意异常 / 错误对象 → 可读文本；绝不把对象直接交给 React 渲染。 */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (isRecord(error)) {
    if (typeof error.message === 'string' && error.message.trim()) return error.message
    if (typeof error.error === 'string' && error.error.trim()) return error.error
    if (isRecord(error.error) && typeof error.error.message === 'string' && error.error.message.trim()) {
      return error.error.message
    }
  }
  try {
    const text = String(error)
    return text === '[object Object]' ? '未知错误' : text
  } catch {
    return '未知错误'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 统一转成 SRT 时间轴；segments 里的 start/end 若已是字符串则原样保留。 */
export function formatTimecodeFromMs(value: number): string {
  const total = Math.max(0, Math.round(value))
  const h = Math.floor(total / 3600000)
  const m = Math.floor((total % 3600000) / 60000)
  const s = Math.floor((total % 60000) / 1000)
  const ms = total % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

/** 失败译文一律变成 undefined：界面显示“未译出（原文保留）”，不与 ERROR 字面值混淆。 */
function cleanTranslated(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.toUpperCase() === 'ERROR') return undefined
  return text
}

interface RawSegment {
  no?: number
  start?: string
  end?: string
  startMs?: number
  endMs?: number
  startSec?: number
  endSec?: number
  source?: string
  text?: string
  translated?: string | null
}

function timeOf(
  direct: string | undefined,
  ms: number | undefined,
  sec: number | undefined
): string {
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  if (typeof ms === 'number' && Number.isFinite(ms)) return formatTimecodeFromMs(ms)
  if (typeof sec === 'number' && Number.isFinite(sec)) return formatTimecodeFromMs(sec * 1000)
  return '00:00:00,000'
}

/** segments → 旧 cues；这是 U-01「旧 cues 由 segments 映射」的唯一入口。 */
export function cuesFromSegments(segments: readonly RawSegment[]): CueDto[] {
  return segments.map((segment, index) => {
    const translated = cleanTranslated(segment.translated)
    const cue: CueDto = {
      no: typeof segment.no === 'number' && segment.no > 0 ? segment.no : index + 1,
      start: timeOf(segment.start, segment.startMs, segment.startSec),
      end: timeOf(segment.end, segment.endMs, segment.endSec),
      text: segment.source ?? segment.text ?? '',
      ...(translated ? { translated } : {})
    }
    return cue
  })
}

/**
 * 翻译结果统一成预览模型：
 *   1. 有 segments 时必须由 segments 映射，不复用服务返回的旧 cues；
 *   2. 没有 segments 时回退 cues，并清洗 ERROR；
 *   3. 失败 cue 不写 ERROR。
 */
export function normalizeTranslateResult(raw: unknown): TranslatePreview {
  if (!isRecord(raw)) {
    return { ok: false, error: '翻译服务返回了非对象结果', errors: 0, total: 0, cues: [] }
  }

  const rawSegments = Array.isArray(raw.segments) ? (raw.segments as RawSegment[]) : []
  const rawCues = Array.isArray(raw.cues) ? (raw.cues as CueDto[]) : []
  const cues: CueDto[] = rawSegments.length > 0
    ? cuesFromSegments(rawSegments)
    : rawCues.map((cue) => {
        const translated = cleanTranslated(cue.translated)
        const next: CueDto = { ...cue }
        if (translated) next.translated = translated
        else delete next.translated
        return next
      })

  const failedCues = cues.filter((cue) => !cleanTranslated(cue.translated)).length
  const errors = typeof raw.errors === 'number' ? raw.errors : failedCues
  const total = typeof raw.total === 'number' ? raw.total : cues.length

  return {
    ok: raw.ok === true,
    ...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : {}),
    ...(typeof raw.out === 'string' && raw.out ? { out: raw.out } : {}),
    errors,
    total,
    cues
  }
}

/** 兼容旧调用方：直接返回 TranslateRunResult 形状时也能读取 cues。 */
export function previewOfRunResult(result: TranslateRunResult): TranslatePreview {
  return normalizeTranslateResult(result)
}

/** UI 三档 → 共享 compose 契约：mkv 用 container=mkv + 软字幕，burn 保持显式重编码。 */
export function buildComposeRequest(inputs: ComposeInputs): ComposeRunOptions {
  const container = inputs.mode === 'mkv' ? 'mkv' : 'mp4'
  const audio = inputs.audio
  return {
    video: inputs.video.trim(),
    sub: inputs.sub.trim(),
    ...(audio.trim() ? { audio } : {}),
    ...(inputs.out.trim() ? { out: inputs.out.trim() } : {}),
    container,
    mode: inputs.mode === 'burn' ? 'burn' : 'soft'
  }
}

/** Windows 盘符 / UNC 与 POSIX 绝对路径；渲染层没有 Node，存在性由宿主 compose 校验。 */
function isAbsoluteFilePath(value: string): boolean {
  const path = value.trim()
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('/')
}

/**
 * 合成预检：空输入、绝对路径、模式 / 扩展名。
 *
 * audio 是 R4-03 共享契约的真实字段，非空时原样透传给 Python；文件是否存在由
 * main 的 composeSubtitles 在调用 Python 前校验（渲染层禁止 Node / Electron）。
 */
export function composeInputIssue(inputs: ComposeInputs): string | null {
  const video = inputs.video.trim()
  const sub = inputs.sub.trim()
  const audio = inputs.audio.trim()
  if (!video) return '请先选择视频文件'
  if (!sub) return '请先选择字幕文件'
  if (!isAbsoluteFilePath(video)) return '视频必须使用绝对路径'
  if (!isAbsoluteFilePath(sub)) return '字幕必须使用绝对路径'
  if (audio && !isAbsoluteFilePath(audio)) return '外挂音轨必须使用绝对路径'

  const out = inputs.out.trim()
  if (out) {
    if (!isAbsoluteFilePath(out)) return '输出位置必须使用绝对路径'
    if (inputs.mode === 'mkv' && !/\.mkv$/i.test(out)) return 'mkv 模式的输出必须使用 .mkv 扩展名'
    if (inputs.mode !== 'mkv' && !/\.mp4$/i.test(out)) return 'soft / burn 模式的输出必须使用 .mp4 扩展名'
  }
  return null
}

/**
 * 字幕合成：桥缺失时明确返回 host-not-ready，不生成假文件、不把预检通过当作执行成功。
 */
export async function runCompose(
  api: SubtitleApi,
  inputs: ComposeInputs
): Promise<ComposeOutcome> {
  if (typeof api.composeRun !== 'function') {
    return {
      ok: false,
      code: 'host-not-ready',
      error: '宿主未提供 compose:run；本次未执行。'
    }
  }
  const issue = composeInputIssue(inputs)
  if (issue) return { ok: false, code: 'invalid-input', error: issue }
  try {
    return normalizeComposeResult(await api.composeRun(buildComposeRequest(inputs)))
  } catch (error) {
    return { ok: false, code: 'engine-error', error: '合成调用失败：' + errorText(error) }
  }
}

export function normalizeComposeResult(raw: unknown): ComposeOutcome {
  if (!isRecord(raw)) {
    return { ok: false, code: 'bad-result', error: '合成服务返回了非对象结果' }
  }
  const result: ComposeOutcome = { ok: raw.ok === true }
  if (typeof raw.error === 'string' && raw.error) result.error = raw.error
  if (typeof raw.code === 'string' && raw.code) result.code = raw.code
  if (typeof raw.out === 'string' && raw.out) result.out = raw.out
  if (typeof raw.mode === 'string') result.mode = raw.mode
  if (typeof raw.container === 'string') result.container = raw.container
  // 共享结果已声明 partialOutput；这里仍兼容旧的“ok=false + 回填 out”形状。
  if (raw.partialOutput === true || (raw.ok === false && Boolean(result.out))) {
    result.partialOutput = true
  }
  return result
}

/* ------------------------------------------------------------------ *
 * 声纹（主播声纹）：文件层原生，录入复用 Python 引擎。
 * ------------------------------------------------------------------ */

export interface VoiceprintEnrollInput {
  src: string
  auto: boolean
  start: number
  duration: number
  name: string
  append: boolean
}

function voiceprintFallback(error: unknown): VoiceprintCallResult {
  return { ok: false, error: '声纹服务不可用：' + errorText(error) }
}

export async function voiceprintStatus(api: SubtitleApi): Promise<VoiceprintCallResult> {
  if (typeof api.voiceprintCall !== 'function') {
    return { ok: false, error: '宿主未提供 voiceprint:call' }
  }
  try {
    return await api.voiceprintCall({ action: 'status' })
  } catch (error) {
    return voiceprintFallback(error)
  }
}

export async function voiceprintSelect(api: SubtitleApi, names: string[]): Promise<VoiceprintCallResult> {
  if (typeof api.voiceprintCall !== 'function') {
    return { ok: false, error: '宿主未提供 voiceprint:call' }
  }
  try {
    return await api.voiceprintCall({ action: 'select', names })
  } catch (error) {
    return voiceprintFallback(error)
  }
}

export async function voiceprintSetAutoFilter(
  api: SubtitleApi,
  enabled: boolean
): Promise<VoiceprintCallResult> {
  if (typeof api.voiceprintCall !== 'function') {
    return { ok: false, error: '宿主未提供 voiceprint:call' }
  }
  try {
    return await api.voiceprintCall({ action: 'autoFilter', enabled })
  } catch (error) {
    return voiceprintFallback(error)
  }
}

export async function voiceprintEnroll(
  api: SubtitleApi,
  input: VoiceprintEnrollInput
): Promise<VoiceprintCallResult> {
  if (typeof api.voiceprintCall !== 'function') {
    return { ok: false, error: '宿主未提供 voiceprint:call' }
  }
  try {
    return await api.voiceprintCall({
      action: 'enroll',
      src: input.src,
      auto: input.auto,
      start: input.auto ? undefined : input.start,
      duration: input.auto ? undefined : input.duration,
      name: input.name || undefined,
      append: input.append
    })
  } catch (error) {
    return voiceprintFallback(error)
  }
}

export async function voiceprintDelete(api: SubtitleApi, name: string): Promise<VoiceprintCallResult> {
  if (typeof api.voiceprintCall !== 'function') {
    return { ok: false, error: '宿主未提供 voiceprint:call' }
  }
  try {
    return await api.voiceprintCall({ action: 'delete', name })
  } catch (error) {
    return voiceprintFallback(error)
  }
}

/* ------------------------------------------------------------------ *
 * 字幕校准工作台（Hermes 内置内核）：
 * 组件与 hook 不直接碰 window.vt；所有校准 IPC 都从这里走。
 * ------------------------------------------------------------------ */

/** 校准工作台事件（已归一到新 kind 字段，旧事件兼容兜底）。 */
export interface CalibWorkbenchEvent {
  jobId: string
  kind: CalibEventKind
  time?: string
  text?: string
  tone?: CalibLogTone
  meta?: string
  key?: string
  stage?: string
  progress?: number
  info?: CalibJobDoneInfo
}

export interface CalibStartRequest {
  sourcePath: string
  outPath?: string
  modeKey: string
  pass?: 1 | 2
  fixEn?: boolean
  report?: boolean
  statsOnly?: boolean
  mediaEnabled?: boolean
  clusterEnabled?: boolean
  mediaPath?: string
}

export interface CalibStartOutcome {
  ok: boolean
  jobId: string
  outPath?: string
}

function calibBridge(): Window['vt']['calibAgent'] | undefined {
  if (typeof window === 'undefined') return undefined
  return window.vt?.calibAgent
}

function normalizeCalibEvent(raw: CalibAgentEvent): CalibWorkbenchEvent {
  let kind: CalibEventKind = raw.kind ?? 'log'
  if (!raw.kind) {
    if (raw.type === 'stage' || raw.type === 'media.status') kind = 'stage'
    else if (raw.type === 'job.done' || raw.type === 'job.failed' || raw.type === 'job.cancelled') kind = 'done'
    else if (raw.type === 'reasoning') kind = 'text'
    else kind = 'log'
  }
  const data = raw.data ?? {}
  let info: CalibJobDoneInfo | undefined = raw.info
  if (!info && kind === 'done') {
    const status: CalibJobDoneInfo['status'] =
      raw.type === 'job.failed'
        ? 'failed'
        : raw.type === 'job.cancelled'
          ? 'cancelled'
          : 'done'
    info = {
      status,
      message: typeof data.message === 'string' ? data.message : undefined,
      outPath: typeof data.outPath === 'string' ? data.outPath : undefined,
      reportPath: typeof data.reportPath === 'string' ? data.reportPath : undefined,
      statsOnly: typeof data.statsOnly === 'boolean' ? data.statsOnly : undefined,
      mediaPath: typeof data.mediaPath === 'string' ? data.mediaPath : undefined
    }
  }
  return {
    jobId: raw.jobId,
    kind,
    time: raw.time ?? (kind === 'log' ? raw.at?.slice(11, 19) : undefined),
    text: raw.text ?? (typeof data.message === 'string' ? data.message : undefined),
    tone: raw.tone ?? (raw.type === 'reasoning' ? 'think' : undefined),
    meta: raw.meta,
    key: raw.key,
    stage: raw.stage ?? (typeof data.stage === 'string' ? data.stage : undefined),
    progress: raw.progress ?? (typeof data.progress === 'number' ? data.progress : undefined),
    info
  }
}

/**
 * 预检内置 Hermes 内核：默认只做静态组件检查（vendor / .runtime / 预设 / 桥文件齐全），
 * 不拉起内核进程、不宣称运行时就绪；仅 warmup=true 时真实初始化并返回初始化结果。
 * 桥缺失或命令失败返回可读失败，绝不伪造 ok。
 */
export async function calibProbe(options?: { warmup?: boolean }): Promise<CalibProbeResult> {
  const client = calibBridge()
  if (!client || typeof client.probe !== 'function') {
    return { ok: false, reason: '宿主未提供字幕校准预检接口（calibAgent.probe）' }
  }
  try {
    const result: CalibAgentCommandResult = await client.probe(options)
    if (result.probe) return result.probe
    return {
      ok: result.ok === true,
      reason: result.ok ? undefined : result.error || '预检未返回结果'
    }
  } catch (error) {
    return { ok: false, reason: errorText(error) }
  }
}

/** 启动一轮校准作业；失败抛出可读错误（不返回假 jobId）。 */
export async function calibStart(request: CalibStartRequest): Promise<CalibStartOutcome> {
  const client = calibBridge()
  if (!client || typeof client.start !== 'function') {
    throw new Error('宿主未提供字幕校准启动接口（calibAgent.start）')
  }
  const options: CalibAgentStartOptions = {
    sourcePath: request.sourcePath,
    outPath: request.outPath,
    modeKey: request.modeKey,
    pass: request.pass ?? 1,
    fixEn: request.fixEn,
    report: request.report,
    statsOnly: request.statsOnly,
    mediaEnabled: request.mediaEnabled,
    clusterEnabled: request.clusterEnabled,
    mediaPath: request.mediaPath
  }
  const result = await client.start(options)
  if (!result.ok) throw new Error(result.error || '校准作业启动失败')
  const jobId = result.jobId ?? result.job?.jobId
  if (!jobId) throw new Error(result.error || '校准作业启动未返回作业号')
  return {
    ok: true,
    jobId,
    outPath: result.outPath ?? result.job?.outputPath
  }
}

export async function calibCancel(jobId: string): Promise<{ ok: boolean; cancelled?: boolean }> {
  const client = calibBridge()
  if (!client || typeof client.cancel !== 'function') {
    throw new Error('宿主未提供字幕校准取消接口（calibAgent.cancel）')
  }
  const result = await client.cancel(jobId)
  if (!result.ok) throw new Error(result.error || '取消失败')
  return { ok: true, cancelled: result.cancelled }
}

export function calibOnEvent(cb: (event: CalibWorkbenchEvent) => void): () => void {
  const client = calibBridge()
  if (!client || typeof client.onEvent !== 'function') return () => undefined
  return client.onEvent((raw) => cb(normalizeCalibEvent(raw)))
}

/** 校准设置读取结果：失败必须如实带原因，调用方不得用默认值静默参跑。 */
export type CalibSettingsReadResult =
  | { ok: true; calib: CalibSettingsView; ai: AiSettingsView; hermes?: HermesSettingsView }
  | { ok: false; error: string }

/** 校准设置保存结果：成功时返回服务端权威快照，失败时调用方保留旧值。 */
export type CalibSettingsSaveResult =
  | { ok: true; calib: CalibSettingsView }
  | { ok: false; error: string }

/** 读取校准设置快照（含 modeKey / mediaEnabled / clusterEnabled / clusterModels 与 AI 配置）。 */
export async function calibReadSettings(api: SubtitleApi): Promise<CalibSettingsReadResult> {
  if (typeof api.settingsGet !== 'function') return { ok: false, error: '宿主未提供设置读取接口（settings:get）' }
  try {
    const result: SettingsGetResult = await api.settingsGet()
    if (!result.ok) return { ok: false, error: result.error || '读取设置失败' }
    const snapshot = result.snapshot
    if (!snapshot || !snapshot.calib) return { ok: false, error: '设置快照缺少校准分区（calib）' }
    if (!snapshot.ai) return { ok: false, error: '设置快照缺少 AI 分区（ai）' }
    return {
      ok: true,
      calib: snapshot.calib,
      ai: snapshot.ai,
      ...(snapshot.hermes ? { hermes: snapshot.hermes } : {})
    }
  } catch (error) {
    return { ok: false, error: '读取设置失败：' + errorText(error) }
  }
}

/** 写回校准设置（设置页与校准页共用同一 settings.json 真源）；成功以服务端快照为准。 */
export async function calibSaveSettings(
  api: SubtitleApi,
  calib: NonNullable<SettingsPatch['calib']>
): Promise<CalibSettingsSaveResult> {
  if (typeof api.settingsPatch !== 'function') {
    return { ok: false, error: '宿主未提供设置写入接口（settings:patch）' }
  }
  try {
    const result: SettingsPatchResult = await api.settingsPatch({ calib })
    if (!result.ok) return { ok: false, error: result.error || '校准设置保存失败' }
    const saved = result.snapshot?.calib
    if (!saved) return { ok: false, error: '校准设置已提交但服务端未返回校准快照' }
    return { ok: true, calib: saved }
  } catch (error) {
    return { ok: false, error: '校准设置保存失败：' + errorText(error) }
  }
}

/** 源字幕选择：取消返回 null，失败抛出可读错误。 */
export async function calibPickSource(api: SubtitleApi): Promise<string | null> {
  if (typeof api.pickSrt !== 'function') throw new Error('宿主未提供字幕文件选择接口')
  const result: PickSrtResult = await api.pickSrt({ title: '选择源字幕文件' })
  if (!result.ok) throw new Error(result.error || '无法读取所选字幕')
  if (result.canceled) return null
  return result.path ?? null
}

/** 输出字幕另存为：默认路径必须是绝对路径；取消返回 null，失败抛出可读错误。 */
export async function calibPickOutput(api: SubtitleApi, defaultAbsPath?: string): Promise<string | null> {
  if (typeof api.pickSaveFile !== 'function') throw new Error('宿主未提供另存为对话框')
  const result = await api.pickSaveFile({
    title: '输出字幕保存为',
    defaultPath: defaultAbsPath || undefined,
    filters: [{ name: 'SRT 字幕', extensions: ['srt'] }]
  })
  if (!result.ok) throw new Error(result.error || '无法打开另存为对话框')
  if (result.canceled) return null
  return result.path ?? null
}

/** 在资源管理器中定位文件或目录；成功返回空串，失败返回可读错误字符串。 */
export async function calibReveal(api: SubtitleApi, target: string): Promise<string> {
  if (!target) return ''
  if (typeof api.shellOpen !== 'function') return '宿主未提供打开文件位置接口'
  try {
    const result = await api.shellOpen({ path: target, reveal: true })
    if (!result.ok) return result.error?.message || '打开输出目录失败'
    return ''
  } catch (error) {
    return '打开输出目录失败：' + errorText(error)
  }
}