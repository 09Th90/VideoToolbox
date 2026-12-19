// @version 4.26.1

/**
 * live 独立悬浮窗（Overlay BrowserWindow；Round9 I7，2026-12-11 修复显示裁切 / 无法缩放）。
 *
 * 冻结口径（docs/round9/live-adr.md 附录 A / D-5 / R-2 / R-6）：
 * - 顶层独立窗口：transparent / frame=false / focusable=false / skipTaskbar /
 *   alwaysOnTop='screen-saver' / hasShadow=false；showInactive() 显示，不抢焦点；
 * - 穿透：setIgnoreMouseEvents(true, { forward: false })（D-3 冻结口径）；开启后滚轮 / 拖拽 / 右键
 *   全部失效（Qt 同语义，不是 bug）；穿透状态主进程记账并随 overlay:state 广播
 *   （Electron 33 无 isIgnoreMouseEvents() getter，不能回读）；
 * - 字号：±2 微调；main 钳 14–72；sub = max(12, main−7)；history = max(12, sub−6)；
 * - 默认位置：光标所在 display 的 workArea 底部居中，margin 40；
 *   宽 = min(屏宽×0.8（比例钳 0.3–1）, 屏宽−40)；
 * - 高度：以渲染层实测内容高度为准（overlay:content-height），主进程只做钳制与锚定；
 *   minHeight = (history + main + sub) × 1.3 + 行距 8 + 上下内边距 52（与 overlay.css 对齐）；
 * - 尺寸：左右边缘拖拽 / 页面按钮 → overlay:resize-width（delta + anchor）；高度自动；
 * - 拖动：渲染层 pointer 拖动 → overlay:move-by（dx/dy 增量），落盘 bounds（节流）；
 * - 拖动后落盘 bounds（move 事件节流）；「回到屏幕底部」= 清 bounds 回默认；
 * - 状态持久化 live_overlay.json：主进程单写、原子写（mkdir + write tmp + rename）；
 *   路径走既有数据根解析，VT_OVERLAY_STATE_FILE 环境变量覆盖（测试临时路径）；
 * - close 只 hide，不销毁；窗口懒创建，首显前不建窗；退出时 dispose 销毁。
 */
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, screen } from 'electron'

import type {
  LiveCuesEvent,
  OverlayBounds,
  OverlayResizeAnchor,
  OverlayState
} from '../../shared/types'
import {
  LIVE_EVENT_CHANNELS,
  OVERLAY_EVENT_CHANNELS,
  OVERLAY_SEND_CHANNELS
} from '../../shared/live-contract'
import { sendToWindow } from './window-send'

/** 字号常量（D-5）。 */
export const OVERLAY_FONT_MAIN_DEFAULT = 32
export const OVERLAY_FONT_SUB_DEFAULT = 25
export const OVERLAY_FONT_MAIN_MIN = 14
export const OVERLAY_FONT_MAIN_MAX = 72
export const OVERLAY_FONT_SUB_MIN = 12
export const OVERLAY_FONT_STEP = 2

/** 默认布局常量。 */
export const OVERLAY_MARGIN_PX = 40
export const OVERLAY_WIDTH_RATIO = 0.8
export const OVERLAY_WIDTH_RATIO_MIN = 0.3
export const OVERLAY_WIDTH_RATIO_MAX = 1
/** 与 overlay.css 的 line-height: 1.3 对齐（不一致会直接裁字）。 */
export const OVERLAY_LINE_HEIGHT = 1.3
/** 上下内边距合计（CSS 26 + 26）。 */
export const OVERLAY_PADDING_Y = 52
/** 两行之间的行距（CSS #ov-content gap: 4px）。 */
export const OVERLAY_GAP_Y = 4
/** 用户拖拽的最小宽度。 */
export const OVERLAY_MIN_WIDTH = 320
/** 内容高度上限相对工作区的余量（给屏幕边缘留呼吸）。 */
export const OVERLAY_HEIGHT_SCREEN_GAP = 80

/** 状态文件覆盖环境变量（测试临时路径）。 */
export const OVERLAY_STATE_FILE_ENV = 'VT_OVERLAY_STATE_FILE'
/** 数据根覆盖环境变量（同 download-queue 口径）。 */
const DATA_ROOT_ENV = 'VT_DATA_ROOT'

/** 首帧补发的字幕条数上限（悬浮层只用最近一条）。 */
const CUE_REPLAY_LIMIT = 8

