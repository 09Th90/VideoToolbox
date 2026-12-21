/**
 * 字幕翻译输入格式的单一真源。
 *
 * 与底层 Python `engine_asr_data.ASRData.from_subtitle_file` 对齐：
 * 支持 .srt / .vtt（含 YouTube 逐词 <c> 标签）/ .ass / .ssa / .json。
 */
export const TRANSLATE_INPUT_EXTS = ['srt', 'vtt', 'ass', 'ssa', 'json'] as const

export type TranslateInputExt = (typeof TRANSLATE_INPUT_EXTS)[number]

export const TRANSLATE_SUBTITLE_EXT_RE = /\.(?:srt|vtt|ass|ssa|json)$/i

export const TRANSLATE_INPUT_LABEL = '.srt / .vtt / .ass / .ssa / .json'

export function isTranslateSubtitleFile(nameOrPath: string): boolean {
  return TRANSLATE_SUBTITLE_EXT_RE.test(String(nameOrPath ?? '').trim())
}
