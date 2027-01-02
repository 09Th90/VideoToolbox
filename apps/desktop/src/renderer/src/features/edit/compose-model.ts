/**
 * 合成动作统一判据与软封装字幕来源说明（ComposePanel 按钮态与 workspace 执行前守卫共用）。
 */
import type { ComposeInputs, EditorCue } from './types'
import { baseName } from './model'

export interface ComposeTrackLike {
  cues: readonly EditorCue[]
  visible?: boolean
  kind?: 'subtitle' | 'danmaku'
}

export interface ComposeCheckResult {
  ok: boolean
  reason: string
}

export function isSoftPackSubtitlePath(value: string | null | undefined): boolean {
  return typeof value === 'string' && /\.(srt|ass)$/i.test(value.trim())
}

/**
 * 统一合成可执行判据：
 * - burn：视频非空且可见轨合并后至少有 1 条非空白文本 cue；
 * - soft / mkv：视频非空且字幕来源为有效 .srt/.ass 路径（inputs.sub 优先，缺省取激活轨 meta.path）。
 */
export function canRunComposeAction(
  inputs: Pick<ComposeInputs, 'mode' | 'video' | 'sub'>,
  previewTracks: readonly ComposeTrackLike[],
  activeTrackMetaPath?: string | null
): ComposeCheckResult {
  if (!inputs.video || !inputs.video.trim()) {
    return { ok: false, reason: '请先选择视频文件' }
  }
  if (inputs.mode === 'burn') {
    const hasText = previewTracks
      .filter((track) => track.visible !== false)
      .some((track) => track.cues.some((cue) => cue.text.trim().length > 0))
    if (!hasText) return { ok: false, reason: '当前没有可烧录的非空字幕条目' }
    return { ok: true, reason: '' }
  }
  const subPath = (inputs.sub && inputs.sub.trim() ? inputs.sub : activeTrackMetaPath ?? '').trim()
  if (!subPath) {
    return { ok: false, reason: '软封装需要已保存的 .srt 或 .ass 字幕文件（当前轨道尚未另存）' }
  }
  if (!isSoftPackSubtitlePath(subPath)) {
    if (/\.jsonl?$/i.test(subPath)) {
      return { ok: false, reason: '弹幕轨需先另存为 SRT 才能软封装，或改用硬字幕' }
    }
    return { ok: false, reason: '内嵌字幕请使用 .srt 或 .ass 文件：' + baseName(subPath) }
  }
  return { ok: true, reason: '' }
}

/** 面板内只显示必要事实的软封装字幕来源状态行。 */
export function describeSoftPackSource(
  metaPath: string | null | undefined,
  trackKind: 'subtitle' | 'danmaku' | undefined,
  tracksCount: number
): { text: string; invalid: boolean } {
  const scope = tracksCount > 1 ? '仅当前激活轨：' : ''
  if (isSoftPackSubtitlePath(metaPath)) {
    return {
      text: (tracksCount > 1 ? '软封装仅内嵌当前激活轨：' : '软封装内嵌当前轨道字幕：') + baseName(metaPath as string),
      invalid: false
    }
  }
  if (trackKind === 'danmaku' || (metaPath && /\.jsonl?$/i.test(metaPath))) {
    return { text: '弹幕轨需先另存为 SRT 才能软封装，或改用硬字幕', invalid: true }
  }
  return { text: scope + '当前字幕尚未保存为 .srt/.ass 文件，请先另存后再软封装', invalid: true }
}
