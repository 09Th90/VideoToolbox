
/**
 * 主进程 / preload / 渲染层共享的数据契约。
 * 只放纯类型与常量，不引入任何 Electron、Node 或 DOM 依赖。
 */
import type { PlayerDropPayload, PlayerPointerPayload, PlayerRectPayload, PlayerStatePayload } from './player-contract'
import type {
  CalibAdvancedSection,
  DecisionSection,
  DownloadsSection,
  UpdateSection
} from './settings-v2'
import type { TranscribeSection } from './transcribe-prefs'

/** 设置 v2 四个新分区的类型与常量统一从 settings-v2 暴露。 */
export type {
  CalibAdvancedSection,
  CookieBrowser,
  CookieMode,
  DecisionMode,
  DecisionModeValue,
  DecisionSection,
  DownloadsSection,
  UpdateSection
} from './settings-v2'

/** 转录页偏好类型从 transcribe-prefs 暴露（与上面的设置 v2 分区并列）。 */
export type { TranscribeSection } from './transcribe-prefs'

/** 播放器独立平面的载荷类型一并从这里暴露（定义本体在 player-contract.ts）。 */
export type { PlayerDropPayload, PlayerPointerPayload, PlayerRectPayload, PlayerStatePayload } from './player-contract'

export type ThemeMode = 'dark' | 'light'
export type LogLevel = 'dim' | 'info' | 'ok' | 'err' | 'warn'
/** download 覆盖 download / merge / split 三个功能（ADR D11：不新增 merge/split scope）；edit 为 Round7 编辑服务（编辑 4 op + 播放器共用，不新增 player scope）。 */
export type LogScope = 'calib' | 'translate' | 'transcribe' | 'compose' | 'download' | 'edit' | 'library'

export type TranslateService = 'bing' | 'deepl' | 'deeplx' | 'google'
export type AsrMode = 'service' | 'local'
export type CalibStyle = 'term' | 'rewrite' | 'smart'

export interface DirConfig {
  download: string
  dataRoot: string
}

export interface AiConfig {
  enabled: boolean
  key: string
  baseUrl: string
  textModel: string
  visionModel: string
  /** 上下文窗口手动覆盖（tokens）；0 = 自动识别（ZCode 化 M1）。 */
  contextTokens: number
}

export interface AsrConfig {
  mode: AsrMode
  baseUrl: string
  key: string
  model: string
  prompt: string
  protocol: string
  language: string
  smartSplit: boolean
  wordTimestamps: boolean
  localModel: string
  localModelDir: string
  /** Python 契约字段：说话人分离 / 人声伴奏分离，v3.4.0 起由设置服务持有。 */
  diarize: boolean
  separate: boolean
}

export interface TranslateConfig {
  service: TranslateService
  enabled: boolean
  target: string
  threads: number
  deeplxEndpoint: string
  deeplKey: string
  deeplPro: boolean
}

export interface CalibConfig {
  blockSize: number
  blockChars: number
  style: CalibStyle
  webEnabled: boolean
  thinking: boolean
  effort: string
}

/** AI 校准的 Python 设置视图：六字段已全部迁到 Python 设置服务。 */
export interface CalibSettingsView {
  /** calib_chunk_cues：每块最多 cue 条数（20–1000）。 */
  chunkCues: number
  /** calib_max_chars：每块字符预算（1000–200000）。 */
  maxChars: number
  /** ''=自动（推荐）；term-locked=锁定术语级；rewrite=整句重写。 */
  style: '' | 'auto' | 'term' | 'term-locked' | 'rewrite'
  thinking: boolean
  webEnabled: boolean
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /** v3 W7：v3 Agent 链路开关（缺省关；关闭时 v2 行为逐字不变）。 */
  agentV3?: boolean
}

export type CalibSettingsPatch = Partial<CalibSettingsView>

/**
 * 界面偏好：主题 / 主题色 / 缩放。
 *
 * 这三项从前只是 App 的 React 运行态（不落盘），现在进 AppConfig 由 config:get/set 持有，
 * 目标只有一个：设置页里改完、重启后还在。
 */
export interface UiConfig {
  /** 深色 / 浅色 / 跟随系统。 */
  themeMode: 'dark' | 'light' | 'system'
  /** 主题色，取值必须是 data/mock ACCENTS 里的十六进制色（与设置分片 enum 对齐）。 */
  accent: string
  /** 界面缩放；auto 表示跟随系统 DPI，其余为百分比字面量。 */
  scale: 'auto' | '100' | '125' | '150' | '175' | '200'
}

/** 背景图读取结果：主进程把图片缩放后以 data URL 回传（CSP 只允许 self/data/blob）。 */
export interface AppearanceImageResult {
  ok: boolean
  dataUrl?: string
  width?: number
  height?: number
  error?: string
}

/** `window.appearance`：只做背景图读取，不写配置、不碰文件系统以外的东西。 */
export interface AppearanceApi {
  readImage: (file: string) => Promise<AppearanceImageResult>
}

export interface AppearanceConfig {
  /** 每页背景图（绝对路径；空串 = 沿用全局背景 / 内置壁纸）。 */
  bgGlobal: string
  bgVideo: string
  bgLibrary: string
  bgSubtitle: string
  bgEdit: string
  bgPipeline: string
  bgSettings: string
  /** 遮罩 0–100：越大越实。 */
  bgMask: number
  /** 卡片不透明度 0–100：越大越实。 */
  cardOpacity: number
  /** 背景模糊开关。 */
  bgBlur: boolean
}

export interface AppConfig {
  dirs: DirConfig
  ai: AiConfig
  asr: AsrConfig
  translate: TranslateConfig
  ui: UiConfig
  appearance: AppearanceConfig
  calib: CalibConfig
  /** 决策模型（Jev）：总闸 + 模式 + 区域端点。 */
  decision: DecisionSection
  /** 下载并发与 Cookie 三来源。 */
  downloads: DownloadsSection
  /** 校准高级项（token 预算 / 音画证据 / 思考轮次 / Agent 集群）。 */
  calibAdvanced: CalibAdvancedSection
  /** 更新检查。 */
  update: UpdateSection
  /** 转录页偏好：输出格式 + 声纹筛选开关（语言与引擎档位仍走 asr 分区）。 */
  transcribe: TranscribeSection
  /** 字幕页导出偏好：排布（译文/原文在上）+ 自定义 Prompt。 */
  subtitle: SubtitleSection
}

/** 字幕页偏好（保存▾ 用 layout，Prompt 用 customPrompt），与 Python SubtitleStyle.Layout / Subtitle.CustomPromptText 对齐。 */
export interface SubtitleSection {
  layout: '译文在上' | '原文在上' | '仅译文' | '仅原文'
  customPrompt: string
}

export type ConfigPatch = {
  [K in keyof AppConfig]?: Partial<AppConfig[K]>
}

/**
 * 设置服务负责的分区：AI / ASR / 目录（含数据根）。
 * AI / ASR / 目录由 Python 设置服务持有；外观、翻译、校准等未迁组仍走 config:get / config:set。
 */
export type SettingsTarget = 'ai' | 'asr'

/**
 * 密钥的只读视图：只回答「是否已配置」与固定掩码，永不携带明文。
 * 明文只在 `settings:patch` / `settings:test` 的入参里单向进入 Python，不回流渲染层。
 */
export interface SecretState {
  configured: boolean
  masked: string
}

/** /models 单条目收窄视图：context / efforts 缺省 = 端点未反馈该维度。 */
export interface AiDiscoveredModel {
  id: string
  contextWindow?: number
  efforts?: string[]
}

/**
 * 模型发现持久化快照（只读键 ai.discovered）：仅由主进程 ai:discover 写入，
 * settings:patch 不接受该键；source 明示能力来源（endpoint metadata / 内置启发兜底）。
 */
export interface AiDiscoveredRecord {
  model: string
  contextTokens: number
  efforts: string[]
  source: 'endpoint' | 'fallback'
  at: string
  models: AiDiscoveredModel[]
}

export interface AiDiscoverOptions {
  baseUrl?: string
  model?: string
}

export interface AiDiscoverResult {
  ok: boolean
  source: 'endpoint' | 'fallback'
  models: AiDiscoveredModel[]
  discovered?: AiDiscoveredRecord
  error?: string
}

/** AI 视图：密钥只给状态；secretConfigured / configured 为 Python 契约的附加只读位。 */
export type AiSettingsView = Omit<AiConfig, 'key'> & {
  key: SecretState
  secretConfigured?: boolean
  configured?: boolean
  /** 上下文窗口手动覆盖（tokens）；0 = 自动识别。 */
  contextTokens: number
  /** 最近一次模型发现快照；从未发现时为 null。 */
  discovered?: AiDiscoveredRecord | null
}

/**
 * ASR 视图；smartSplit / wordTimestamps 仍属未迁的 TS 配置，保留字段以兼容旧结构，
 * 设置页只读 Python 返回的 mode / baseUrl / key / model 等字段。
 */
export type AsrSettingsView = Omit<AsrConfig, 'key'> & {
  key: SecretState
  secretConfigured?: boolean
  ready?: boolean
  configured?: boolean
}

/** 目录视图：download / dataRoot 是设置页可编辑值，其余为 Python 只读状态位。 */
export type DirsSettingsView = DirConfig & {
  downloadConfigured?: boolean
  downloadDefault?: string
  downloadExists?: boolean
  downloadWritable?: boolean
  /** 生效中的下载目录（即使未显式配置也非空），供状态展示。 */
  downloadEffective?: string
}

/** 数据根只读状态：pending 非空表示仍需重启才完全生效。 */
export interface DataRootSettingsView {
  current: string
  pending: string
  isDefault: boolean
  source: string
  apply: 'restart'
  restartRequired: boolean
  writable: boolean
}

export interface SettingsServiceInfo {
  name: string
  version: string
  python: string
}

export interface SettingsCapabilities {
  ai: { configured: boolean; enabled: boolean }
  asr: { configured: boolean; ready: boolean }
  downloadDir: { exists: boolean; writable: boolean }
  dataRoot: { writable: boolean }
}

/** `settings:get` 返回的 Python 设置快照。 */
export interface SettingsSnapshot {
  dirs: DirsSettingsView
  ai: AiSettingsView
  asr: AsrSettingsView
  /** AI 校准六字段；Python 设置服务未提供时缺省（旧宿主兼容）。 */
  calib?: CalibSettingsView
  /** Python 数据根的完整状态；旧宿主可能没有。 */
  dataRoot?: DataRootSettingsView
  service?: SettingsServiceInfo
  capabilities?: SettingsCapabilities
  source: 'python'
  fetchedAt: string
}

/**
 * AI 补丁：key 是旧设置页字段名，secret 是 Python 契约字段名，二者等价；
 * secret 为空串表示保留原密钥，清除必须显式 clearSecret=true。
 */
export type AiSettingsPatch = Partial<AiConfig> & {
  secret?: string
  clearSecret?: boolean
  /** 上下文窗口手动覆盖（tokens）；0 = 自动识别。ai.discovered 只读，不可补丁。 */
  contextTokens?: number
}

/** ASR 补丁：protocol 同时接受界面标签与 Python 规范值，由主进程归一。 */
export type AsrSettingsPatch = Partial<AsrConfig> & {
  secret?: string
  clearSecret?: boolean
}

export interface DataRootPatch {
  path?: string
  migrate?: boolean
  reset?: boolean
}

/** 只允许写 Python 持有的分区；dirs.dataRoot 等价于 dataRoot.path。 */
export interface SettingsPatch {
  ai?: AiSettingsPatch
  asr?: AsrSettingsPatch
  dirs?: Partial<DirConfig>
  dataRoot?: DataRootPatch
  /** AI 校准六字段；不再经 config:set 写回。 */
  calib?: CalibSettingsPatch
}

