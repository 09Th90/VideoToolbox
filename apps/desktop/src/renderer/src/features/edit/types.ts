
/**
 * 编辑积木的本地视图类型。
 *
 * 编辑域 DTO / 服务契约（EditorCue / AssStyle / EditorApi / 四通道结果等）
 * 由 shared/contracts/editor.ts 唯一持有（P2 已落库，逐字对齐 editor-service.schema.json）；
 * 本文件只 re-export 供积木内部引用，另放编辑页运行态视图类型。
 * 与字幕积木 CueDto（timecode 字符串）不混用：编辑域 cue 是 int 毫秒。
 */
import type {
  AssStyle,
  EditorCue,
  EditorMeta,
  EditorTransformAction
} from '../../../../shared/contracts/editor'
import type { ComposeRunResult } from '../../../../shared/contracts/subtitle'

export type {
  AssStyle,
  EditorCue,
  EditorLoadPayload,
  EditorLoadResult,
  EditorMeta,
  EditorSaveFileEntry,
  EditorSaveMeta,
  EditorSaveOptions,
  EditorSaveResult,
  EditorServiceError,
  EditorStats,
  EditorTransformAction,
  EditorTransformExtra,
  EditorTransformOptions,
  EditorTransformResult,
  EditorWaveformOptions,
  EditorWaveformResult,
  StylePreset,
  StylePresetFont,
  StylePresetsImportResult,
  StylePresetsListResult,
  StylePresetsRemoveResult
} from '../../../../shared/contracts/editor'
export type { EditorApi } from '../../../../shared/contracts/ipc-api'

/** 本积木动作别名（12 action 判别联合，shared 冻结）。 */
export type EditorAction = EditorTransformAction

/** 本积木的日志分桶（scope=edit 为主桶；compose 复用共享通道）。 */
export type EditLogScope = 'edit' | 'compose'

export interface WaveformState {
  peaks: number[]
  durationSec: number
  hasAudio: boolean
  sampleCount: number
}

/** 拖拽手势的权威提交单（Timeline 松手时交给工作区）。 */
export interface DragCommit {
  /** 拖动模式：move=整条平移；start/end=批量改起点/终点。 */
  kind: 'move' | 'start' | 'end'
  indices: number[]
  deltaMs: number
}

export interface EditorUndoEntry {
  label: string
  cues: EditorCue[]
}

/** 独立字幕轨道（分层显示与预览，每导入一个字幕/弹幕文件新建一轨）。 */
export interface SubtitleTrack {
  id: string
  name: string
  kind: 'subtitle' | 'danmaku'
  cues: EditorCue[]
  meta: EditorMeta | null
  style: AssStyle
  dirty: boolean
  styleDirty: boolean
  visible: boolean
  /** 轨道在时间轴上的标识色（HEX）。 */
  color: string
}

/** 预览 / 烧录下发用的单轨快照：每条轨自带 cues 与自己的样式（互不串样式）。 */
export interface PreviewTrack {
  id: string
  kind: 'subtitle' | 'danmaku'
  cues: EditorCue[]
  style: AssStyle
}

export type ComposeQualityPreset =
  | 'balanced'
  | 'high'
  | 'small'
  | 'fast-nvenc'
  | 'fast-h264-nvenc'
  | 'custom'

export type ComposeEncoder = 'libx264' | 'libx265' | 'nvenc' | 'h264_nvenc'

export interface ComposeInputs {
  video: string
  sub: string
  audio: string
  mode: 'soft' | 'burn' | 'mkv'
  /** 输出文件夹（绝对路径）；留空 = 服务默认 data/agent_out/<时间戳>/。 */
  outDir: string
  /** 输出文件名：自动填「视频名.composed.<mp4|mkv>」，可手改；扩展名跟随 mode。 */
  outName: string
  /** 仅 burn：`sub` 是硬字幕烧录前实时生成的临时 ASS，合成结束（含失败）由主进程删除。 */
  removeSubAfter?: boolean
  /** 硬字幕画质/压缩预设。缺省 balanced（H.264 CRF 22 / medium）。 */
  qualityPreset?: ComposeQualityPreset
  /** 自定义或预设解析后的编码器。 */
  encoder?: ComposeEncoder
  /** 质量档 0~51（NVENC 下作为 CQ）。 */
  crf?: number
  /** 编码预设（x264/x265: fast/medium/slow...；NVENC: p1~p7）。 */
  preset?: string
  /** 目标码率上限 kbps；0 = 不封顶（纯 CRF / CQ）。 */
  bitrate?: number
  /** 10-bit 色深（仅 libx265 / nvenc）。 */
  tenBit?: boolean
}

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
  result?: ComposeRunResult
}
