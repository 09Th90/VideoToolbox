
/**
 * 转录页偏好（识别语言 / 输出格式 / 引擎档位 / 声纹筛选）的单一来源。
 *
 * 冻结自旧 Python v3.4.0 口径（旧 Qt 源码已归档到 `archive/qt-ui-v4.26.1`，本文件为现行 TS 契约）：
 * - 语言：原 `vt_engine_ui/transcription_interface.py` 的 `ASR_LANG_LABELS`（19 项，顺序与拼写照抄；
 *   原程序里「日本語」「Italian」这类混写是有意保留的历史标签，不擅自改成统一中文）。
 * - 输出格式：`vt_engine/entities.py` 的 `TranscribeOutputFormatEnum`（SRT / ASS / VTT / TXT / All）。
 * - 引擎档位：原 `vt_engine_ui/_seams.py` 的 `TM_DISPLAY_LOCAL` / `TM_DISPLAY_CLOUD`（本地 / 云端）。
 *
 * 这里只放纯函数与常量，主进程与渲染层共用，便于差分门禁直接比对。
 */

/** 识别语言标签，顺序即下拉顺序；第 0 项是「自动检测」。 */
export const TRANSCRIBE_LANGUAGE_LABELS = [
  '自动检测',
  '中文',
  '英语',
  '日本語',
  '韩语',
  '粤语',
  '法语',
  '德语',
  '西班牙语',
  '俄语',
  '葡萄牙语',
  '土耳其语',
  'Italian',
  'Polish',
  'Dutch',
  'Arabic',
  'Indonesian',
  'Thai',
  'Vietnamese'
] as const

export type TranscribeLanguageLabel = (typeof TRANSCRIBE_LANGUAGE_LABELS)[number]

/** 语言缺省值：Python `_saved_language()` 读不到时回落到「自动检测」。 */
export const DEFAULT_TRANSCRIBE_LANGUAGE: TranscribeLanguageLabel = '自动检测'

/** 输出格式，顺序与 `TranscribeOutputFormatEnum` 定义一致。 */
export const TRANSCRIBE_OUTPUT_FORMATS = ['SRT', 'ASS', 'VTT', 'TXT', 'All'] as const

export type TranscribeOutputFormat = (typeof TRANSCRIBE_OUTPUT_FORMATS)[number]

export const DEFAULT_TRANSCRIBE_OUTPUT_FORMAT: TranscribeOutputFormat = 'SRT'

/** 引擎档位：本地 = 本机 faster-whisper 模型，云端 = 设置页填的服务商接口。 */
export const TRANSCRIBE_ENGINE_MODES = [
  { value: 'local', label: '本地' },
  { value: 'service', label: '云端' }
] as const

export type TranscribeEngineMode = (typeof TRANSCRIBE_ENGINE_MODES)[number]['value']

/**
 * 语言标签归一。
 *
 * 原程序的做法是：保存过的标签若不在下拉里就「插回列表第 1 位」，按钮显示真值而不是
 * 静默改写。因此这里保留未知但非空的历史标签，只在空值时回落到自动检测。
 */
export function normalizeLanguageLabel(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  return value || DEFAULT_TRANSCRIBE_LANGUAGE
}

/** 语言下拉选项：历史标签不在标准表里时插到「自动检测」之后，保证当前值可选。 */
export function languageOptions(current: string): Array<{ value: string; label: string }> {
  const label = normalizeLanguageLabel(current)
  const labels = [...TRANSCRIBE_LANGUAGE_LABELS] as string[]
  if (!labels.includes(label)) labels.splice(1, 0, label)
  return labels.map((item) => ({ value: item, label: `语言：${item}` }))
}

export function isTranscribeOutputFormat(value: unknown): value is TranscribeOutputFormat {
  return typeof value === 'string' && (TRANSCRIBE_OUTPUT_FORMATS as readonly string[]).includes(value)
}

/** 输出格式归一：非法值回落到 SRT（Python 默认值），大小写与别名照原样收口。 */
export function normalizeOutputFormat(raw: unknown): TranscribeOutputFormat {
  if (isTranscribeOutputFormat(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (isTranscribeOutputFormat(trimmed)) return trimmed
    const upper = trimmed.toUpperCase()
    if (upper === 'ALL') return 'All'
    if (isTranscribeOutputFormat(upper)) return upper
  }
  return DEFAULT_TRANSCRIBE_OUTPUT_FORMAT
}

export function isTranscribeEngineMode(value: unknown): value is TranscribeEngineMode {
  return value === 'local' || value === 'service'
}

/** ASR 模式 → 显示标签（本地 / 云端）；未知值按云端显示，与 Python 的 `asr_mode_of()` 兜底一致。 */
export function engineModeLabel(mode: string): string {
  return mode === 'local' ? '本地' : '云端'
}

/** 转录页持久化分区：只放「不属于 ASR 服务商」的两项，语言与档位仍写 asr 分区。 */
export interface TranscribeSection {
  outputFormat: TranscribeOutputFormat
  /** 本次任务是否按勾选的声纹名单筛选（默认关）。 */
  voiceprintAutoFilter: boolean
}