export type SettingsSecretAction = 'kept' | 'updated' | 'cleared'

export interface DataRootOperation {
  path: string
  reset: boolean
  migrate: boolean
  detail: string
}

/**
 * 设置失败语义（渲染层按 code 决定提示方式，不解析错误文案）：
 * - python-*：Python 设置服务不可用 / 返回非法，绝不能当成保存成功；
 * - invalid-patch / empty-patch：补丁未通过本地校验，未调用 Python；
 * - python-rejected：Python 明确返回 ok=false（业务性失败，原文在 error）；
 * - test-failed：命令本身成功，但 Python 的 passed=false（测试未通过，不是保存成功）。
 */
export type SettingsErrorCode =
  | 'python-not-configured'
  | 'python-missing-entry'
  | 'python-spawn-failed'
  | 'python-timeout'
  | 'python-exit'
  | 'python-bad-json'
  | 'python-contract'
  | 'python-rejected'
  | 'invalid-patch'
  | 'invalid-target'
  | 'empty-patch'
  | 'test-failed'
  | 'unknown'

export interface SettingsGetResult {
  ok: boolean
  snapshot?: SettingsSnapshot
  error?: string
  code?: SettingsErrorCode
  /** Python 错误信封里的原始 code（如 unknown_field），便于排障。 */
  pythonCode?: string
  /** Python 错误信封里的字段路径（如 ai.baseUrl），便于界面定位。 */
  field?: string
}

export interface SettingsPatchResult {
  ok: boolean
  snapshot?: SettingsSnapshot
  /** 实际写入的配置路径（如 ai.textModel），密钥值不在列表里。 */
  changed?: string[]
  /** 数据根等重启生效字段；true 表示需重启程序。 */
  restartRequired?: boolean
  /** 密钥动作：kept / updated / cleared；不含密钥值。 */
  secretActions?: Partial<Record<SettingsTarget, SettingsSecretAction>>
  dataRootOperation?: DataRootOperation
  /** 保存已成功、但刷新快照失败时的如实提示。 */
  warning?: string
  error?: string
  code?: SettingsErrorCode
  pythonCode?: string
  field?: string
}

export interface SettingsTestOptions {
  target: SettingsTarget
  /** 可选草稿：用未保存的值测试；其中密钥只经 stdin 传给 Python。 */
  draft?: SettingsPatch
}

export interface SettingsTestResult {
  ok: boolean
  target: SettingsTarget | null
  message: string
  detail?: string
  latencyMs?: number
  /** Python 测试响应的密钥动作（provided / cleared / kept / none）。 */
  secretState?: 'provided' | 'cleared' | 'kept' | 'none'
  /** Python 实际用于测试的字段路径。 */
  fields?: string[]
  restartRequired?: boolean
  error?: string
  code?: SettingsErrorCode
  pythonCode?: string
  field?: string
}

export interface PickDirectoryOptions {
  title?: string
  defaultPath?: string
}

export interface PickDirectoryResult {
  ok: boolean
  canceled?: boolean
  path?: string
  error?: string
}

/** 媒体文件大类：pickMedia 覆盖视频 / 音频 / SRT 字幕。 */
export type MediaFileKind = 'video' | 'audio' | 'subtitle'

export interface PickMediaOptions {
  title?: string
  defaultPath?: string
  /** media（默认）= 视频/音频/字幕；image = 仅图片（界面背景用）；danmaku = 仅弹幕 JSON（.json/.jsonl）。 */
  kind?: 'media' | 'image' | 'danmaku'
}

/**
 * pickMedia 只回传选择结果。
 * 取消时只返回 `{ ok: true, canceled: true }`：不自动 probe、不写任何配置。
 */
export interface PickMediaResult {
  ok: boolean
  canceled?: boolean
  path?: string
  name?: string
  kind?: MediaFileKind
  error?: string
  code?: 'dialog-failed'
}

/** 另存为对话框过滤器：name 非空，extensions 不带前导点。 */
export interface PickSaveFileFilter {
  name: string
  extensions: string[]
}

/** dialog:pickSaveFile 入参：只显示系统另存为并回传路径，不写盘。 */
export interface PickSaveFileOptions {
  title?: string
  /** 必须是绝对路径；仅作为对话框初始位置/文件名。 */
  defaultPath?: string
  filters?: PickSaveFileFilter[]
}

/** dialog:pickSaveFile 出参；取消返回 `{ ok: true, canceled: true }`。 */
export interface PickSaveFileResult {
  ok: boolean
  canceled: boolean
  path?: string
  error?: string
}

/** status / info 两个只读 Python 服务共用的失败码（与设置服务同口径，不含设置专属码）。 */
export type PythonServiceErrorCode =
  | 'python-not-configured'
  | 'python-missing-entry'
  | 'python-spawn-failed'
  | 'python-timeout'
  | 'python-exit'
  | 'python-bad-json'
  | 'python-contract'
  | 'python-rejected'
  | 'unknown'

/** 工具在位性：detail 是 Python 原样返回的路径或缺失说明。 */
export interface StatusToolInfo {
  detail: string
  available: boolean
}

export interface StatusAsrInfo {
  mode: string
  baseUrl: string
  model: string
  ready: boolean
}

export interface StatusAiInfo {
  configured: boolean
  baseUrl: string
  model: string
  visionModel: string
  asr: StatusAsrInfo
}

/** Python registry.probe 的功能可用性结果（默认 find_spec，零副作用）。 */
export interface StatusFeatureInfo {
  id: string
  title: string
  available: boolean
  detail: string
}

/** `status:get` 的类型化快照；字段来自 Python `status --json`。 */
export interface StatusSnapshot {
  version: string
  appRoot: string
  dataRoot: string
  dataDir: string
  python: string
  toolsDir: string
  toolsFiles: string[]
  ffmpeg: StatusToolInfo
  ffprobe: StatusToolInfo
  ytDlp: StatusToolInfo
  deno: StatusToolInfo
  ai: StatusAiInfo
  features: StatusFeatureInfo[]
  /** features 不是数组时 Python 返回的错误说明。 */
  featuresError?: string
  /**
   * 可用性探针口径固定为 find_spec：
   * Python registry.probe 只查模块在位性，不 import、不联网、零副作用。
   */
  probe: 'find_spec'
}

export interface StatusGetResult {
  ok: boolean
  status?: StatusSnapshot
  error?: string
  code?: PythonServiceErrorCode
}

export interface MediaVideoStream {
  codec: string
  width: number | null
  height: number | null
  fps: number | null
}

export interface MediaAudioStream {
  codec: string
  channels: number | null
  sampleRate: number | null
}

/** `info:probe` 的媒体 / 字幕元信息（Python `info --json` 的类型化视图）。 */
export interface MediaInfo {
  path: string
  kind: MediaFileKind
  format: string
  durationSec: number | null
  sizeBytes: number | null
  video: MediaVideoStream | null
  audio: MediaAudioStream | null
  nStreams: number | null
  nCues: number | null
  timeSpan: string
  nTranslated: number | null
}

/** 路径校验失败码（均在启动 Python 之前返回）。 */
export type MediaProbeErrorCode =
  | PythonServiceErrorCode
  | 'invalid-path'
  | 'url-not-allowed'
  | 'file-not-found'
  | 'not-a-file'

export interface MediaProbeResult {
  ok: boolean
  info?: MediaInfo
  error?: string
  code?: MediaProbeErrorCode
}

/** 一条字幕（结构化模型，用于转录 / 翻译 / 编辑预览）。 */
export interface Cue {
  no: number
  startMs: number
  endMs: number
  start: string
  end: string
  lines: string[]
  text: string
  translated?: string
}

/** 可跨 IPC 的轻量字幕（不含 lines 冗余字段）。 */
export interface CueDto {
  no: number
  start: string
  end: string
  text: string
  translated?: string
}

export interface FileMeta {
  path: string
  name: string
  size: number
  duration: number
}

export interface CalibModeInfo {
  key: string
  flag: string
  name: string
  label: string
}

export interface FfmpegSelfCheck {
  ffmpeg: { cmd: string; ok: boolean; version: string }
  ffprobe: { cmd: string; ok: boolean }
}

export interface LogPayload {
  scope: LogScope
  text: string
  level: LogLevel
}

export interface ProgressPayload {
  scope: LogScope
  label: string
  pct: number
}

export interface CalibRow {
  no: number
  old: string
  new: string
  ref: string
}

/**
 * 校准片源模式键：就是引擎 `MODE_REGISTRY` 的键（`bi` / `wuwa-ko` / `endo-bi` …），
 * 执行时原样下发，由 Python 侧 `normalize_mode` 归一。可选目录见
 * `shared/calib-modes.ts`；这里不再写死联合类型，避免引擎加了模式而 TS 卡住。
 */
export type CalibMode = string

export interface CalibRunOptions {
  src: string
  out?: string
  mode?: CalibMode
  fixEn?: boolean
  report?: boolean
  statsOnly?: boolean
  ai?: boolean
  round?: number
}

/** 机械校准与 AI 复校共用的一套结果字段，避免渲染层做联合类型收窄。 */
export interface CalibRunResult {
  ok: boolean
  error?: string
  userError?: boolean
  mode?: string
  statsOnly?: boolean
  out?: string
  report?: string
  changes?: number
  hits?: Record<string, number>
  rows?: CalibRow[]
  seconds?: string
  round?: number
  scriptChanges?: number
  aiChanges?: number
  rejected?: number
}

export interface TranslateRunOptions {
  src: string
  out?: string
  options?: Partial<TranslateConfig>
  /** 批量入口：文件/文件夹绝对路径；有值即批量扫描。 */
  paths?: string[]
  /** 文件夹是否递归，默认 true。 */
  recursive?: boolean
}

export interface TranslateBatchItemResult {
  src: string
  out?: string
  ok: boolean
  total: number
  errors: number
  error?: string
  errorCode?: string
  skipped?: boolean
  reason?: string
}

export interface TranslateBatchInfo {
  /** 字幕候选总数（含 skipped）；succeeded + failed + skipped = totalFiles。 */
  totalFiles: number
  succeeded: number
  failed: number
  skipped: number
  /** 文件夹里跳过的非字幕/忽略项，不参与上面的加总。 */
  ignored?: number
  totalCues: number
  failedCues: number
  seconds: number
  items: TranslateBatchItemResult[]
}

export interface TranslateRunResult {
  ok: boolean
  error?: string
  /** 服务信封 error.code 的回填；队列据此熔断。 */
  errorCode?: string
  out?: string
  errors?: number
  total?: number
  cues?: CueDto[]
  /** 失败时可能已留下输出文件（半成品）；队列据此禁止自动重试。 */
  partialOutput?: boolean
  batch?: TranslateBatchInfo
}

export interface TranscribeRunOptions {
  files: string[]
  options?: Partial<AsrConfig>
  /** 落盘字幕格式：默认 srt；仅支持 srt / vtt（VTT 复用 SRT 渲染管线）。 */
  format?: 'srt' | 'vtt'
}

export interface TranscribeJob {
  name: string
  out?: string
  count?: number
  language?: string
  duration?: number
  error?: string
}

export interface TranscribeRunResult {
  ok: boolean
  jobs: TranscribeJob[]
  activeCues: CueDto[] | null
  activeName: string
  failed: number
  total: number
}

