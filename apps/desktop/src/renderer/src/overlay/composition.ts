// @version 4.24.0

/**
 * 悬浮窗两行文案派生（纯函数；2026-12-11 二改：双语两行，去掉上一句 history 行）。
 *
 * - 第一行 main：当前句译文（与 Cue.main 一致）；为空时退回原文；
 * - 第二行 sub：原文；与 main 相同则隐藏；
 * - degraded 时 main 用 #FFB86C；
 * - 字号：默认 main 32 / sub 25；main 14–72、sub = max(12, main−7) 由主进程钳制。
 */
import type { LiveCue, OverlayState } from '../../../shared/types'

export const OVERLAY_COLORS = {
  bg: '#101010',
  fgMain: '#FFFFFF',
  fgSub: '#9CDCFE',
  fgDegraded: '#FFB86C'
} as const

export const OVERLAY_ALPHA_DEFAULT = 0.88
export const OVERLAY_ALPHA_MIN = 0.3
export const OVERLAY_ALPHA_MAX = 1

export interface OverlayLines {
  main: string
  sub: string
  degraded: boolean
  mainFont: number
  subFont: number
}

export function clampAlpha(alpha: number): number {
  const num = Number(alpha)
  if (!Number.isFinite(num)) return OVERLAY_ALPHA_DEFAULT
  return Math.max(OVERLAY_ALPHA_MIN, Math.min(OVERLAY_ALPHA_MAX, num))
}

/** 由最新 cue 快照 + 悬浮窗状态派生两行显示内容。 */
export function deriveLines(cues: LiveCue[], state: OverlayState): OverlayLines {
  const mainFont = typeof state.fontMain === 'number' && state.fontMain > 0 ? state.fontMain : 32
  const subFont =
    typeof state.fontSub === 'number' && state.fontSub > 0 ? state.fontSub : Math.max(12, mainFont - 7)

  const latest = cues[cues.length - 1]
  if (!latest) {
    return { main: '', sub: '', degraded: false, mainFont, subFont }
  }

  let main = typeof latest.main === 'string' ? latest.main : ''
  const rawSub = typeof latest.sub === 'string' ? latest.sub : ''
  // main 空则退回 sub。
  if (!main) main = rawSub
  // sub 与 main 相同则隐藏 sub。
  const sub = rawSub === main ? '' : rawSub

  return { main, sub, degraded: latest.degraded === true, mainFont, subFont }
}
