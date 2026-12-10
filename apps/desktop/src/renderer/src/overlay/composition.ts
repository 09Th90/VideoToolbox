// @version 4.22.5

/**
 * 悬浮窗三行文案派生（纯函数；Round9 I7，口径见 live-adr.md D-5 / R-2 / R-6）。
 *
 * - history：连接符 `"  ·  "`（两空格 + 中点 + 两空格）；取排除最新终版后的最近 2 条；截 160 字；
 * - main 为空则退回 sub；sub 与 main 相同则隐藏 sub；
 * - degraded 时 main 用 #FFB86C；
 * - 字号：默认 main 32 / sub 25 / history = max(12, sub−6)；main 14–72、sub = max(12, main−7) 由主进程钳制。
 */
import type { LiveCue, OverlayState } from '../../../shared/types'

/** history 行连接符（R-2，逐字冻结）。 */
export const HISTORY_CONNECTOR = '  ·  '
/** history 行最大字符数。 */
export const HISTORY_MAX_CHARS = 160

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
  history: string
  main: string
  sub: string
  degraded: boolean
  mainFont: number
  subFont: number
  historyFont: number
}

export function clampAlpha(alpha: number): number {
  const num = Number(alpha)
  if (!Number.isFinite(num)) return OVERLAY_ALPHA_DEFAULT
  return Math.max(OVERLAY_ALPHA_MIN, Math.min(OVERLAY_ALPHA_MAX, num))
}

/** 由最新 cue 快照 + 悬浮窗状态派生三行显示内容。 */
export function deriveLines(cues: LiveCue[], state: OverlayState): OverlayLines {
  const mainFont = typeof state.fontMain === 'number' && state.fontMain > 0 ? state.fontMain : 32
  const subFont =
    typeof state.fontSub === 'number' && state.fontSub > 0 ? state.fontSub : Math.max(12, mainFont - 7)
  const historyFont = Math.max(12, subFont - 6)

  const latest = cues[cues.length - 1]
  if (!latest) {
    return { history: '', main: '', sub: '', degraded: false, mainFont, subFont, historyFont }
  }

  let main = typeof latest.main === 'string' ? latest.main : ''
  const rawSub = typeof latest.sub === 'string' ? latest.sub : ''
  // main 空则退回 sub。
  if (!main) main = rawSub
  // sub 与 main 相同则隐藏 sub。
  const sub = rawSub === main ? '' : rawSub

  // history：排除最新终版后的最近 2 条终版（非 interim）。
  const finals = cues.filter((cue) => !cue.interim)
  const historyCues = finals.slice(0, -1).slice(-2)
  let history = historyCues
    .map((cue) => cue.main || cue.sub)
    .filter((text) => text.length > 0)
    .join(HISTORY_CONNECTOR)
  if (history.length > HISTORY_MAX_CHARS) {
    history = history.slice(0, HISTORY_MAX_CHARS)
  }

  return { history, main, sub, degraded: latest.degraded === true, mainFont, subFont, historyFont }
}