/** 内嵌字幕：视频 + 字幕 → 单个输出容器。 */
export interface ComposeRunOptions {
  video: string
  sub: string
  /** 可选独立音轨；非空时 Python 走 merge_pair，结果 mode=merge。 */
  audio?: string
  /** 不传由 Python 按容器推导（默认 .mp4；MKV 必须显式 .mkv）。 */
  out?: string
  container?: 'mp4' | 'mkv'
  videoCodec?: 'copy' | 'h264' | 'h265'
  audioCodec?: 'aac' | 'copy'
  /** mkv 是 Python 的独立软字幕封装模式（等价于 container=mkv + soft）。 */
  mode?: 'soft' | 'burn' | 'mkv'
  /**
   * 硬烧（mode=burn）的压缩配方。缺省 libx264 / crf 22 / preset medium ——
   * 与弹幕线 encode_burn 同一套「低码率、保清晰」的思路，不再用 crf 18
   * （那档会把已压过的源撑成 2~4 倍）。soft / mkv 下这些字段无效。
   */
  encoder?: 'libx264' | 'libx265' | 'nvenc'
  /** 质量档 0~51（NVENC 下当 CQ）；缺省 22。 */
  crf?: number
  /** 编码 preset；NVENC 用 p1~p7，其余用 x264/x265 档位名。 */
  preset?: string
  /** 目标码率 kbps；0 = 不封顶（纯 CRF / CQ）。 */
  bitrate?: number
  /** 10bit（仅 libx265 / nvenc）。 */
  tenBit?: boolean
  /**
   * 仅主进程消费：合成结束（含失败）后删除 `sub` 指向的临时字幕文件。
   * 编辑页硬字幕烧录会在合成前用当前字幕 + 当前样式实时渲染一份 `.ass`，靠它清理；
   * 仅当 `sub` 是绝对路径且扩展名为 `.ass` 时才生效，不会误删用户的 srt。
   */
  removeSubAfter?: boolean
}

export interface ComposeRunResult {
  ok: boolean
  error?: string
  code?: string
  out?: string
  mode?: string
  container?: string
  /** 失败但输出文件可能已落盘：调用方不得当成功，需清理/标记。 */
  partialOutput?: boolean
}

/* ------------------------------------------------------------------ *
 * 媒体服务（Round5）：download / merge / split（ADR §6.2 冻结 DTO，禁止增删字段）
 * ------------------------------------------------------------------ */

/** 媒体服务信封状态：partial 只出现在 merge / split（下载全失败 → failed）。 */
export type MediaStatus = 'ok' | 'partial' | 'failed' | 'timeout' | 'canceled'

export interface MediaServiceError {
  code: string
  message: string
  detail: string | null
  retryable: boolean
  partialOutput?: boolean
}

export interface DownloadFormatOption {
  formatId: string
  height: number
  fps: number | null
  filesize: number | null
  filesizeApprox: number | null
  ext: string | null
  vcodec: string | null
  acodec: string | null
}

export interface DownloadStartOptions {
  jobId: string
  url: string
  formatId?: string | null
  height?: number | null
  dir?: string | null
  withSubs?: boolean
  /** true=同时下载直播聊天弹幕 JSON（YouTube live_chat 回放）。缺省 false。 */
  withDanmaku?: boolean
  timeoutMs?: number
}

export interface DownloadCancelOptions {
  jobId: string
  waitMs?: number
  timeoutMs?: number
}

/** download-pause / download-resume 的跨进程控制参数。 */
export interface DownloadControlOptions {
  jobId: string
  waitMs?: number
  timeoutMs?: number
}

export type DownloadControlState =
  | 'queued'
  | 'paused'
  | 'pausing'
  | 'running'
  | 'resuming'
  | 'cancelling'
  | 'cancelled'
  | 'completed'
  | 'failed'
  | 'not-running'

export type DownloadControlResult =
  | {
      ok: true
      jobId: string
      accepted: boolean
      state: DownloadControlState
      error: null
    }
  | {
      ok: false
      status: 'failed' | 'timeout'
      jobId: string
      error: MediaServiceError
    }

export interface MergeRunOptions {
  mode: 'auto' | 'manual'
  inputDir?: string | null
  pairs?: MergePairDto[]
  selection?: string[]
  outDir?: string | null
  assMode?: 'burn' | 'mkv' | 'ignore'
  force?: boolean
  timeoutMs?: number
}

export interface SplitRunOptions {
  file: string
  points?: string | null
  durations?: string | null
  mode?: 'copy' | 'auto' | 'encode'
  verify?: 'quick' | 'full'
  out?: string | null
  timeoutMs?: number
  /** 统一 JobManager 的 jobId：Python 回退据此轮询 cancel.request 控制文件取消。 */
  jobId?: string
}

export type DownloadProbeResult =
  | { ok: true; title: string; durationSec: number | null; webpageUrl: string | null; formats: DownloadFormatOption[]; recommendedFormatId: string; error: null }
  | { ok: false; status: 'failed' | 'timeout'; error: MediaServiceError }

export type DownloadRunResult =
  | { ok: true; status: 'ok'; jobId: string; title: string; durationSec: number | null; dir: string; video: string; nFiles: number; error: null }
  | { ok: false; status: 'failed' | 'timeout' | 'canceled'; jobId: string; error: MediaServiceError }

export type DownloadCancelState = 'cancelled' | 'cancelling' | 'completed' | 'failed' | 'not-running'

export type DownloadCancelResult =
  | { ok: true; jobId: string; accepted: boolean; state: DownloadCancelState; error: null }
  | { ok: false; status: 'failed' | 'timeout'; jobId: string; error: MediaServiceError }

export interface MergePairDto {
  video: string
  audio: string
  subtitle?: string | null
  subtitleType?: 'srt' | 'ass' | null
  audioType?: 'auto' | 'm4a' | 'weba'
}

export interface MergeItemDto {
  video: string
  audio: string
  subtitle: string | null
  subtitleType: 'srt' | 'ass' | null
  output: string | null
  ok: boolean
  mode: 'copy' | 'reencode' | 'mkv' | 'burn' | 'none'
  durationSec: number | null
  size: number | null
  error: string | null
}

export interface MergeResultDto {
  mode: 'auto' | 'manual'
  outDir: string
  okCount: number
  failCount: number
  items: MergeItemDto[]
  warnings: string[]
}

export type MergeRunResult =
  | { ok: true; status: 'ok'; result: MergeResultDto; error: null }
  | { ok: false; status: 'partial'; result: MergeResultDto; error: MediaServiceError }
  | { ok: false; status: 'failed' | 'timeout'; result: null; error: MediaServiceError }

/** 合并配对预览：单条媒体的 ffprobe 摘要（探测失败时字段为 null，绝不臆造）。 */
export interface MergePreviewMediaDto {
  path: string
  exists: boolean
  probeOk: boolean
  /** 是否包含对应类型的流（视频轨 / 音频轨）。 */
  hasStream: boolean
  durationSec: number | null
  codec: string | null
  bitrateKbps: number | null
  sizeBytes: number | null
}

export type MergePreviewItemStatus = 'ready' | 'warn' | 'blocked'

export interface MergePreviewItemDto {
  index: number
  base: string
  video: MergePreviewMediaDto
  audio: MergePreviewMediaDto
  audioType: 'm4a' | 'weba'
  matchType: 'perfect' | 'duration' | 'name_only' | 'manual'
  durationDiffSec: number | null
  subtitle: string | null
  subtitleType: 'srt' | 'ass' | null
  subtitleMode: 'soft' | 'burn' | 'mkv' | 'none'
  output: string | null
  outputMode: 'copy' | 'reencode' | 'burn' | 'mkv' | 'none'
  status: MergePreviewItemStatus
  warnings: string[]
  blockedReasons: string[]
}

export interface MergePreviewSummaryDto {
  total: number
  /** 可执行 = total - blocked（含 ready 与 warn）。 */
  executable: number
  ready: number
  warn: number
  blocked: number
  /** force=false 时被跳过的仅同名配对数量。 */
  skipped: number
  unpairedVideos: number
  unpairedAudios: number
  estimatedDurationSec: number
  warnings: string[]
}

export interface MergePreviewDto {
  mode: 'auto' | 'manual'
  outDir: string
  items: MergePreviewItemDto[]
  summary: MergePreviewSummaryDto
}

export type MergePreviewResult =
  | { ok: true; status: 'ok'; result: MergePreviewDto; error: null }
  | { ok: false; status: 'failed' | 'timeout'; result: null; error: MediaServiceError }

export interface SplitOutputDto {
  index: number
  path: string
  mode: 'copy' | 'encode'
  seconds: number
  size: number
  verified: true
}

export interface SplitFailureDto {
  index: number
  start: number
  end: number
  error: string
}

export interface SplitResultDto {
  source: string
  outDir: string
  plannedSegments: number
  segments: number
  outputs: SplitOutputDto[]
  warnings: string[]
  failed: SplitFailureDto[]
}

export type SplitRunResult =
  | { ok: true; status: 'ok'; result: SplitResultDto; error: null }
  | { ok: false; status: 'partial'; result: SplitResultDto; error: MediaServiceError }
  | { ok: false; status: 'canceled'; result: SplitResultDto | null; error: MediaServiceError }
  | { ok: false; status: 'failed' | 'timeout'; result: null; error: MediaServiceError }

/* ------------------------------------------------------------------ *
 * 编辑服务（Round7）：ADR-0003 §6 冻结的编辑域 DTO
 * （逐字对齐 contracts/editor-service.schema.json，禁止增删字段）。
 * int 毫秒；与字幕积木 CueDto（timecode 字符串）不混用。
 * ------------------------------------------------------------------ */

/** 编辑域 cue：int 毫秒，内部换行 LF，不含序号（dump 时重编号）。endMs 允许 0 / 等于 / 小于 startMs（零长 / 倒挂合法，clamp-zero 原语专修）；speaker 空串 = 无归属（wire 缺省由服务归一为 ''）。 */
export interface EditorCue {
  startMs: number
  endMs: number
  text: string
  speaker: string
}

/** editor.load 返回的源文件字节形态（BOM / 换行 / 编码 / 宽松解析跳过行数）。 */
export interface EditorMeta {
  encoding: string
  newline: '\r\n' | '\n'
  hasBom: boolean
  path: string
  skippedLines: number
}

/** editor.save 入参携带的字节形态（仅 newline / hasBom；export-ass 恒 UTF-8+LF，忽略本字段）。 */
export interface EditorSaveMeta {
  newline: '\r\n' | '\n'
  hasBom: boolean
}

/** 字幕样式：引擎 ASS_DEFAULT_STYLE 21 键逐字（subtitle_editor_core.py:599）；颜色 #RRGGBB；pos_x/pos_y 可空（两者都有值覆盖 alignment+margin 定位，任一空走对齐规则）。 */
export interface AssStyle {
  font: string
  size: number
  color: string
  outline_color: string
  outline: number
  shadow: number
  bold: boolean
  italic: boolean
  underline: boolean
  strikeout: boolean
  /** ASS 小键盘布局对齐（1-9，2=底部居中）。 */
  alignment: number
  margin_v: number
  margin_l: number
  margin_r: number
  scale_x: number
  scale_y: number
  spacing: number
  /** ASS BorderStyle：1=描边+阴影，3=不透明底框。 */
  border_style: number
  back_color: string
  pos_x: number | null
  pos_y: number | null
}

/**
 * 字幕样式预设（字幕编辑「轨道样式」下拉的数据源）。
 * 只携带外观字段：字体/字号/边距/对齐保持用户当前值，套用时按 patch 合并。
 */
export interface StylePreset {
  id: string
  name: string
  nameEn?: string
  category: 'none' | 'outline' | 'background_box' | 'drop_shadow'
  /** 仅含 color / outline_color / outline / shadow / border_style / back_color 等外观键。 */
  style: Partial<AssStyle>
  /** 来源数据包名（zip 文件名）。 */
  source: string
  /** 该预设无法在 ASS 中表达的属性（圆角、模糊等），导入时记录。 */
  notes?: string[]
  /**
   * 像素基准字号（同源 V2 包 = 60）：`style` 里的 outline / shadow 是这一字号下
   * 的实测值，套用到别的字号时按 `当前字号 / basisSize` 等比换算。
   * 老数据包/ASS 导入没有该字段，按绝对像素直接套用。
   */
  basisSize?: number
}