/** 持久化状态（fontSub 由 main 派生，不入库）。 */
interface OverlayPersisted {
  fontMain: number
  clickThrough: boolean
  bounds: OverlayBounds | null
}

/** 纯几何用的工作区矩形（Electron screen.workArea 同形）。 */
export interface OverlayWorkArea {
  x: number
  y: number
  w: number
  h: number
}

export interface LiveOverlayDeps {
  /** 主进程日志出口。 */
  log?: (scope: string, text: string, level?: 'info' | 'warn' | 'error') => void
  /** 注入状态文件路径（测试临时路径；生产走数据根解析）。 */
  stateFilePath?: string
  /** 注入 preload 路径（测试可覆盖）。 */
  preloadPath?: string
  /** 注入 renderer 基址（dev / 测试用）；生产从 __dirname 解析。 */
  rendererBase?: string
}

type StateListener = (state: OverlayState) => void

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** sub = max(12, main−7)（R-6）。 */
export function deriveSubFont(mainFont: number): number {
  return Math.max(OVERLAY_FONT_SUB_MIN, mainFont - 7)
}

/** main 钳 14–72。 */
export function clampMainFont(mainFont: number): number {
  const num = Math.floor(Number(mainFont))
  if (!Number.isFinite(num)) return OVERLAY_FONT_MAIN_DEFAULT
  return clamp(num, OVERLAY_FONT_MAIN_MIN, OVERLAY_FONT_MAIN_MAX)
}

/** 两行（原文 + 译文）+ 内边距的最小窗口高度（字号变化 / 回底部 / 首次显示用；真实高度由渲染层实测）。 */
export function computeMinHeight(mainFont: number): number {
  const sub = deriveSubFont(mainFont)
  return Math.round((mainFont + sub) * OVERLAY_LINE_HEIGHT) + OVERLAY_GAP_Y + OVERLAY_PADDING_Y
}

/** 宽度钳制：不小于 OVERLAY_MIN_WIDTH，也不超过工作区宽。 */
export function clampOverlayWidth(width: number, workAreaWidth: number): number {
  const max = Math.max(1, Math.round(workAreaWidth))
  const min = Math.min(OVERLAY_MIN_WIDTH, max)
  const num = Math.round(Number(width))
  if (!Number.isFinite(num)) return min
  return clamp(num, min, max)
}

/** 宽度增量结果（纯函数）：anchor 决定哪条边固定，返回值始终落在工作区内。 */
export function resizedBounds(
  bounds: OverlayBounds,
  delta: number,
  anchor: OverlayResizeAnchor,
  wa: OverlayWorkArea
): OverlayBounds {
  const step = Math.round(Number(delta))
  if (!Number.isFinite(step) || step === 0) return { ...bounds }
  const nextW = clampOverlayWidth(bounds.w + step, wa.w)
  const diff = bounds.w - nextW
  const shift = anchor === 'left' ? 0 : anchor === 'right' ? diff : Math.round(diff / 2)
  const x = clamp(Math.round(bounds.x + shift), wa.x, Math.max(wa.x, wa.x + wa.w - nextW))
  return { x, y: bounds.y, w: nextW, h: bounds.h }
}

/** 位置增量结果（纯函数）：至少保留 120×48 在屏内，纵向不允许越过顶边。 */
export function movedBounds(
  bounds: OverlayBounds,
  dx: number,
  dy: number,
  wa: OverlayWorkArea
): OverlayBounds {
  const stepX = Math.round(Number(dx))
  const stepY = Math.round(Number(dy))
  if (!Number.isFinite(stepX) || !Number.isFinite(stepY)) return { ...bounds }
  const minVisibleX = Math.min(120, bounds.w)
  const minVisibleY = Math.min(48, bounds.h)
  const x = clamp(
    Math.round(bounds.x + stepX),
    wa.x - bounds.w + minVisibleX,
    wa.x + wa.w - minVisibleX
  )
  const y = clamp(
    Math.round(bounds.y + stepY),
    wa.y,
    Math.max(wa.y, wa.y + wa.h - minVisibleY)
  )
  return { x, y, w: bounds.w, h: bounds.h }
}

/**
 * 内容高度适配（纯函数）：按窗口在屏幕上半 / 下半决定保顶边还是保底边，
 * 避免字幕条刷新时整条上下跳。
 */
