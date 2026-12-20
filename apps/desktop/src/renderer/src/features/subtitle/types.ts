
/**
 * 字幕积木的本地视图类型。
 *
 * shared 已由 R4-02 提供 ComposeRunOptions / ComposeRunResult 与 calib 设置段；
 * 这里只放五段 UI 的运行态类型，不再复制一份宿主契约。
 */
import type { TranslateConfig } from '../../../../shared/contracts/settings'
import type {
  ComposeRunResult,
  CueDto
} from '../../../../shared/contracts/subtitle'

/** 宿主 compose 契约由 shared 唯一持有；积木层只转出，不复制。 */
export type { ComposeRunOptions, ComposeRunResult } from '../../../../shared/contracts/subtitle'

export type SubtitlePaneId = 'task' | 'transcribe' | 'translate' | 'calib' | 'compose'

/** 转录页唯一允许改的字段；source / model / smartSplit / wordTimestamps 只读。 */
export interface TranscribeViewOptions {
  language: string
}

/** 翻译草稿；deeplKey 只在本进程内存里，保存偏好时被剔除。 */
export interface TranslateDraft {
  service: TranslateConfig['service']
  enabled: boolean
  target: string
  threads: number
  deeplxEndpoint: string
  deeplKey: string
  deeplPro: boolean
}

/** 翻译预览：cues 由 segments 映射或回退服务 cues，失败译文不进 ERROR。 */
export interface TranslatePreview {
  ok: boolean
  error?: string
  out?: string
  errors: number
  total: number
  cues: CueDto[]
}

/** UI 三档：soft / burn 输出 mp4；mkv 用 container=mkv + 软字幕封装。 */
export type ComposeMode = 'soft' | 'burn' | 'mkv'

export interface ComposeInputs {
  video: string
  sub: string
  /** 可选独立音轨；非空时透传 ComposeRunOptions.audio，由 Python 走 merge_pair。 */
  audio: string
  mode: ComposeMode
  out: string
}

/** 共享 ComposeRunResult 已包含 code / partialOutput；本地只做类型别名。 */
export type ComposeOutcome = ComposeRunResult

export type ComposePhase =
  | 'idle'
  | 'waiting-host'
  | 'ready'
  | 'running'
  | 'success'
  | 'partial'
  | 'failed'

export interface ComposeStatus {
  phase: ComposePhase
  pct: number
  label: string
  message?: string
  result?: ComposeOutcome
}