/** 数据包附带字体（已复制进库；`family` 来自字体 name 表，ASS Fontname 用它）。 */
export interface StylePresetFont {
  file: string
  family: string
  fullName: string
}

/** edit:presets.list 结果。 */
export interface StylePresetsListResult {
  ok: boolean
  presets: StylePreset[]
  /** 数据包内附带的字体（已复制进库，UI 可提示）。 */
  fonts: StylePresetFont[]
  /** 预设库目录（排查用）。 */
  dir: string
  error?: string
}

/** edit:presets.import 结果。 */
export interface StylePresetsImportResult {
  ok: boolean
  canceled?: boolean
  imported: number
  skipped: number
  warnings: string[]
  presets: StylePreset[]
  error?: string
}

/** edit:presets.remove 结果。 */
export interface StylePresetsRemoveResult {
  ok: boolean
  presets: StylePreset[]
  error?: string
}

/** 编辑档统计。 */
export interface EditorStats {
  nCues: number
  totalChars: number
  overlaps: number
  tooShort: number
}

/**
 * editor.transform 的 action 判别联合（12 种，type 判别，映射引擎 subtitle_editor_core 原语）。
 * label 由服务返回（对齐 Qt 撤销标签表）；空选中 / 无重叠等业务空转 = 成功 changed:false + 提示文案入 label（nothing-to-do 不是错误码）。
 */
export type EditorTransformAction =
  | { type: 'shift'; indices: number[]; deltaMs: number; keepOrder?: boolean }
  | { type: 'shift-all'; deltaMs: number }
  | { type: 'set-boundary'; index: number; which: 'start' | 'end'; ms: number }
  | { type: 'split'; index: number; atMs: number; minDurMs?: number }
  | { type: 'merge'; indices: number[]; sep?: string }
  | { type: 'delete'; indices: number[] }
  | { type: 'insert'; atMs: number; durationMs?: number; text?: string }
  | { type: 'fix-overlaps'; gapMs?: number }
  | { type: 'clamp-zero' }
  | { type: 'renumber' }
  | { type: 'stats' }
  | { type: 'render-ass'; style: AssStyle; playRes?: [number, number] }

/** editor.transform 附加产物（按 action 取用）：insert→index；fix-overlaps/clamp-zero/renumber→fixed；stats→stats；render-ass→ass。 */
export interface EditorTransformExtra {
  index?: number
  fixed?: number
  stats?: EditorStats
  ass?: string
}

/** editor.load 成功载荷（style 读 subtitle_style.json，缺省 ASS_DEFAULT_STYLE）。 */
export interface EditorLoadPayload {
  cues: EditorCue[]
  meta: EditorMeta
  style: AssStyle
  stats: EditorStats
}

/** editor.save 产出的单个文件（export-srt + speakerMode=split 时多文件）。 */
export interface EditorSaveFileEntry {
  path: string
  bytes: number
  nCues: number
}

/** 编辑服务错误：新增码 load-failed / save-failed / invalid-cues / boundary-too-short / waveform-failed；复用码同 media-service。nothing-to-do 与 no-audio 均不是错误码。 */
export interface EditorServiceError {
  code:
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
  message: string
  detail?: string | null
  retryable: boolean
}

/** edit:load 结果：编辑 op 无 partial（要么全成要么报错回滚）。通道入参为原始 file 字符串（ADR-0003 §7：args=[file]，非 options 对象）。 */
export type EditorLoadResult =
  | ({ ok: true; status: 'ok' } & EditorLoadPayload & { error: null })
  | { ok: false; status: 'failed' | 'timeout'; error: EditorServiceError }

export interface EditorSaveOptions {
  /** 目标文件绝对路径；export-srt + speakerMode=split 时为输出目录。 */
  file: string
  cues: EditorCue[]
  meta: EditorSaveMeta
  mode: 'save' | 'export-srt' | 'export-ass'
  speakerMode?: 'merged' | 'split'
  style?: AssStyle
  persistStyle?: boolean
}

/** edit:save 结果；.bak 首次覆盖才留（已有同名 .bak 时 bakCreated=false）。 */
export type EditorSaveResult =
  | { ok: true; status: 'ok'; files: EditorSaveFileEntry[]; bakCreated: boolean; error: null }
  | { ok: false; status: 'failed' | 'timeout'; error: EditorServiceError }

export interface EditorTransformOptions {
  cues: EditorCue[]
  action: EditorTransformAction
}

/** edit:transform 结果：cues 为权威变换后的整档 cue（TS 直接替换交互态）；changed=false 不压撤销栈。 */
export type EditorTransformResult =
  | {
      ok: true
      status: 'ok'
      cues: EditorCue[]
      changed: boolean
      label: string
      extra?: EditorTransformExtra
      error: null
    }
  | { ok: false; status: 'failed' | 'timeout'; error: EditorServiceError }

export interface EditorWaveformOptions {
  file: string
  /** 每秒峰值数，缺省 200pps（D9）。 */
  peaksPerSec?: number
}

/** edit:waveform 结果：无音轨不是错误 → 成功 hasAudio:false + peaks:[] + sampleCount:0（no-audio 不是错误码）。 */
export type EditorWaveformResult =
  | {
      ok: true
      status: 'ok'
      peaks: number[]
      durationSec: number
      hasAudio: boolean
      sampleCount: number
      error: null
    }
  | { ok: false; status: 'failed' | 'timeout'; error: EditorServiceError }

export interface PickSrtOptions {
  title?: string
  withCues?: boolean
  /** 对话框默认文件名 / 路径；旧渲染层已按此调用。 */
  defaultPath?: string
  /**
   * 已知路径（拖拽 / 首页带入）：直接读取该文件，不弹选择框。
   * 省略时才走系统对话框；路径不存在按失败返回，不静默改成弹框。
   */
  path?: string
}

export interface PickSrtResult {
  ok: boolean
  canceled?: boolean
  path?: string
  name?: string
  cues?: CueDto[]
  error?: string
}

export interface SaveSrtOptions {
  title?: string
  suggestedName?: string
  cues?: CueDto[]
  mode?: 'source' | 'translated' | 'bilingual'
  /** 导出格式（保存▾）：srt / ass / vtt / json / txt；缺省 srt。 */
  format?: 'srt' | 'ass' | 'vtt' | 'json' | 'txt'
  /** 排布（译文在上 / 原文在上 / 仅译文 / 仅原文）；缺省「译文在上」。 */
  layout?: '译文在上' | '原文在上' | '仅译文' | '仅原文'
  /** 源字幕路径：保存框默认落在它所在目录（目录存在时），避免系统「上次目录」失效。 */
  sourcePath?: string
  /** 直写目标（渲染层算好）：给了就不再弹系统保存框，同名自动加 (2)。 */
  path?: string
}

export interface SaveSrtResult {
  ok: boolean
  canceled?: boolean
  path?: string
  error?: string
}

/** 旧渲染层使用的媒体文件别名（与 FileMeta 同形）。 */
export type FileInfo = FileMeta

export interface WriteSrtOptions {
  path: string
  cues: CueDto[]
  mode?: 'source' | 'translated' | 'bilingual'
}

export interface WriteSrtResult {
  ok: boolean
  path?: string
  error?: string
}

/** 字幕发布总结：10 段时间轴 + 10 个标签 + 中文标题（B 站投稿物料）。 */
export interface SubtitleSummaryChapterView {
  /** 起点，HH:MM:SS */
  start: string
  /** 分段标题，≤16 字 */
  label: string
}

export interface SubtitleSummaryView {
  /** 中文标题（【游戏名】…【主播名】） */
  title: string
  tags: string[]
  chapters: SubtitleSummaryChapterView[]
  sourcePath: string
  cueCount: number
  durationSec: number
  /** 落盘的 Markdown 路径（与源字幕同目录：<原名>.总结.md） */
  path: string
  generatedAt: string
  /** 规则未完全满足时的如实提示（不阻断展示） */
  warnings: string[]
}

export interface SubtitleSummaryRunOptions {
  /** 源字幕 .srt 路径 */
  path: string
}

export interface SubtitleSummaryRunResult {
  ok: boolean
  summary?: SubtitleSummaryView
  error?: string
}

/** 声纹（主播声纹）面板状态：模板名 / 启用名单 / 筛选开关与策略 / 数据目录。 */
export interface VoiceprintStatus {
  templates: string[]
  selection: string[]
  autoFilter: boolean
  filterMode: 'precision' | 'recall'
  dir: string
}

/**
 * 声纹操作（transcribe 功能持有）：查询 / 改启用名单 / 改筛选开关 /
 * 录入（复用 Python 声纹引擎，向量推理不重写）/ 删除。
 */
export type VoiceprintAction =
  | { action: 'status' }
  | { action: 'select'; names: string[] }
  | { action: 'autoFilter'; enabled: boolean }
  | { action: 'enroll'; src: string; auto?: boolean; start?: number; duration?: number; name?: string; append?: boolean }
  | { action: 'delete'; name: string }

export interface VoiceprintCallResult {
  ok: boolean
  status?: VoiceprintStatus
  enrolledName?: string
  error?: string
  detail?: string
}

/** preload 通过 contextBridge 暴露给渲染层的白名单能力。 */
export interface SubtitleApi {
  configGet(): Promise<AppConfig>
  configSet(patch: ConfigPatch): Promise<AppConfig>

  settingsGet(): Promise<SettingsGetResult>
  settingsPatch(patch: SettingsPatch): Promise<SettingsPatchResult>
  settingsTest(options: SettingsTestOptions): Promise<SettingsTestResult>
  pickDirectory(options?: PickDirectoryOptions): Promise<PickDirectoryResult>
  /** ZCode 化：模型列表 / 上下文 / 思考档位自动识别（主进程出网，密钥不回流）。 */
  aiDiscover(options?: AiDiscoverOptions): Promise<AiDiscoverResult>

  /** 跨功能只读 / 壳层服务：不绑定首页，也不触碰设置。 */
  statusGet(): Promise<StatusGetResult>
  infoProbe(path: string): Promise<MediaProbeResult>
  pickMedia(options?: PickMediaOptions): Promise<PickMediaResult>
  /** 原生另存为对话框：仅返回绝对路径，不写盘；取消返回 canceled。 */
  pickSaveFile(options?: PickSaveFileOptions): Promise<PickSaveFileResult>

  ffmpegCheck(): Promise<FfmpegSelfCheck>
  calibModes(): Promise<CalibModeInfo[]>
  pickVideos(): Promise<{ ok: boolean; files: FileMeta[] }>
  probe(paths: string[]): Promise<{ ok: boolean; files: FileMeta[] }>
  pickSrt(opts?: PickSrtOptions): Promise<PickSrtResult>
  saveSrt(opts?: SaveSrtOptions): Promise<SaveSrtResult>
  writeSrt(opts: WriteSrtOptions): Promise<WriteSrtResult>
  /** 发布总结：读源字幕 → AI 生成 10 段时间轴 / 10 个标签 / 中文标题，并落盘 .总结.md。 */
  summaryRun(opts: SubtitleSummaryRunOptions): Promise<SubtitleSummaryRunResult>
  calibRun(opts: CalibRunOptions): Promise<CalibRunResult>
  translateRun(opts: TranslateRunOptions): Promise<TranslateRunResult>
  transcribeRun(opts: TranscribeRunOptions): Promise<TranscribeRunResult>
  composeRun(opts: ComposeRunOptions): Promise<ComposeRunResult>
  /** 字幕样式预设库（字幕编辑「轨道样式」）：列表 / 导入 zip / 删除。可选，宿主未接时 UI 降级。 */
  editPresetsList?(): Promise<StylePresetsListResult>
  editPresetsImport?(): Promise<StylePresetsImportResult>
  editPresetsRemove?(id: string): Promise<StylePresetsRemoveResult>
  /** 声纹面板：查询 / 名单 / 开关 / 录入 / 删除（录入复用 Python 声纹引擎）。 */
  voiceprintCall(request: VoiceprintAction): Promise<VoiceprintCallResult>
  onLog(cb: (payload: LogPayload) => void): () => void
  onProgress(cb: (payload: ProgressPayload) => void): () => void
}

