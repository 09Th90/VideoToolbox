// @version 4.24.0

/**
 * 悬浮窗渲染入口（独立 HTML 入口，隔离主应用 CSS / React 树）。
 *
 * 数据流：
 * - livePlane.onLiveCues：最新 cue 快照（daemon 经主进程广播；首显 / 重载由主进程补发缓存）；
 * - liveControls.onState：字号 / 穿透 / 可见性 / bounds 状态；
 * - getState() 同步读 preload 缓存，首帧即有初始字号。
 *
 * 几何（2026-12-11 修复显示裁切 / 无法缩放）：
 * - 高度：每次渲染后量 #ov-content + 内边距，经 reportContentHeight 报给主进程；
 *   主进程 setBounds 自动长高（长句换行不再被裁），空内容不上报、保持上次高度；
 * - 位置：顶部 14px 拖拽条走原生 -webkit-app-region: drag（不依赖指针事件），
 *   卡片其余区域自绘 pointer 拖动 → moveBy(dx, dy)；
 * - 宽度：左右 10px 边条 + 底部 18px 斜角把手 pointer 拖动 → resizeWidth(delta, anchor)；
 *   穿透态收不到指针事件（右键菜单同样失效）；
 * - 滚轮 ±2 字号；穿透开启时滚轮事件根本收不到（Qt 同语义，不是 bug）。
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
const content = document.getElementById('ov-content') as HTMLElement
const mainEl = document.getElementById('ov-main') as HTMLElement
const subEl = document.getElementById('ov-sub') as HTMLElement

let cues: LiveCue[] = []
let state: OverlayState = window.liveControls.getState()

/* ---------------- 高度上报（唯一真实高度来源） ---------------- */

let hasContent = false
let lastReportedHeight = -1
let reportScheduled = false
let reportForce = false

/** 内容自然高度 + 卡片上下内边距（与主进程 OVERLAY_PADDING_Y 口径一致，但以实测为准）。 */
function measureContentHeight(): number {
  const style = window.getComputedStyle(root)
  const padTop = Number.parseFloat(style.paddingTop) || 0
  const padBottom = Number.parseFloat(style.paddingBottom) || 0
  return Math.ceil(content.getBoundingClientRect().height + padTop + padBottom)
}

function scheduleHeightReport(force = false): void {
  if (force) reportForce = true
  if (reportScheduled) return
  reportScheduled = true
  requestAnimationFrame(() => {
    const forced = reportForce
    reportForce = false
    reportScheduled = false
    // 隐藏态不上报：主进程会忽略，且会把 lastReportedHeight 记脏，重新显示时不补报。
    if (!hasContent || !state.visible) return
    const height = measureContentHeight()
    if (height <= 0) return
    if (!forced && Math.abs(height - lastReportedHeight) <= 1) return
    lastReportedHeight = height
    window.liveControls.reportContentHeight(height)
  })
}

function render(): void {
  const lines = deriveLines(cues, state)

  mainEl.textContent = lines.main
  mainEl.style.fontSize = `${lines.mainFont}px`
  mainEl.style.color = lines.degraded ? OVERLAY_COLORS.fgDegraded : OVERLAY_COLORS.fgMain

  subEl.textContent = lines.sub
  subEl.style.fontSize = `${lines.subFont}px`

  root.dataset.visible = state.visible ? '1' : '0'
  root.style.setProperty('--ov-alpha', String(clampAlpha(OVERLAY_ALPHA_DEFAULT)))

  hasContent = Boolean(lines.main || lines.sub)
  scheduleHeightReport()
}

/* ---------------- 拖动 / 拖宽（自绘，透明窗原生 resize 不可靠） ---------------- */

type DragKind = 'move' | 'left' | 'right'

interface DragState {
  kind: DragKind
  pointerId: number
  lastX: number
  lastY: number
}

let drag: DragState | null = null
let pendingDx = 0
let pendingDy = 0
let pendingDw = 0
let flushRaf = 0

function flushDrag(): void {
  if (!drag) {
    pendingDx = 0
    pendingDy = 0
    pendingDw = 0
    return
  }
  if (drag.kind === 'move') {
    if (pendingDx !== 0 || pendingDy !== 0) window.liveControls.moveBy(pendingDx, pendingDy)
  } else if (pendingDw !== 0) {
    // 拖左边缘 → 固定右边缘；拖右边缘 → 固定左边缘。
    window.liveControls.resizeWidth(pendingDw, drag.kind === 'left' ? 'right' : 'left')
  }
  pendingDx = 0
  pendingDy = 0
  pendingDw = 0
}

function scheduleFlush(): void {
  if (flushRaf) return
  flushRaf = requestAnimationFrame(() => {
    flushRaf = 0
    flushDrag()
  })
}

function beginDrag(kind: DragKind, event: PointerEvent): void {
  if (event.button !== 0 || drag) return
  drag = { kind, pointerId: event.pointerId, lastX: event.screenX, lastY: event.screenY }
  if (kind === 'move') root.classList.add('ov-dragging')
  try {
    ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
  } catch {
    // 个别环境不支持 pointer capture：降级为窗口内拖动。
  }
  event.preventDefault()
}

function endDrag(event?: PointerEvent): void {
  if (!drag) return
  if (event && event.pointerId !== drag.pointerId) return
  flushDrag()
  root.classList.remove('ov-dragging')
  drag = null
}

window.addEventListener('pointermove', (event) => {
  if (!drag || event.pointerId !== drag.pointerId) return
  // Electron 的 screenX/screenY 在 focusable:false 的透明置顶窗上偶发为 0；
  // movementX/Y 是浏览器给的指针增量，优先用它，screen 差值兜底。
  const moveX = Number.isFinite(event.movementX) ? event.movementX : 0
  const moveY = Number.isFinite(event.movementY) ? event.movementY : 0
  const dx = moveX || event.screenX - drag.lastX
  const dy = moveY || event.screenY - drag.lastY
  if (dx === 0 && dy === 0) return
  drag.lastX = event.screenX
  drag.lastY = event.screenY
  if (drag.kind === 'move') {
    pendingDx += dx
    pendingDy += dy
  } else if (drag.kind === 'left') {
    pendingDw -= dx
  } else {
    pendingDw += dx
  }
  scheduleFlush()
})

window.addEventListener('pointerup', (event) => endDrag(event))
window.addEventListener('pointercancel', (event) => endDrag(event))

root.addEventListener('pointerdown', (event) => beginDrag('move', event))

for (const handle of Array.from(
  document.querySelectorAll<HTMLElement>('.ov-resize, .ov-corner')
)) {
  const edge: DragKind = handle.dataset['edge'] === 'left' ? 'left' : 'right'
  handle.addEventListener('pointerdown', (event) => beginDrag(edge, event))
}

/* ---------------- 订阅 ---------------- */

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

// 窗口尺寸（主进程 setBounds / 回底部 / 系统 DPI 变化）后强制重新结算高度：
// 尺寸变化可能来自主进程（如"回到屏幕底部"把高度收回最小），即使内容高度没变也必须补报，
// 否则 lastReportedHeight 相等会被去抖掉，窗口停在过小高度上裁字。
window.addEventListener('resize', () => scheduleHeightReport(true))

render()