export function fittedBounds(
  bounds: OverlayBounds,
  contentHeight: number,
  minHeight: number,
  maxHeight: number,
  wa: OverlayWorkArea
): OverlayBounds {
  const measured = Math.ceil(Number(contentHeight))
  if (!Number.isFinite(measured) || measured <= 0) return { ...bounds }
  const upper = Math.max(minHeight, Math.min(maxHeight, wa.h))
  const nextH = clamp(measured, minHeight, upper)
  if (Math.abs(nextH - bounds.h) <= 1) return { ...bounds }
  const bottomAnchored = bounds.y + bounds.h / 2 >= wa.y + wa.h / 2
  const rawY = bottomAnchored ? bounds.y + (bounds.h - nextH) : bounds.y
  const y = clamp(Math.round(rawY), wa.y, Math.max(wa.y, wa.y + wa.h - nextH))
  return { x: bounds.x, y, w: bounds.w, h: nextH }
}

function validBounds(value: unknown): OverlayBounds | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const x = Number(record.x)
  const y = Number(record.y)
  const w = Number(record.w)
  const h = Number(record.h)
  if (![x, y, w, h].every((n) => Number.isFinite(n) && n >= 0)) return null
  return { x, y, w, h }
}

export class LiveOverlayManager {
  private readonly deps: LiveOverlayDeps
  private win: BrowserWindow | null = null
  private readonly listeners = new Set<StateListener>()
  private fontMain: number = OVERLAY_FONT_MAIN_DEFAULT
  private clickThrough = false
  private bounds: OverlayBounds | null = null
  private visible = false
  /** 程序化 setBounds 期间抑制拖动落盘。 */
  private suppressMovePersist = false
  private persistTimer: NodeJS.Timeout | null = null
  private disposed = false
  /** 最近一帧字幕快照：窗口懒创建 / 重新显示时补发，避免首帧空白。 */
  private lastCues: LiveCuesEvent | null = null

  constructor(deps: LiveOverlayDeps = {}) {
    this.deps = deps
    this.restorePersisted()
  }

  /* ---------------- 状态快照 ---------------- */

  getState(): OverlayState {
    return {
      visible: this.visible,
      clickThrough: this.clickThrough,
      fontMain: this.fontMain,
      fontSub: deriveSubFont(this.fontMain),
      bounds: this.bounds ? { ...this.bounds } : null
    }
  }

  onState(listener: StateListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private broadcast(): void {
    const state = this.getState()
    for (const listener of this.listeners) {
      try {
        listener(state)
      } catch (error) {
        this.log('error', `[overlay] 状态订阅回调异常：${(error as Error).message}`)
      }
    }
    if (this.win && !this.win.isDestroyed()) {
      sendToWindow(this.win, OVERLAY_EVENT_CHANNELS.state, state)
    }
  }

  /* ---------------- 窗口懒创建 ---------------- */

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win

    const preloadPath =
      this.deps.preloadPath ?? path.join(__dirname, '../preload/index.js')

    const win = new BrowserWindow({
      width: 480,
      height: computeMinHeight(OVERLAY_FONT_MAIN_DEFAULT),
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      // 透明无边框窗在 Windows 上原生 resize 不可靠：尺寸改走页面热区 + setBounds。
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false
      }
    })

    this.win = win
    // 置顶层级 screen-saver（D-5）；options 布尔位先开，层级经 setAlwaysOnTop 设置。
    win.setAlwaysOnTop(true, 'screen-saver')

    // close 只 hide（窗口生命周期归主进程；不销毁）。
    win.on('close', (event) => {
      if (!this.disposed) {
        event.preventDefault()
        this.hide()
      }
    })

    // 拖动 / 系统移动后落盘 bounds（节流；程序化定位期间抑制）。
    win.on('move', () => {
      if (this.suppressMovePersist || this.disposed) return
      const rect = win.getBounds()
      this.bounds = { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
      this.schedulePersist()
      this.broadcast()
    })

    // 右键菜单：拖动提示 / 回底部 / 切换穿透 / 字号±2 / 宽度±80 / 隐藏。
    win.webContents.on('context-menu', () => {
      this.popupMenu()
    })

    // 顶部拖拽条属于非客户区（app-region: drag），右键走 system-context-menu，
    // 不拦的话会弹系统菜单而不是我们的尺寸菜单。
    win.on('system-context-menu', (event) => {
      event.preventDefault()
      this.popupMenu()
    })

    // 首帧加载完成后先推一帧状态 + 最近字幕，preload 侧同步缓存据此初始化。
    win.webContents.once('did-finish-load', () => {
      this.broadcast()
      this.sendCachedCues()
    })

    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) {
      void win.loadURL(`${devUrl.replace(/\/$/, '')}/overlay.html`)
    } else {
      const base = this.deps.rendererBase ?? path.join(__dirname, '../renderer')
      void win.loadFile(path.join(base, 'overlay.html'))
    }