/**
 * 媒体服务（Round5）：画质探测 / 下载 / 取消 / 合并 / 切片。
 * `download:start` 的 Promise 只在任务终态 resolve；运行期通过
 * `subtitle:progress`（scope=download）更新 UI，取消可并发调用（ADR §6.3）。
 */
export interface MediaApi {
  downloadProbe(url: string): Promise<DownloadProbeResult>
  downloadStart(options: DownloadStartOptions): Promise<DownloadRunResult>
  downloadCancel(options: DownloadCancelOptions): Promise<DownloadCancelResult>
  mergeRun(options: MergeRunOptions): Promise<MergeRunResult>
  /** 只读配对预览：ffprobe 有界并发，不创建目录、不写文件、不 spawn ffmpeg。 */
  mergePreview(options: MergeRunOptions): Promise<MergePreviewResult>
  splitRun(options: SplitRunOptions): Promise<SplitRunResult>
}

/**
 * 编辑服务（Round7）：编辑档加载 / 保存导出 / 权威变换 / 波形。
 * 事件复用 subtitle:log / subtitle:progress（scope=edit，ADR D11），故无独立订阅方法。
 */
export interface EditorApi {
  editLoad(file: string): Promise<EditorLoadResult>
  editSave(options: EditorSaveOptions): Promise<EditorSaveResult>
  editTransform(options: EditorTransformOptions): Promise<EditorTransformResult>
  editWaveform(options: EditorWaveformOptions): Promise<EditorWaveformResult>
}

export type SnapZone =
  | 'left'
  | 'right'
  | 'left-wide'
  | 'right-wide'
  | 'third-left'
  | 'third-center'
  | 'third-right'

export interface WinControlsApi {
  minimize(): void
  toggleMaximize(): void
  close(): void
  /** Windows：把当前拖动交给系统移动循环（保留 Aero Snap / 贴边毛玻璃预览）。 */
  startSystemMove(): void
  /** 按贴靠区域把窗口贴到当前屏幕的工作区。 */
  snapTo(zone: SnapZone): void
  onMaximizedChange(cb: (maximized: boolean) => void): () => void
}

/* ------------------------------------------------------------------ *
 * 播放器（Round7 / I5 Phase 3；ADR-0003 §10.3 / §10.5 冻结）
 * ------------------------------------------------------------------ */

/** 播放器命令失败的错误码（daemon 未就绪 / 请求超时 / daemon 拒绝 op 等）。 */
export type PlayerServiceErrorCode =
  | 'invalid-request'
  | 'not-configured'
  | 'spawn-failed'
  | 'daemon-down'
  | 'timeout'
  | 'internal'

/** 播放器服务错误（与 EditorServiceError 同形：code + 可读 message + detail + retryable）。 */
export interface PlayerServiceError {
  code: PlayerServiceErrorCode
  message: string
  detail: string | null
  retryable: boolean
}

/**
 * player:command 动作联合（ADR §10.3 ops 逐字）：
 * load {file} / play / pause / seek {ms, exact?} / step {n} / speed {rate} / close。
 * 音量、info、截图等不在冻结集内的能力一律不扩。
 *
 * `sub`（v1.15.10 扩）：预览字幕。视频是 libmpv 的 WS_CHILD 原生子窗，
 * 与 Chromium 合成平面同父同级，DOM 覆盖层永远被它盖住——字幕只能交给
 * mpv 的 libass 画。载荷是 cues + style（daemon 侧调 render_ass 渲染，
 * 与导出/烧录同一份实现），空 cues = 摘轨。
 */
export type PlayerCommandAction =
  | { action: 'load'; file: string }
  | { action: 'play' }
  | { action: 'pause' }
  | { action: 'seek'; ms: number; exact?: boolean }
  | { action: 'step'; n: number }
  | { action: 'speed'; rate: number }
  | { action: 'close' }
  | { action: 'sub'; cues: EditorCue[]; style: AssStyle | null }

/**
 * player:command 结果：无 partial（命令要么受理要么失败）；
 * timeout 可重试；daemon 未配置 / 启动失败不重试。
 */
export type PlayerCommandResult =
  | { ok: true; status: 'ok'; error: null }
  | { ok: false; status: 'failed' | 'timeout'; error: PlayerServiceError }

/** 播放器命令 API：经 preload 白名单通道 player:command（计入 30 通道契约）。 */
export interface PlayerApi {
  playerCommand(command: PlayerCommandAction): Promise<PlayerCommandResult>
}

/**
 * 播放器独立平面 API（照 WinControlsApi 口径，exposeInMainWorld('playerControls')）：
 * rect 为单向 send（几何同步），onPlayerState 订阅 player:state 节流事件。
 */
export interface PlayerControlsApi {
  playerRect(rect: PlayerRectPayload): void
  onPlayerState(cb: (payload: PlayerStatePayload) => void): () => void
  /**
   * 视频区鼠标动作（mpv 子窗捕获后由主进程转发）。返回取消订阅函数。
   * 宿主未接这条通道时页面降级为「视频区不可交互」，不伪造点击。
   */
  onPlayerPointer?(cb: (payload: PlayerPointerPayload) => void): () => void
  /**
   * 视频区原生拖放（mpv 子窗 WM_DROPFILES → 主进程 → 渲染层）：文件路径列表。
   * 拖到视频画面松手时 DOM 收不到 drop，这条路保证仍能导入视频 / 字幕 / 弹幕 JSON。
   */
  onPlayerDrop?(cb: (payload: PlayerDropPayload) => void): () => void
}

/* ------------------------------------------------------------------ *
 * 视频库（Round8 A-2）：library.scan / library.thumbs / shell.open
 * 信封与 contracts/library-service.schema.json 逐字对齐；scan / thumbs 走
 * 无 Qt Python sidecar，shell.open 由主进程 Electron shell 直出，不过 Python。
 * ------------------------------------------------------------------ */

/** 视频库服务错误码（schema ServiceError.code 枚举）。 */
export type LibraryErrorCode =
  | 'invalid-request'
  | 'dir-not-found'
  | 'tool-missing'
  | 'scan-error'
  | 'thumb-failed'
  | 'engine-error'
  | 'timeout'
  | 'canceled'
  | 'internal'

/** 视频库服务错误（与 EditorServiceError / PlayerServiceError 同形）。 */
export interface LibraryServiceError {
  code: LibraryErrorCode
  message: string
  detail: string | null
  retryable: boolean
}

/** scan 返回的单个视频条目（schema VideoItem）。 */
export interface LibraryVideoItem {
  /** 绝对路径。 */
  path: string
  /** 混合口径：根目录 basename / 子目录相对路径。 */
  name: string
  /** 字节整数；stat 失败为 0。 */
  size: number
  /** ffprobe 时长秒；探测失败为 0（不是 null）。 */
  durationSec: number
  /** 缩略图缓存绝对路径。 */
  thumbPath: string
  /** 缓存文件是否已存在（存在即命中，不校验大小/可解码）。 */
  thumbExists: boolean
}

export type LibraryScanResult =
  | {
      ok: true
      status: 'ok'
      error: null
      result: { videos: LibraryVideoItem[]; count: number; totalBytes: number }
    }
  | { ok: false; status: 'failed' | 'timeout'; error: LibraryServiceError }

/** thumbs 返回的单个缩略图条目（schema ThumbItem）。 */
export interface LibraryThumbItem {
  path: string
  thumbPath: string
  ok: boolean
  error: string | null
  /**
   * TS 适配层附加（Python 信封不含此字段）：缓存图读取成功后的 data URL，
   * 供渲染层 <img> 直接解码；读取失败为 null，页面走渐变占位。
   */
  dataUrl?: string | null
}

export type LibraryThumbsResult =
  | { ok: true; status: 'ok'; error: null; result: { items: LibraryThumbItem[] } }
  | { ok: false; status: 'failed' | 'timeout'; error: LibraryServiceError }

/** shell.open 入参：reveal=true 资源管理器定位，false 系统默认程序打开。 */
export interface LibraryOpenRequest {
  path: string
  reveal?: boolean
}

export type LibraryOpenResult =
  | { ok: true; reveal: boolean }
  | { ok: false; error: { code: string; message: string } }

/** 视频库 API：经 preload 白名单通道 library:scan / library:thumbs / shell:open。 */
export interface LibraryApi {
  libraryScan(folder: string): Promise<LibraryScanResult>
  libraryThumbs(paths: string[]): Promise<LibraryThumbsResult>
  shellOpen(request: LibraryOpenRequest): Promise<LibraryOpenResult>
}

/* ------------------------------------------------------------------ *
 * 流水线（Round8 B-2）：pipeline.command 业务通道（34 通道契约）；
 * pipeline:state / pipeline:log 为独立事件平面（同 player:state 口径，不计业务通道）。
 * 信封与 contracts/pipeline-service.schema.json 逐字对齐；10 个 op（2026-12-08 增 cancel），不补 setAiCalib。
 * ------------------------------------------------------------------ */

/** 8 个阶段 key（schema StageState.key 枚举）。 */
export type PipelineStageKey =
  | 'download'
  | 'merge'
  | 'transcribe'
  | 'translate'
  | 'calib1'
  | 'calib2'
  | 'publish'
  | 'package'

/** 七态视觉：WAITING/READY/RUNNING/DONE/FAILED/SKIPPED/CANCELLED。 */
export type PipelineStageState = 'waiting' | 'ready' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled'

export type PipelineJobKind = 'link' | 'watch' | 'video' | 'audio' | 'subtitle'

/** 单个阶段条目（schema StageState）。 */
export interface PipelineStage {
  key: PipelineStageKey
  label: string
  state: PipelineStageState
  error: string
  reason: string
  out: string
}

/** 单个任务条目（schema PipelineJob）。 */
export interface PipelineJob {
  id: string
  name: string
  kind: PipelineJobKind
  status: PipelineStageState
  /** 人类可读状态文本（与 Qt status_text 同口径；旧 daemon 可能缺失）。 */
  statusText?: string
  video: string
  dir: string
  url: string
  /** 显式文件/文件夹接管的源路径；链接与 watch 任务为空。 */
  sourcePath?: string
  sourceRoot?: string
  skipPackage?: boolean
  /** 下载进度 0–100（校准链不写该字段，恒 0；块进度看 chunkDone/chunkTotal）。 */
  progress: number
  /** 校准块已完成数（来自 run.events.jsonl 的 COMMIT 事件；非校准任务为 0）。 */
  chunkDone?: number
  /** 校准块总数（来自 run.events.jsonl 的 PLAN 事件；非校准任务为 0）。 */
  chunkTotal?: number
  stages: PipelineStage[]
}

/** 全量状态快照（schema StatusResult）。 */
export interface PipelineStatus {
  auto: boolean
  workers: number
  /** ASR 与校准任务级并发上限；旧 daemon 可缺省。 */
  asrWorkers?: number
  calibWorkers?: number
  /** 独立阶段池上限；旧 daemon 可缺省。 */
  downloadWorkers?: number
  publishWorkers?: number
  outputWorkers?: number
  /** 在跑槽位键 "<jobId>:<stageKey>"。 */
  running: string[]
  jobs: PipelineJob[]
  /** 真实下载根目录（daemon 提供；旧 daemon 可能缺失）。 */
  downloadDir?: string
}

