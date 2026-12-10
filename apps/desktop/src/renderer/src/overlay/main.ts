// @version 4.22.5

/**
 * 悬浮窗渲染入口（独立 HTML 入口，隔离主应用 CSS / React 树）。
 *
 * 数据流：
 * - livePlane.onLiveCues：最新 cue 快照（daemon 经主进程广播）；
 * - liveControls.onState：字号 / 穿透 / 可见性 / bounds 状态；
 * - getState() 同步读 preload 缓存，首帧即有初始字号。
 * 滚轮 ±2 字号；穿透开启时滚轮事件根本收不到（Qt 同语义，不是 bug）。
 */
import './overlay.css'
import type { LiveCue, OverlayState } from '../../../shared/types'
import {
  OVERLAY_ALPHA_DEFAULT,
  OVERLAY_COLORS,
  clampAlpha,
  deriveLines
} from './composition'

const root = document.getElementById('live-overlay-root') as HTMLElement
const historyEl = document.getElementById('ov-history') as HTMLElement
const mainEl = document.getElementById('ov-main') as HTMLElement
const subEl = document.getElementById('ov-sub') as HTMLElement

let cues: LiveCue[] = []
let state: OverlayState = window.liveControls.getState()

function render(): void {
  const lines = deriveLines(cues, state)

  historyEl.textContent = lines.history
  historyEl.style.fontSize = `${lines.historyFont}px`

  mainEl.textContent = lines.main
  mainEl.style.fontSize = `${lines.mainFont}px`
  mainEl.style.color = lines.degraded ? OVERLAY_COLORS.fgDegraded : OVERLAY_COLORS.fgMain

  subEl.textContent = lines.sub
  subEl.style.fontSize = `${lines.subFont}px`

  root.dataset.visible = state.visible ? '1' : '0'
  root.style.setProperty('--ov-alpha', String(clampAlpha(OVERLAY_ALPHA_DEFAULT)))
}

window.liveControls.onState((next) => {
  state = next
  render()
})

window.livePlane.onLiveCues((event) => {
  cues = Array.isArray(event.cues) ? event.cues : []
  render()
})

window.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault()
    window.liveControls.setFontSize(event.deltaY < 0 ? 2 : -2)
  },
  { passive: false }
)

render()