    return win
  }

  private popupMenu(): void {
    const state = this.getState()
    const menu = Menu.buildFromTemplate([
      { label: '顶部横条 / 卡片都可拖动 · 左右边缘调宽', enabled: false },
      { type: 'separator' },
      { label: '回到屏幕底部', click: () => this.moveToBottom() },
      {
        label: '鼠标穿透',
        type: 'checkbox',
        checked: state.clickThrough,
        click: () => this.setClickThrough(!this.clickThrough)
      },
      { label: '字号 +2', click: () => this.setFontSize(OVERLAY_FONT_STEP) },
      { label: '字号 −2', click: () => this.setFontSize(-OVERLAY_FONT_STEP) },
      { label: '宽度 +80', click: () => this.resizeWidth(80, 'center') },
      { label: '宽度 −80', click: () => this.resizeWidth(-80, 'center') },
      { type: 'separator' },
      { label: '隐藏', click: () => this.hide() }
    ])
    const win = this.win
    if (win && !win.isDestroyed()) menu.popup({ window: win })
  }

  /* ---------------- 布局计算 ---------------- */

  /** 两行（原文 + 译文）+ 内边距的最小高度（与 overlay.css 的盒模型逐项对齐）。 */
  private minHeight(): number {
    return computeMinHeight(this.fontMain)
  }

  /** 当前窗口几何：优先记账值，其次真实窗口（含用户 / 系统移动）。 */
  private currentBounds(): OverlayBounds | null {
    if (this.bounds) return { ...this.bounds }
    const win = this.win
    if (!win || win.isDestroyed()) return null
    const rect = win.getBounds()
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
  }

  /** 目标几何所在 display 的 workArea；无 Electron screen（headless 单测）时退化为自身矩形。 */
  private workAreaFor(bounds: OverlayBounds): OverlayWorkArea {
    if (screen && typeof screen.getDisplayMatching === 'function') {
      const display = screen.getDisplayMatching({
        x: bounds.x,
        y: bounds.y,
        width: bounds.w,
        height: bounds.h
      })
      const wa = display.workArea
      return { x: wa.x, y: wa.y, w: wa.width, h: wa.height }
    }
    return { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
  }

  /** 光标所在 display 的 workArea 底部居中默认 bounds。 */
  private defaultBounds(): OverlayBounds {
    const point = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(point)
    const wa = display.workArea
    const ratio = clamp(OVERLAY_WIDTH_RATIO, OVERLAY_WIDTH_RATIO_MIN, OVERLAY_WIDTH_RATIO_MAX)
    const width = Math.min(Math.round(wa.width * ratio), wa.width - OVERLAY_MARGIN_PX)
    const height = this.minHeight()
    const x = Math.round(wa.x + (wa.width - width) / 2)
    const y = Math.round(wa.y + wa.height - height - OVERLAY_MARGIN_PX)
    const clampedX = clamp(x, wa.x, Math.max(wa.x, wa.x + wa.width - width))
    const clampedY = clamp(y, wa.y, Math.max(wa.y, wa.y + wa.height - height))
    return { x: clampedX, y: clampedY, w: width, h: height }
  }

  /** 换分辨率 / 拔显示器后的可见性兜底：几乎不在任何屏内就回默认底部。 */
  private ensureVisible(bounds: OverlayBounds): OverlayBounds {
    const displays = typeof screen?.getAllDisplays === 'function' ? screen.getAllDisplays() : []
    const area = Math.max(1, bounds.w * bounds.h)
    let visibleArea = 0
    for (const display of displays) {
      const wa = display.workArea
      const ix = Math.max(
        0,
        Math.min(bounds.x + bounds.w, wa.x + wa.width) - Math.max(bounds.x, wa.x)
      )
      const iy = Math.max(
        0,
        Math.min(bounds.y + bounds.h, wa.y + wa.height) - Math.max(bounds.y, wa.y)
      )
      visibleArea = Math.max(visibleArea, ix * iy)
    }
    if (displays.length > 0 && visibleArea / area < 0.35) return this.defaultBounds()
    if (displays.length === 0) return { ...bounds }

    const wa = this.workAreaFor(bounds)
    const w = Math.min(bounds.w, wa.w)
    const h = Math.min(bounds.h, wa.h)
    const x = clamp(bounds.x, wa.x, Math.max(wa.x, wa.x + wa.w - w))
    const y = clamp(bounds.y, wa.y, Math.max(wa.y, wa.y + wa.h - h))
    return { x, y, w, h }
  }

  private applyBounds(bounds: OverlayBounds): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    this.suppressMovePersist = true
    // Electron setBounds 键名为 width/height；OverlayBounds 持久化形状为 w/h（A.8）。
    win.setBounds({ x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h })
    this.suppressMovePersist = false
  }

  /* ---------------- 对外命令 ---------------- */

  show(): void {
    if (this.disposed) return
    const win = this.ensureWindow()
    const desired = this.bounds ? this.ensureVisible(this.bounds) : this.defaultBounds()
    this.bounds = desired
    this.applyBounds(desired)
    win.setIgnoreMouseEvents(this.clickThrough, { forward: false })
    // showInactive：不抢焦点（focusable=false 双保险）。
    win.showInactive()
    this.visible = true
    this.sendCachedCues()
    this.broadcast()
  }

  hide(): void {
    this.visible = false
    if (this.win && !this.win.isDestroyed()) this.win.hide()
    this.broadcast()
  }

  setClickThrough(enabled: boolean): void {
    this.clickThrough = enabled === true
    if (this.win && !this.win.isDestroyed()) {
      this.win.setIgnoreMouseEvents(this.clickThrough, { forward: false })
    }
    this.schedulePersist()
    this.broadcast()
  }

  /** 字号微调（delta 通常 ±2）；main 钳 14–72，sub 派生 max(12, main−7)。 */
  setFontSize(delta: number): void {
    const step = Math.floor(Number(delta))
    if (!Number.isFinite(step)) return
    this.fontMain = clampMainFont(this.fontMain + step)
    // 字号变大时先抬到最小高度（渲染层随后按实测内容再收紧 / 放宽）。
    const current = this.currentBounds()
    if (current) {
      const wa = this.workAreaFor(current)
      const minH = Math.min(this.minHeight(), wa.h)
      const nextH = Math.max(current.h, minH)
      const bottomAnchored = current.y + current.h / 2 >= wa.y + wa.h / 2
      const rawY = bottomAnchored ? current.y + current.h - nextH : current.y
      const next = {
        x: current.x,
        y: clamp(Math.round(rawY), wa.y, Math.max(wa.y, wa.y + wa.h - nextH)),
        w: current.w,
        h: nextH
      }
      this.bounds = next
      this.applyBounds(next)
    }
    this.schedulePersist()
    this.broadcast()
  }

  /**
   * 渲染层实测内容高度（overlay:content-height）：唯一的"真实高度"来源。
   * 只在可见且有内容时生效；空内容 / 隐藏时保持上次高度，避免抖动。
   */
  setContentHeight(height: number): void {
    if (this.disposed || !this.visible) return
    const current = this.currentBounds()
    if (!current || !this.win || this.win.isDestroyed()) return
    const measured = Math.ceil(Number(height))
    if (!Number.isFinite(measured) || measured <= 0) return
    const wa = this.workAreaFor(current)
    const maxHeight = Math.max(this.minHeight(), wa.h - OVERLAY_HEIGHT_SCREEN_GAP)
    const next = fittedBounds(current, measured, this.minHeight(), maxHeight, wa)
    if (next.h === current.h && next.y === current.y) return
    this.bounds = next
    this.applyBounds(next)
    this.schedulePersist()
    this.broadcast()
  }

  /** 宽度增量（拖左右边缘 / 页面按钮）：anchor 决定固定边，高度保持不变。 */
  resizeWidth(delta: number, anchor: OverlayResizeAnchor = 'center'): void {
    if (this.disposed) return
    const win = this.win
    if (!win || win.isDestroyed()) {
      // 窗口尚未创建：宽度随首显默认值，不在这里凭空建窗。
      return
    }
    const current = this.currentBounds()
    if (!current) return
    const wa = this.workAreaFor(current)
    const next = resizedBounds(current, delta, anchor, wa)
    if (next.w === current.w) return
    this.bounds = next
    this.applyBounds(next)
    this.schedulePersist()
    this.broadcast()
  }

  /** 自绘拖动：屏幕像素增量移动窗口。 */
  moveBy(dx: number, dy: number): void {
    if (this.disposed || !this.visible) return
    const win = this.win
    if (!win || win.isDestroyed()) return
    const current = this.currentBounds()
    if (!current) return
    const wa = this.workAreaFor(current)
    const next = movedBounds(current, dx, dy, wa)
    if (next.x === current.x && next.y === current.y) return
    this.bounds = next
    this.applyBounds(next)
    this.schedulePersist()
    this.broadcast()
  }

  /** 回到屏幕底部：清持久化 bounds，回默认底部居中（宽高都回默认）。 */
  moveToBottom(): void {
    this.bounds = null
    const win = this.win
    if (win && !win.isDestroyed()) {
      this.applyBounds(this.defaultBounds())
    }
    this.schedulePersist()
    this.broadcast()
  }

  /** 缓存最近一帧字幕（主进程 onCues 调用），窗口首显 / 重载时补发。 */
  setCues(payload: LiveCuesEvent): void {
    if (!payload || !Array.isArray(payload.cues)) return
    const cues = payload.cues.slice(-CUE_REPLAY_LIMIT)
    this.lastCues = { ...payload, cues }
  }

  private sendCachedCues(): void {
    if (!this.lastCues || !this.win || this.win.isDestroyed()) return
    sendToWindow(this.win, LIVE_EVENT_CHANNELS.cues, this.lastCues)
  }

  /* ---------------- 持久化（单写 / 原子写） ---------------- */

  private resolveStateFilePath(): string {
    // 显式注入路径优先（测试隔离）；其次环境变量覆盖；最后走数据根 / userData 解析。
    if (this.deps.stateFilePath) return this.deps.stateFilePath
    const override = (process.env[OVERLAY_STATE_FILE_ENV] || '').trim()
    if (override) return override
    const dataRoot = (process.env[DATA_ROOT_ENV] || '').trim()
    if (dataRoot) return path.join(dataRoot, 'data', 'live_overlay.json')
    const userData = app?.getPath?.('userData')
    if (userData) return path.join(userData, 'data', 'live_overlay.json')
    return path.join(process.cwd(), 'data', 'live_overlay.json')
  }

  private restorePersisted(): void {
    try {
      const file = this.resolveStateFilePath()
      if (!fs.existsSync(file)) return
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<OverlayPersisted>
      if (typeof parsed.fontMain === 'number') {
        this.fontMain = clampMainFont(parsed.fontMain)
      }
      this.clickThrough = parsed.clickThrough === true
      this.bounds = validBounds(parsed.bounds)
    } catch (error) {
      this.log('warn', `[overlay] 状态文件读取失败，使用默认值：${(error as Error).message}`)
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.persist()
    }, 200)
  }

  /** 原子写：mkdir → 写临时文件 → rename；主进程单写，无并发写路径。 */
  private async persist(): Promise<void> {
    if (this.disposed) return
    try {
      const file = this.resolveStateFilePath()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const payload: OverlayPersisted = {
        fontMain: this.fontMain,
        clickThrough: this.clickThrough,
        bounds: this.bounds ? { ...this.bounds } : null
      }
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      fs.renameSync(tmp, file)
    } catch (error) {
      this.log('warn', `[overlay] 状态持久化失败：${(error as Error).message}`)
    }
  }

  /* ---------------- 收口 ---------------- */

  /** 退出销毁：关闭窗口并释放订阅；不残留进程。 */
  dispose(): void {
    this.disposed = true
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    void this.persist().catch(() => {})
    if (this.win && !this.win.isDestroyed()) {
      this.win.removeAllListeners()
      this.win.destroy()
    }
    this.win = null
    this.listeners.clear()
  }

  private log(level: 'info' | 'warn' | 'error', text: string): void {
    this.deps.log?.('live-overlay', text, level)
  }
}

let singleton: LiveOverlayManager | null = null

/** 启动时配置单例（重复调用直接替换；旧实例不 dispose，由调用方管理）。 */
export function configureLiveOverlay(deps?: LiveOverlayDeps): void {
  singleton = new LiveOverlayManager(deps)
}

export function getLiveOverlay(): LiveOverlayManager {
  if (!singleton) singleton = new LiveOverlayManager()
  return singleton
}

/** 应用退出收口：销毁悬浮窗。 */
export function terminateLiveOverlay(): void {
  singleton?.dispose()
  singleton = null
}

/** 测试隔离：丢弃单例。 */
export function resetLiveOverlayForTest(): void {
  singleton = null
}

/** IPC 通道常量再导出（features 层统一从 live-contract 引用，此处仅收口便利）。 */
export { OVERLAY_SEND_CHANNELS, OVERLAY_EVENT_CHANNELS }