/** 流水线服务错误码（schema ServiceError.code 枚举，不多不少）。 */
export type PipelineErrorCode =
  | 'invalid-request'
  | 'invalid-url'
  | 'job-not-found'
  | 'workers-out-of-range'
  | 'engine-error'
  | 'refuse-prod-state'
  | 'already-running'
  | 'timeout'
  | 'canceled'
  | 'internal'

/** 流水线服务错误（与 LibraryServiceError 同形）。 */
export interface PipelineServiceError {
  code: PipelineErrorCode
  message: string
  detail: string | null
  retryable: boolean
}

/** 14 个 op（点分名对齐 schema；含多类型输入与独立并发配置）。 */
export type PipelineOp =
  | 'pipeline.start'
  | 'pipeline.status'
  | 'pipeline.addLink'
  | 'pipeline.addInput'
  | 'pipeline.addText'
  | 'pipeline.retry'
  | 'pipeline.cancel'
  | 'pipeline.clear'
  | 'pipeline.scan'
  | 'pipeline.setAuto'
  | 'pipeline.setWorkers'
  | 'pipeline.setAsrWorkers'
  | 'pipeline.setCalibWorkers'
  | 'pipeline.setDownloadWorkers'
  | 'pipeline.setPublishWorkers'
  | 'pipeline.setOutputWorkers'
  | 'pipeline.quit'

/** pipeline:command 动作联合；params 形状对齐 schema 各 Request。 */
export type PipelineCommandAction =
  | { op: 'pipeline.start'; params?: { igniteExisting?: boolean } }
  | { op: 'pipeline.status' }
  | { op: 'pipeline.addLink'; params: { url: string } }
  | { op: 'pipeline.addInput'; params: { paths: string[] } }
  | { op: 'pipeline.addText'; params: { text: string } }
  | { op: 'pipeline.retry'; params: { jobId: string; stage?: string | null } }
  | { op: 'pipeline.cancel'; params: { jobId: string } }
  | { op: 'pipeline.clear' }
  | { op: 'pipeline.scan' }
  | { op: 'pipeline.setAuto'; params: { flag: boolean } }
  | { op: 'pipeline.setWorkers'; params: { workers: number } }
  | { op: 'pipeline.setAsrWorkers'; params: { workers: number } }
  | { op: 'pipeline.setCalibWorkers'; params: { workers: number } }
  | { op: 'pipeline.setDownloadWorkers'; params: { workers: number } }
  | { op: 'pipeline.setPublishWorkers'; params: { workers: number } }
  | { op: 'pipeline.setOutputWorkers'; params: { workers: number } }
  | { op: 'pipeline.quit' }

/** start 结果（schema Overview；可选带回全量 status 快照）。 */
export interface PipelineStartResult {
  auto: boolean
  workers: number
  jobsCount: number
  status?: PipelineStatus
}

/** addLink 结果（schema AddLinkResult）。 */
export interface PipelineAddLinkResult {
  jobId: string
  message: string
  existing: boolean
  status?: PipelineStatus
}

/** addInput/addText 结果。 */
export interface PipelineAddInputResult {
  jobIds: string[]
  message: string
  status?: PipelineStatus
}

/** retry 结果（schema RetryResult）。 */
export interface PipelineRetryResult {
  ok: boolean
  retried: number
  status?: PipelineStatus
}

/** cancel 结果（schema CancelResult；cancelled=false 表示任务不在运行）。 */
export interface PipelineCancelResult {
  ok: boolean
  cancelled: boolean
  status?: PipelineStatus
}

/** clear 结果（schema ClearResult）。 */
export interface PipelineClearResult {
  now: number
  deferred: number
  status?: PipelineStatus
}

/** scan 结果（schema ScanResult）。 */
export interface PipelineScanResult {
  jobsCount: number
  status?: PipelineStatus
}

/** setAuto 结果（schema SetAutoSuccess.result）。 */
export interface PipelineSetAutoResult {
  auto: boolean
  status?: PipelineStatus
}

/** setWorkers 结果（schema SetWorkersSuccess.result）。 */
export interface PipelineSetWorkersResult {
  workers: number
  status?: PipelineStatus
}

/** quit 结果（schema QuitSuccess.result）。 */
export interface PipelineQuitResult {
  saved: boolean
  status?: PipelineStatus
}

/** 各 op 成功 result 联合；status op 的 result 本身即全量快照。 */
export type PipelineOpResult =
  | PipelineStatus
  | PipelineStartResult
  | PipelineAddLinkResult
  | PipelineAddInputResult
  | PipelineRetryResult
  | PipelineCancelResult
  | PipelineClearResult
  | PipelineScanResult
  | PipelineSetAutoResult
  | PipelineSetWorkersResult
  | PipelineQuitResult

/** pipeline:command 信封：ok 带 result；失败带 PipelineServiceError。 */
export type PipelineCommandResult =
  | { ok: true; status: 'ok'; error: null; result: PipelineOpResult }
  | { ok: false; status: 'failed' | 'timeout' | 'canceled'; error: PipelineServiceError }

/** 流水线 API：经 preload 白名单通道 pipeline:command（计入 34 通道契约）。 */
export interface PipelineApi {
  pipelineCommand(action: PipelineCommandAction): Promise<PipelineCommandResult>
}

/** pipeline:state 差分事件（schema StateEvent；changed 仅携带变化字段）。 */
export interface PipelineStateEvent {
  type: 'pipeline:state'
  seq: number
  ts: string
  changed: Partial<PipelineStatus> & { jobs?: PipelineJob[] }
  removed: string[]
}

/** pipeline:log 事件（schema LogEvent；message 已脱敏）。 */
export interface PipelineLogEvent {
  type: 'pipeline:log'
  seq: number
  ts: string
  scope: 'pipeline'
  level: 'dim' | 'info' | 'ok' | 'warn' | 'err'
  message: string
}

/**
 * 流水线独立平面 API（照 PlayerControlsApi 口径，exposeInMainWorld('pipelineControls')）：
 * onPipelineState 订阅差分状态，onPipelineLog 订阅日志；不走 invoke 白名单、不计业务通道。
 */
export interface PipelineControlsApi {
  onPipelineState(cb: (payload: PipelineStateEvent) => void): () => void
  onPipelineLog(cb: (payload: PipelineLogEvent) => void): () => void
}

/* ------------------------------------------------------------------ *
 * Round9 I7 live 实时字幕 + 悬浮窗（附录 A.2–A.8，字段名 / 可选性逐字冻结）
 * ------------------------------------------------------------------ */

/** 音源三类（sources/__init__.py 工厂分派键）。 */
export type LiveSourceKind = 'loopback' | 'mic' | 'wav'

/** 路由状态（router.py STATE_CLOUD / LOCAL / PROBING）。 */
export type LiveRouterState = 'CLOUD' | 'LOCAL' | 'PROBING'

/** 后端标记（cue.backend；无后端时为 null）。 */
export type LiveBackend = 'cloud' | 'local' | 'fallback' | null

/** 日志级别（对齐 pipeline:log level 联合）。 */
export type LiveLogLevel = 'dim' | 'info' | 'ok' | 'warn' | 'err'

/** 服务错误码（schema LiveErrorCode 枚举，不多不少）。 */
export type LiveErrorCode =
  | 'invalid-request'
  | 'invalid-source'
  | 'invalid-device'
  | 'wav-not-found'
  | 'asr-unavailable'
  | 'backend-unavailable'
  | 'engine-error'
  | 'voiceprint-unavailable'
  | 'already-running'
  | 'timeout'
  | 'internal'

export interface LiveServiceError {
  code: LiveErrorCode
  message: string
  detail: string | null
  retryable: boolean
}

/** schema Cue，字段同名。 */
export interface LiveCue {
  /** 单调递增段序号（丢弃/迟到判定依据）。 */
  seq: number
  /** 译文 / 上行文本；空串表示未产出。 */
  main: string
  /** 原文 / 下行文本。 */
  sub: string
  backend: LiveBackend
  /** 是否降级产出（本地引擎兜底）。 */
  degraded: boolean
  /** 从哪个后端回退而来；无回退为 null。 */
  fallback_from: string | null
  /** 是否 interim 临时稿。 */
  interim: boolean
  /** 段起点，毫秒（音频时钟）。 */
  t0_ms: number
  /** 段时长，毫秒。 */
  duration_ms: number
  /** 入库时刻，epoch 秒。 */
  created: number
}

export interface LiveBusStats {
  pending: number
  submitted: number
  processed: number
  dropped_oldest: number
  dropped_stale: number
  stopping: boolean
}

export interface LiveRouterStats {
  state: LiveRouterState
  /** I7 本地优先默认 local；cloud 仅用户显式选择。 */
  mode?: 'local' | 'cloud'
  prefer_cloud: boolean
  no_probe: boolean
  fail_streak: number
  success_streak: number
  local_since: number | null
  cloud_calls: number
  cloud_failures: number
  local_calls: number
  cloud_configured: boolean
  local_configured: boolean
  backend: LiveBackend
  events: number
}

export interface LiveVadStats {
  peak: number
  noise: number
  speaking: boolean
}

export interface LiveLocalStats {
  calls: number
  cues: number
  errors: number
  configured: boolean
  engine_started: boolean
  engine_running: boolean
  start_error: string | null
  [key: string]: unknown
}

export interface LiveCloudStats {
  name: string
  configured: boolean
  model: string
  protocol: string
  url: string
  calls: number
  empty_segments: number
  errors: number
  last_error: string | null
  /** 最近一次云端调用延迟，秒。 */
  last_latency_s: number
  translator: string
  [key: string]: unknown
}

export interface LiveCalibStats {
  enabled: boolean
  mode: string
  normalized: number
  available: boolean
  tables_compiled: number
  error: string | null
}

/** 实时声纹过滤统计；旧 daemon 可能缺省整个字段。 */
export interface LiveVoiceprintStats {
  enabled: boolean
  name: string
  ready: boolean
  model_present: boolean
  threshold: number | null
  low: number | null
  source: string
  policy: string
  skip_interim: boolean
  on_error: string
  seen: number
  kept: number
  dropped: number
  review_kept: number
  errors: number
  last_score: number | null
  last_state: string
  last_ms: number
  last_error: string | null
}

export interface LiveSinksStats {
  sinks: Array<{ name: string; records: number }>
}

export interface LiveStats {
  running: boolean
  router: LiveRouterStats
  bus: LiveBusStats
  source: Record<string, unknown> & { name: string }
  vad: LiveVadStats
  local: LiveLocalStats
  cloud: LiveCloudStats
  calib: LiveCalibStats
  /** 实时声纹过滤；旧 daemon / 测试桩可能缺省。 */
  voiceprint?: LiveVoiceprintStats
  sinks: LiveSinksStats
  srt: { path: string; records: number }
  asr_configured: boolean
  local_configured: boolean
  segments_produced: number
  /** 进程 uptime，秒。 */
  uptime_s: number
  last_error: string | null
}

/** 单个补装组件状态（capture / cloud）。 */
export interface LiveDepsComponent {
  ok: boolean
  name: string
  version: string
  detail: string
  error: string | null
  action: 'install' | 'configure' | null
}

/** 本地 ASR 补装状态：CrispASR/Index-Echo 与 faster-whisper 兜底。 */
export interface LiveDepsLocal extends LiveDepsComponent {
  backend: 'local-index-echo' | 'local-faster-whisper' | 'none'
  download_bytes: number
  crispasr: Record<string, unknown> & {
    ok?: boolean
    missing?: string[]
    distribution_allowed?: boolean
    error?: string | null
  }
  faster_whisper: Record<string, unknown> & {
    ok?: boolean
    model?: string
    model_dir?: string
    available?: string[]
  }
}

