/**
 * 编辑域契约：编辑 / 样式 DTO，以及编辑功能持有的播放器命令 DTO。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */
import type {
  PlayerDropPayload,
  PlayerPointerPayload,
  PlayerRectPayload,
  PlayerStatePayload
} from '../player-contract'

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
  remaining?: number
}

/** editor.load 成功载荷（style 读 subtitle_style.json，缺省 ASS_DEFAULT_STYLE）。 */
export interface EditorLoadPayload {
  cues: EditorCue[]
  meta: EditorMeta
  style: AssStyle
  stats: EditorStats
  kind?: 'subtitle' | 'danmaku'
  warnings?: string[]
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

/** 多轨导出 / 预览的渲染单元：一条轨道自己的 cues 与样式（kind 仅用于标识）。 */
export interface EditorStyleTrack {
  cues: EditorCue[]
  style?: AssStyle | null
  kind?: 'subtitle' | 'danmaku'
}

export interface EditorSaveOptions {
  /** 目标文件绝对路径；export-srt + speakerMode=split 时为输出目录。 */
  file: string
  cues: EditorCue[]
  meta: EditorSaveMeta
  mode: 'save' | 'export-srt' | 'export-ass'
  speakerMode?: 'merged' | 'split'
  style?: AssStyle
  /** export-ass 多轨：每条轨道各自携带 cues + 独立样式（弹幕轨 / 多条字幕轨互不串样式）。 */
  tracks?: EditorStyleTrack[]
  persistStyle?: boolean
  /** 按轨持久化样式：仅写侧车，不改全局默认样式。 */
  persistStyleFor?: string
}

/** edit:save 结果；.bak 首次覆盖才留（已有同名 .bak 时 bakCreated=false）。 */
export interface AssRenderStats {
  rendered: number
  total: number
  delayed: number
  lanes: number
  maxDelaySec: number
}

export type EditorSaveResult =
  | {
      ok: true
      status: 'ok'
      files: EditorSaveFileEntry[]
      bakCreated: boolean
      encoding?: 'utf-8' | 'utf-8-sig'
      assStats?: AssRenderStats
      error: null
    }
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
      indexMap?: number[]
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
 * 多轨（v4.29）：`tracks` 携带每条可见轨道各自的 cues + 独立样式（daemon 侧
 * render_ass_tracks 逐轨生成独立 ASS Style，弹幕 / 字幕 / 多条字幕轨互不串样式）；
 * 同时附带合并后的 `cues` + 当前样式，兼容旧版主进程 / daemon 的单轨载荷。
 */
export interface PlayerSubTrack extends EditorStyleTrack {
  id?: string
  cues: EditorCue[]
  style: AssStyle | null
}

export type PlayerCommandAction =
  | { action: 'load'; file: string }
  | { action: 'play' }
  | { action: 'pause' }
  | { action: 'seek'; ms: number; exact?: boolean }
  | { action: 'step'; n: number }
  | { action: 'speed'; rate: number }
  | { action: 'close' }
  | { action: 'sub'; cues: EditorCue[]; style: AssStyle | null; tracks?: PlayerSubTrack[] }
  | { action: 'sub'; tracks: PlayerSubTrack[]; cues?: undefined; style?: undefined }

/**
 * player:command 结果：无 partial（命令要么受理要么失败）；
 * timeout 可重试；daemon 未配置 / 启动失败不重试。
 */
export type PlayerCommandResult =
  | {
      ok: true
      status: 'ok'
      gen?: number
      attached?: boolean
      delayedCount?: number
      renderedCount?: number
      nCues?: number
      err?: string
      error: null
    }
  | { ok: false; status: 'failed' | 'timeout'; error: PlayerServiceError }
