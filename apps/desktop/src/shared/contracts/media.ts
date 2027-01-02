/**
 * 媒体域契约：探测、下载、合并、切片与文件选择 DTO。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */
import type { PythonServiceErrorCode } from './app'

/** 媒体文件大类：pickMedia 覆盖视频 / 音频 / SRT 字幕。 */
export type MediaFileKind = 'video' | 'audio' | 'subtitle'

export interface PickMediaOptions {
  title?: string
  defaultPath?: string
  /** media（默认）= 视频/音频/字幕；image = 仅图片（界面背景用）；danmaku = 仅弹幕 JSON（.json/.jsonl）。 */
  kind?: 'media' | 'image' | 'danmaku' | 'video' | 'audio' | 'subtitle'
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
  kind?: MediaFileKind | 'danmaku'
  error?: string
  code?: 'dialog-failed' | 'kind-mismatch'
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
  /** 同步切分同目录同名的附带字幕（.srt）与弹幕（序号式 JSON / 标准化 JSONL）；缺省 true。 */
  withCompanions?: boolean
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

/**
 * 附带文件同步切分产物：某段视频对应的同名字幕 / 弹幕。
 * 段外内容已删去、时间轴整体前移到该段起点 00:00:00、序号从 1 重排；
 * kept + dropped = 源条目总数，clamped 为跨段边界被截到段边界的保留条目数。
 */
export interface SplitCompanionDto {
  /** 对应视频段序号（SplitOutputDto.index）。 */
  index: number
  kind: 'subtitle' | 'danmaku'
  /** 源附带文件绝对路径。 */
  source: string
  /** 该段产出的附带文件绝对路径。 */
  path: string
  kept: number
  dropped: number
  clamped: number
  size: number
}

export interface SplitResultDto {
  source: string
  outDir: string
  plannedSegments: number
  segments: number
  outputs: SplitOutputDto[]
  warnings: string[]
  failed: SplitFailureDto[]
  /** 附带字幕 / 弹幕产出（未开启或未发现同名字幕弹幕时为空数组）。 */
  companions?: SplitCompanionDto[]
}

export type SplitRunResult =
  | { ok: true; status: 'ok'; result: SplitResultDto; error: null }
  | { ok: false; status: 'partial'; result: SplitResultDto; error: MediaServiceError }
  | { ok: false; status: 'canceled'; result: SplitResultDto | null; error: MediaServiceError }
  | { ok: false; status: 'failed' | 'timeout'; result: null; error: MediaServiceError }