/** `live.status` 的 deps 段：首跑引导 / 一键补装的事实来源。 */
export interface LiveDepsStatus {
  capture: LiveDepsComponent
  local_asr: LiveDepsLocal
  cloud: LiveDepsComponent
  local_backend: 'local-index-echo' | 'local-faster-whisper' | 'none'
  all_ready: boolean
  package_bytes: number
  license: string
}

/** `deps_progress` 事件载荷。 */
export interface LiveDepsProgress {
  component: 'capture' | 'local_asr'
  stage: 'check' | 'pip' | 'install' | 'download' | 'done' | 'error'
  percent: number
  message: string
  downloaded?: number
  total?: number
}

/** `live.status` / 各 op 结果内带回的状态快照。 */
export interface LiveStatus {
  running: boolean
  state: LiveRouterState
  stats: LiveStats
  /** SRT 产物绝对路径；未产出为空串。 */
  srt_path: string
  /** 补装状态；旧 daemon / 测试桩可能缺省。 */
  deps?: LiveDepsStatus
}

/** 配置快照（十二段）。 */
export interface LiveConfigSnapshot {
  engine: {
    exe: string
    model_dir: string
    model: string
    backend: string
    host: string
    port: number
    threads: number
    target_lang: string
    ask: string
    max_tokens: number
    response_format: string
    startup_timeout_s: number
    request_timeout_s: number
    preload: boolean
  }
  audio: {
    sample_rate: number
    frame_ms: number
    gain: number
    vad_min_rms: number
    noise_ratio: number
    silence_ms: number
    interim_enabled: boolean
    interim_interval_ms: number
    min_speech_ms: number
    max_segment_ms: number
    preroll_ms: number
  }
  queue: { max_pending: number; stale_s: number }
  source: { type: LiveSourceKind; device: string; wav: string; realtime: boolean; loop: boolean }
  backend: {
    /** 默认 local（离线开箱）；cloud 仅可选增强。 */
    mode?: 'local' | 'cloud'
    cloud_workers: number
    local_workers: number
    local_model?: string
    local_model_dir?: string
  }
  asr: { protocol: string; native_path: string; model: string; timeout_s: number; retries: number }
  translate: {
    protocol: string
    enabled: boolean
    endpoint: string
    target_lang: string
    zh_code: string
    en_code: string
    timeout_s: number
    retries: number
  }
  calib: { enabled: boolean; mode: string; extra_terms: Record<string, string> }
  /** 实时声纹过滤；旧 daemon 快照可能缺省。 */
  voiceprint?: {
    enabled: boolean
    name: string
    review_policy: 'strict' | 'balanced' | 'recall'
    min_speech_ms: number
    review_min_s: number
    skip_interim: boolean
    on_error: 'drop' | 'pass'
  }
  state: {
    fail_threshold: number
    local_min_hold_s: number
    probe_interval_s: number
    recover_success: number
    no_probe_status: number[]
  }
  sinks: { console: boolean; text_files: boolean; jsonl: boolean; srt: boolean; text_dir: string }
  srt: { enabled: boolean; bilingual: boolean; min_duration_ms: number; filename: string }
  ui: {
    enabled: boolean
    font: string
    size_main: number
    size_sub: number
    alpha: number
    click_through: boolean
    position: string
    margin_px: number
    width_ratio: number
    history_lines: number
    bg: string
    fg_main: string
    fg_sub: string
    fg_degraded: string
    width_px: number
    height_px: number
  }
}

export type LiveOp =
  | 'live.start'
  | 'live.stop'
  | 'live.status'
  | 'live.config.get'
  | 'live.config.set'
  | 'live.switchSource'
  | 'live.deps.install'
  | 'live.quit'

export type LiveCommandAction =
  | { op: 'live.start'; params?: { source?: LiveSourceKind; device?: string; wav?: string } }
  | { op: 'live.stop'; params?: { drain?: boolean } }
  | { op: 'live.status' }
  | { op: 'live.config.get' }
  | { op: 'live.config.set'; params: { patch: Record<string, unknown> } }
  | { op: 'live.switchSource'; params: { source: LiveSourceKind; device?: string } }
  | { op: 'live.deps.install'; params: { component: LiveDepsComponentKind } }
  | { op: 'live.quit' }

export type LiveDepsComponentKind = 'capture' | 'local_asr' | 'all'

export interface LiveStartResult { running: boolean; status: LiveStatus }
export interface LiveStopResult { running: boolean; status: LiveStatus }
export interface LiveConfigGetResult { config: LiveConfigSnapshot }
export interface LiveConfigSetResult { applied: string[]; rejected: string[]; status: LiveStatus }
export interface LiveSwitchSourceResult { status: LiveStatus }
export interface LiveDepsInstallResult {
  ok: boolean
  component: LiveDepsComponentKind
  /** 补装后重建的本地后端名；capture 补装为 null。 */
  backend?: string | null
  deps: LiveDepsStatus
}
export interface LiveQuitResult { saved: boolean }

/** 各 op 成功 result 联合；status op 的 result 本身即全量快照。 */
export type LiveOpResult =
  | LiveStatus
  | LiveStartResult
  | LiveStopResult
  | LiveConfigGetResult
  | LiveConfigSetResult
  | LiveSwitchSourceResult
  | LiveDepsInstallResult
  | LiveQuitResult

/** live:command 信封：ok 带 result；失败带 LiveServiceError。 */
export type LiveCommandResult =
  | { ok: true; status: 'ok'; error: null; result: LiveOpResult }
  | { ok: false; status: 'failed' | 'timeout' | 'canceled'; error: LiveServiceError }

/** 业务通道 API（preload 暴露于 window.api.live）。 */
export interface LiveApi {
  liveCommand(action: LiveCommandAction): Promise<LiveCommandResult>
}

/** live:state：运行态 / 状态快照帧（started / stopped / source_switched / config 合并视图）。 */
export interface LiveStateEvent {
  type: 'live:state'
  seq: number
  ts: string
  status: LiveStatus
}

/** live:cues：字幕帧（终版 + interim 混合快照）。 */
export interface LiveCuesEvent {
  type: 'live:cues'
  seq: number
  ts: string
  cues: LiveCue[]
  /** 本帧最新 seq；页面按 seq 幂等 upsert。 */
  newest: number
}

/** 单条日志条目（live:log 载荷元素形态）。 */
export interface LiveLogEntry {
  seq: number
  ts: string
  level: LiveLogLevel
  message: string
  /** 补装进度（deps_progress 事件附带）。 */
  progress?: LiveDepsProgress
}

/** live:log：日志帧（message 已脱敏）。 */
export interface LiveLogEvent {
  type: 'live:log'
  seq: number
  ts: string
  scope: 'live'
  level: LiveLogLevel
  message: string
  /** 补装进度（deps_progress 事件附带）。 */
  progress?: LiveDepsProgress
}

export interface OverlayBounds {
  x: number
  y: number
  w: number
  h: number
}

export interface OverlayState {
  visible: boolean
  clickThrough: boolean
  fontMain: number
  fontSub: number
  /** 拖动后持久化的窗口几何；未记录为 null。 */
  bounds: OverlayBounds | null
}

/** 宽度调整锚点：left = 左边缘固定（向右扩），right = 右边缘固定（向左扩），center = 两边分摊。 */
export type OverlayResizeAnchor = 'left' | 'right' | 'center'

/**
 * live daemon 独立平面订阅（口径同 PipelineControlsApi）：
 * state / cues / log 三平面事件；不走 invoke 白名单、不计业务通道。
 */
export interface LivePlaneControlsApi {
  onLiveState(cb: (payload: LiveStateEvent) => void): () => void
  onLiveCues(cb: (payload: LiveCuesEvent) => void): () => void
  onLiveLog(cb: (payload: LiveLogEvent) => void): () => void
}

/** 悬浮窗独立平面 API（preload 暴露于 window.liveControls，对齐 pipelineControls 口径）。 */
export interface OverlayApi {
  /** 显示悬浮窗（首显回底部）。 */
  show(): void
  /** 隐藏悬浮窗（不销毁窗口）。 */
  hide(): void
  /** 切换鼠标穿透；穿透时全窗无输入（滚轮 / 菜单 / 拖拽均不可用）。 */
  setClickThrough(enabled: boolean): void
  /** 字号微调；delta 通常为 ±2；主进程执行 main 14–72 钳制与 sub 派生。 */
  setFontSize(delta: number): void
  /** 宽度增量；anchor 决定固定边（默认 center）。高度由内容实测自动决定。 */
  resizeWidth(delta: number, anchor?: OverlayResizeAnchor): void
  /** 渲染层实测内容高度上报（自动高度，防止换行被裁）。 */
  reportContentHeight(height: number): void
  /** 自绘拖动：按屏幕像素增量移动窗口。 */
  moveBy(dx: number, dy: number): void
  /** 取当前悬浮窗状态快照。 */
  getState(): OverlayState
  /** 订阅状态变化；返回取消函数。 */
  onState(cb: (state: OverlayState) => void): () => void
}

/** Agent Host 生命周期状态（主进程 Supervisor 维护，渲染层只读）。 */
export type AgentHostState = 'stopped' | 'starting' | 'ready' | 'restarting' | 'failed'

export interface AgentHostStatus {
  state: AgentHostState
  /** utilityProcess 的 OS 进程号；未启动为 null。 */
  pid: number | null
  /** 已发生的非预期重启次数（上限 3）。 */
  restarts: number
  /** 最近一次 ping 往返毫秒；未 ping 过为 null。 */
  lastPingMs: number | null
  /** 首次 ready 的时间戳（ms）；未 ready 为 null。 */
  readyAt: number | null
  /** 最近一次错误（已脱敏，最长 500 字符）；无错误为 null。 */
  lastError: string | null
  /** Host 入口路径（诊断用，不含用户数据）。 */
  entry: string | null
  /** 传输方式：Electron 内固定 utility-process。 */
  transport: 'utility-process'
}

export interface AgentHostPingResult {
  pong: true
  ts: number
  uptimeMs: number
  pid: number | null
}

/** window.agentHost：宿主健康检查与状态订阅；业务 RPC 在 P6 起由 CalibrationJobService 收口。 */
export interface AgentHostApi {
  ping(): Promise<AgentHostPingResult>
  status(): Promise<AgentHostStatus>
  /** Round14：启动 / 停止 / 重启 Host，或透传只读 RPC（capabilities / rpc）。 */
  control(request: AgentHostControlRequest): Promise<AgentHostControlResult>
  onStatus(cb: (status: AgentHostStatus) => void): () => void
}

export type CalibJobState = 'queued' | 'running' | 'cancelling' | 'cancelled' | 'done' | 'failed'

export interface CalibAgentStartOptions {
  sourcePath: string
  mode: string
  workDir?: string
  /** 用户选择的成品路径；缺省写入作业工作目录。 */
  outPath?: string
  maxCues?: number
  maxChars?: number
  parentRunId?: string
  runId?: string
  /** v3：谱系身份（跨轮稳定）；由 resolve 解析或调用方显式指定。 */
  lineageId?: string
  /** v3 W4：MCP 领域层委托权威引擎（缺省 legacy，v2 行为不变）。 */
  engine?: 'legacy' | 'delegate'
  /** v3 W4：证据校验口径（term 名词级 / rewrite 整句重写 / smart 自动改派）。 */
  style?: 'term' | 'rewrite' | 'smart'
  /** v3 W4/W5：轮次号（1=一校，2=二校）。 */
  roundNo?: number
  /** v3 W4/W5：二校起点（一校产物路径）。 */
  resumeFrom?: string
}

