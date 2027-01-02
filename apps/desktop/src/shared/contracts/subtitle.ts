/**
 * 字幕域契约：cue、翻译 / 转写 / 合成、发布总结、声纹与文件 DTO。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */
import type { AsrConfig, TranslateConfig } from './settings'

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
  /** 游戏稳定键（wuthering-waves / endfield / generic …） */
  game: string
  /** 游戏显示名（鸣潮 / 终末地 / 通用 …） */
  gameLabel: string
  /** 游戏版本（4.0 / 3.8 / 1.4 / 2.0 / all / event / 7th …） */
  gameVersion: string
  /** 版本显示名（4.0 / 全版本 / 活动/联动 …）；下拉分组标题为「gameLabel · versionLabel」 */
  versionLabel: string
}

export interface FfmpegSelfCheck {
  ffmpeg: { cmd: string; ok: boolean; version: string }
  ffprobe: { cmd: string; ok: boolean }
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
  encoder?: 'libx264' | 'libx265' | 'nvenc' | 'h264_nvenc'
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
  /** 非阻断提示（如 ASS 软封装自动改 .mkv 保软封装、未重编码视频）。 */
  warnings?: string[]
}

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
