/**
 * 设置域契约：应用配置、设置视图 / 补丁 / 结果 / 错误、同步与设置动作。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */
import type {
  CalibAdvancedSection,
  DecisionSection,
  DownloadsSection,
  UpdateSection
} from '../settings-v2'
import type { TranscribeSection } from '../transcribe-prefs'
import type { AsrMode, CalibStyle, TranslateService } from './common'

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
export type CalibSettingsStyle = '' | 'term-locked' | 'rewrite'
export type CalibEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type AsrProtocol =
  | 'auto'
  | 'openai'
  | 'azure'
  | 'chat_audio'
  | 'deepgram'
  | 'elevenlabs'
  | 'gemini'
  | 'volcengine'
  | 'assemblyai'
  | 'dashscope_realtime'
  | 'dashscope_native'
  | 'dashscope_filetrans'

export interface CalibSettingsView {
  /** calib_chunk_cues：每块最多 cue 条数（20–1000）。 */
  chunkCues: number
  /** calib_max_chars：每块字符预算（1000–200000）。 */
  maxChars: number
  /** ''=自动（推荐）；term-locked=锁定术语级；rewrite=整句重写。 */
  style: CalibSettingsStyle
  thinking: boolean
  webEnabled: boolean
  reasoningEffort: CalibEffort
  /** v3 W7：v3 Agent 链路开关（旧字段保留兼容；CL-6 新页面不再展示）。 */
  agentV3?: boolean
  /** 校准页上次选择的片源模式 key（重启后恢复）。 */
  modeKey: string
  /** 音画证据（原版字幕转录 + 同源视觉模型）开关，默认关闭。 */
  mediaEnabled: boolean
  /** 集群模式（Hermes MoA 多模型参考）开关，默认关闭。 */
  clusterEnabled: boolean
  /** 集群成员模型名（复用当前 AI 接口/密钥，聚合模型为当前文本模型）。 */
  clusterModels: string[]
  /** 运行选项：修正英文参考行（默认关闭）。 */
  fixEn: boolean
  /** 运行选项：生成改动对照报告（默认开启）。 */
  report: boolean
  /** 运行选项：仅统计术语命中、不写出 .srt（默认关闭）。 */
  statsOnly: boolean
}

export interface CalibSettingsPatch {
  chunkCues?: number
  maxChars?: number
  style?: CalibSettingsStyle
  thinking?: boolean
  webEnabled?: boolean
  reasoningEffort?: CalibEffort
  agentV3?: boolean
  modeKey?: string
  mediaEnabled?: boolean
  clusterEnabled?: boolean
  clusterModels?: string[]
  fixEn?: boolean
  report?: boolean
  statsOnly?: boolean
}

/** 内置 Hermes-Agent 内核设置。 */
export interface HermesSettingsView {
  /** 内核总开关：关闭后预检直接拒绝启动。 */
  enabled: boolean
  /** 回合结束后原版 background_review 技能/知识复盘开关。 */
  backgroundReview: boolean
}

export type HermesSettingsPatch = Partial<HermesSettingsView>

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
  scale: 'auto' | '50' | '75' | '100' | '125' | '150' | '175' | '200'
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
  maxOutputTokens?: number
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

/** AI 视图：密钥只给状态对象 secret，不含明文；configured 为附加只读位。 */
export type AiSettingsView = Omit<AiConfig, 'key'> & {
  secret: SecretState
  configured?: boolean
  /** 上下文窗口手动覆盖（tokens）；0 = 自动识别。 */
  contextTokens: number
  /** 最近一次模型发现快照；从未发现时为 null。 */
  discovered?: AiDiscoveredRecord | null
}

/**
 * ASR 视图；smartSplit / wordTimestamps 仍属未迁的 TS 配置，保留字段以兼容旧结构，
 * 设置页读取 secret 状态与 mode / baseUrl / model 等字段。
 */
export type AsrSettingsView = Omit<AsrConfig, 'key'> & {
  secret: SecretState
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
  /** AI 校准设置；Python 设置服务未提供时缺省（旧宿主兼容）。 */
  calib?: CalibSettingsView
  /** 内置 Hermes 内核设置。 */
  hermes?: HermesSettingsView
  /** Python 数据根的完整状态；旧宿主可能没有。 */
  dataRoot?: DataRootSettingsView
  service?: SettingsServiceInfo
  capabilities?: SettingsCapabilities
  source: 'python'
  fetchedAt: string
}

/**
 * AI 补丁：密钥字段唯一为 secret；空串表示保留原密钥，清除必须显式 clearSecret=true。
 * 旧的 key 别名已移除，写入会被拒绝。
 */
export type AiSettingsPatch = Omit<Partial<AiConfig>, 'key'> & {
  secret?: string
  clearSecret?: boolean
  /** 上下文窗口手动覆盖（tokens）；0 = 自动识别。ai.discovered 只读，不可补丁。 */
  contextTokens?: number
}

/** ASR 补丁：protocol 只接受 canonical 协议键，不接受界面中文标签或旧别名。 */
export type AsrSettingsPatch = Omit<Partial<AsrConfig>, 'key'> & {
  protocol?: AsrProtocol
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
  /** AI 校准字段；不再经 config:set 写回。 */
  calib?: CalibSettingsPatch
  /** 内置 Hermes 内核设置。 */
  hermes?: HermesSettingsPatch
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
 * - invalid-patch / empty-patch / invalid-target：补丁未通过本地校验，未写盘；
 * - store-corrupt：settings.json 快照缺少必要分区，无法安全渲染；
 * - test-failed：测试未通过，不是保存成功；
 * - unknown：其它异常。
 */
export type SettingsErrorCode =
  | 'store-corrupt'
  | 'invalid-patch'
  | 'invalid-target'
  | 'empty-patch'
  | 'test-failed'
  | 'unknown'

/** 请求校验的机器可读分类，供界面与自动化定位问题。 */
export type SettingsIssueCode = 'invalid-request' | 'unknown-field' | 'invalid-value'

export interface SettingsGetResult {
  ok: boolean
  snapshot?: SettingsSnapshot
  error?: string
  code?: SettingsErrorCode
  issue?: SettingsIssueCode
  /** 出错字段路径（如 ai.secret），便于界面定位。 */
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
  issue?: SettingsIssueCode
  field?: string
}

export interface SettingsTestOptions {
  target: SettingsTarget
  /** 可选草稿：用未保存的值测试；密钥只留在主进程内存中。 */
  draft?: SettingsPatch
}

export interface SettingsTestResult {
  ok: boolean
  target: SettingsTarget | null
  message: string
  detail?: string
  latencyMs?: number
  /** 测试使用的密钥动作（provided / cleared / kept / none）。 */
  secretState?: 'provided' | 'cleared' | 'kept' | 'none'
  /** 实际用于测试的字段路径。 */
  fields?: string[]
  restartRequired?: boolean
  error?: string
  code?: SettingsErrorCode
  issue?: SettingsIssueCode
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