export type CalibAgentCommand =
  | ({ action: 'start' } & CalibAgentStartOptions)
  | { action: 'cancel'; jobId: string }
  | { action: 'resume'; jobId: string }
  | { action: 'status'; jobId?: string }
  | { action: 'resolve'; sourcePath: string; mode: string }
  | {
      action: 'lineage'
      sourcePath: string
      mode: string
      forced?: boolean
      round?: 'R1' | 'R2' | 'SUMMARY'
      resume?: boolean
      stopAfter?: 'R1' | 'R2' | 'SUMMARY'
    }
  | { action: 'lineageStatus'; lineageId: string }
  | { action: 'lineageResume'; lineageId: string }
  | { action: 'lineageCancel'; lineageId: string }
  | { action: 'summary'; lineageId: string }
  | { action: 'forceRerun'; sourcePath: string; mode: string; round: 'R1' | 'R2' | 'SUMMARY' }

/** v3 W7：谱系视图（Host lineageStatus 同构，渲染层只读）。 */
export interface CalibLineageRoundView {
  round: 'R1' | 'R2' | 'SUMMARY'
  status: string
  runId?: string
  outPath?: string
  blockerCode?: string
  forced?: boolean
  presetVersion?: string
}

export interface CalibLineageView {
  lineageId: string
  state: string
  revision: number
  mode: string
  rounds: CalibLineageRoundView[]
  recoverable: CalibLineageRoundView[]
  activeRun?: string
  driving: boolean
  digest?: { chunksDone: number; chunksTotal: number; confirmed: number; unresolved: number }
}

/** v3 W7：内联总结卡视图（summary.json 侧车 + 路径）。 */
export interface CalibSummaryView {
  schemaVersion: 1
  title: string
  tags: string[]
  synopsis: string
  chapters: Array<{
    chapter_title: string
    chapter_digest: string
    key_terms: string[]
    boundary_confidence: number
    degraded?: boolean
  }>
  segments10: Array<{ startCue: number; endCue: number; label: string }>
  termSuggestions: Array<{ wrong: string; canonical: string; tier: string }>
  blockers: string[]
  path: string
}

export interface CalibJobReport {
  runId?: string
  runDigest?: string
  subtitleId?: string
  sourcePath?: string
  outputPath?: string
  outputSha256?: string
  changedCues?: number
  cueCount?: number
  chunkCount?: number
  committedChunks?: number
  invariants?: unknown
  reviews?: unknown
  resumed?: boolean
  replayedCommits?: number
  durationMs?: number
  consistency?: unknown
  evidence?: unknown
  usage?: unknown
  coverage?: { checkedChunks?: number; checkedCues?: number; totalChunks?: number; totalCues?: number }
  official?: { path?: string; total?: number; matched?: number; warning?: string }
  audit?: {
    termsFindings?: number
    omissionFindings?: number
    repairedChunks?: number
    repairedCues?: number
    unresolved?: number
    skipped?: string
  }
  scriptSync?: {
    ok?: boolean
    added?: number
    skipped?: number
    conflicts?: number
    backup?: string
    error?: string
  }
  sediment?: {
    candidates?: Array<{ term: string; official: string; confidence: 'high' | 'medium'; cue?: number; evidence?: string }>
  }
  verify?: { ok?: boolean; errors?: string[] }
}

export interface CalibJobStatus {
  jobId: string
  state: CalibJobState
  stage: string
  sourcePath: string
  mode: string
  runId: string
  parentRunId?: string
  workDir: string
  outputPath?: string
  /** 本轮校准轮次：1 = 一校，2 = 二校（输入是一校产物时自动判定）。 */
  roundNo?: number
  startedAt: number
  updatedAt: number
  chunks: number
  commits: number
  error?: string
  report?: CalibJobReport
}

export interface CalibAgentCommandResult {
  ok: boolean
  job?: CalibJobStatus
  jobs?: CalibJobStatus[]
  error?: string
  lineage?: CalibLineageView
  summary?: CalibSummaryView
}

export type CalibAgentEventType =
  | 'job.started'
  | 'stage'
  | 'step'
  | 'propose'
  | 'reasoning'
  | 'commit'
  | 'validation'
  | 'consistency'
  | 'resumed'
  | 'job.done'
  | 'job.failed'
  | 'job.cancelled'

export interface CalibAgentEvent {
  jobId: string
  seq: number
  type: CalibAgentEventType
  at: string
  state?: string
  chunkId?: string
  data?: Record<string, unknown>
}

/** window.vt.calibAgent：字幕校准作业 API；只暴露白名单命令与事件订阅。 */
export interface CalibAgentApi {
  start(options: CalibAgentStartOptions): Promise<CalibAgentCommandResult>
  cancel(jobId: string): Promise<CalibAgentCommandResult>
  resume(jobId: string): Promise<CalibAgentCommandResult>
  status(jobId?: string): Promise<CalibAgentCommandResult>
  resolve(sourcePath: string, mode: string): Promise<CalibAgentCommandResult>
  lineage(options: {
    sourcePath: string
    mode: string
    forced?: boolean
    round?: 'R1' | 'R2' | 'SUMMARY'
    resume?: boolean
    stopAfter?: 'R1' | 'R2' | 'SUMMARY'
  }): Promise<CalibAgentCommandResult>
  lineageStatus(lineageId: string): Promise<CalibAgentCommandResult>
  lineageResume(lineageId: string): Promise<CalibAgentCommandResult>
  lineageCancel(lineageId: string): Promise<CalibAgentCommandResult>
  summary(lineageId: string): Promise<CalibAgentCommandResult>
  forceRerun(sourcePath: string, mode: string, round: 'R1' | 'R2' | 'SUMMARY'): Promise<CalibAgentCommandResult>
  onEvent(cb: (event: CalibAgentEvent) => void): () => void
}


/* ============================================================
 * Round14 新增：设置动作 / Agent Host 控制 / 自动化命令
 * 三个通道都走「单入口 + 判别字段」的形状，避免为每个按钮新增通道。
 * ============================================================ */

/** 设置页可执行的动作（全部落到主进程真实副作用）。 */
export type SettingsActionOp =
  | 'cookieDetect'
  | 'cookieImport'
  | 'cookiesOpen'
  | 'cookiesTemplate'
  | 'engineWorkdirPick'
  | 'dataRootPick'
  | 'dataRootApply'
  | 'checkUpdate'
  | 'syncStatus'
  | 'syncPull'
  | 'envProbe'

/** 单项外部依赖的体检结果（引擎 / 解释器 / 工具 / 数据根）。 */
export interface DependencyItem {
  id: string
  label: string
  required: boolean
  found: boolean
  /** 实际使用的绝对路径（命令名也算）。 */
  path?: string
  /** 版本字符串（能拿到时）。 */
  version?: string
  /** 面向用户的补充说明或修复建议。 */
  detail?: string
}

/** 一次体检的完整结果：`ok=false` 时 `missing` 列出缺的必需项。 */
export interface DependencyReport {
  ok: boolean
  checkedAt: string
  items: DependencyItem[]
  missing: string[]
}

/** 校准知识 / 声纹模板两条同步通道（互不干涉，只有远端哑存储根共用）。 */
export type SyncChannel = 'calib' | 'voiceprint'

/** 校准知识通道状态（引擎只读摘要，字段缺失表示该通道不可用）。 */
export interface SyncCalibStatus {
  available: boolean
  enabled?: boolean
  mode?: string
  disabledByEnv?: boolean
  clientId?: string
  lastSeq?: string
  syncRoot?: string
  remoteOk?: boolean
  inboxFiles?: number
  baselineSeq?: number
  baselineEntries?: number
  appliedEntries?: number
  conflicts?: number
  kbPath?: string
  kbConfirmed?: number
  pushedLedger?: number
  reason?: string
  code?: string
}

/** 声纹模板通道状态（字段口径直接来自 voiceprint_sync.status()）。 */
export interface SyncVoiceprintStatus {
  available: boolean
  templates?: number
  synced?: number
  local_only?: number
  pending?: number
  remote_files?: number
  remote_root?: string
  client_id?: string
  last_pull_ts?: string
  last_push_ts?: string
  conflicts?: number
  disabledByEnv?: boolean
  modulePath?: string
  reason?: string
  code?: string
}

/** 设置页同步卡的数据快照。 */
export interface SyncStatusSnapshot {
  engineRoot?: string
  dataRoot?: string
  calib: SyncCalibStatus
  voiceprint: SyncVoiceprintStatus
}

export interface SettingsActionRequest {
  op: SettingsActionOp
  /** 引擎工作目录 / 数据根 / cookies.txt 的候选路径。 */
  path?: string
  /** cookie 探测来源浏览器。 */
  browser?: 'edge' | 'chrome' | 'firefox'
  /** 同步动作作用范围；缺省 all。 */
  channel?: SyncChannel | 'all'
}

export interface SettingsUpdateInfo {
  current: string
  latest: string
  hasUpdate: boolean
  url: string
  publishedAt?: string
  notes?: string
}

export interface SettingsActionResult {
  ok: boolean
  op: SettingsActionOp
  /** 面向用户的一句话结果（成功/失败同口径）。 */
  message: string
  /** 动作产出或确认的绝对路径。 */
  path?: string
  /** cookie 条数等计数。 */
  count?: number
  /** 失败或附加说明（已脱敏）。 */
  detail?: string
  update?: SettingsUpdateInfo
  /** 同步类动作的状态快照（syncStatus / syncPull 返回）。 */
  sync?: SyncStatusSnapshot
  /** 环境体检结果（envProbe 返回）。 */
  dependencies?: DependencyReport
}

/** Agent Host 控制动作：生命周期 + 只读 RPC 透传。 */
export type AgentHostControlAction = 'start' | 'stop' | 'restart' | 'status' | 'capabilities' | 'rpc'

export interface AgentHostControlRequest {
  action: AgentHostControlAction
  /** action='rpc' 时的 Host 方法名。 */
  method?: string
  params?: unknown
}

export interface AgentHostControlResult {
  ok: boolean
  status: AgentHostStatus
  /** action='rpc' / 'capabilities' 的返回值。 */
  result?: unknown
  /** Host 已注册的方法名（capabilities 可获得时填充）。 */
  methods?: string[]
  error?: string
}

/** 自动化命令：投稿演练 / 本地假服务投稿 / 视觉任务计划。 */
export type AutomationAction = 'biliDryRun' | 'biliFakeSubmit' | 'visionPlan' | 'harnessProbe'

export interface AutomationBiliPayload {
  /** 发布素材目录（bili-submit --material 的入参，优先使用）。 */
  materialDir?: string
  videoPath?: string
  title?: string
  desc?: string
  tags?: string[]
  tid?: number
  cover?: string
}

export interface AutomationBiliPlan {
  materialDir: string
  videoPath: string
  title: string
  desc: string
  tags: string[]
  tid: number
  cover: string
  /** 投稿前的硬校验结论（缺一不可）。 */
  checks: { id: string; ok: boolean; label: string }[]
  ready: boolean
  /** Python 演练的真实退出码与输出（materialDir 路径下）。 */
  exitCode?: number
  stdout?: string
}

export interface AutomationVisionShot {
  index: number
  startSec: number
  endSec: number
  label: string
}

export interface AutomationVisionPlan {
  sourcePath: string
  durationSec: number
  shots: AutomationVisionShot[]
}

export interface AutomationRequest {
  action: AutomationAction
  payload?: AutomationBiliPayload
  /** visionPlan 的素材路径。 */
  sourcePath?: string
  /** 镜头切分粒度（秒），默认 3。 */
  shotSec?: number
}

export interface AutomationResult {
  ok: boolean
  action: AutomationAction
  message: string
  plan?: AutomationBiliPlan
  vision?: AutomationVisionPlan
  /** 假服务返回体 / 探针结果（结构化，便于页面展示）。 */
  response?: unknown
  error?: string
}

/** window.api 上的三组新入口（preload 白名单）。 */
export interface SettingsActionApi {
  action(request: SettingsActionRequest): Promise<SettingsActionResult>
}

export interface AutomationApi {
  run(request: AutomationRequest): Promise<AutomationResult>
}
