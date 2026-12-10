// @version 4.22.5

/**
 * live 独立悬浮窗（Overlay BrowserWindow；Round9 I7）。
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
 * - 拖动后落盘 bounds（move 事件节流）；「回到屏幕底部」= 清 bounds 回默认；
 * - 状态持久化 live_overlay.json：主进程单写、原子写（mkdir + write tmp + rename）；
 *   路径走既有数据根解析，VT_OVERLAY_STATE_FILE 环境变量覆盖（测试临时路径）；
 * - close 只 hide，不销毁；窗口懒创建，首显前不建窗；退出时 dispose 销毁。
 */
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, screen } from 'electron'

import type { OverlayBounds, OverlayState } from '../../shared/types'
import {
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
export const OVERLAY_LINE_HEIGHT = 1.35
const OVERLAY_PADDING_Y = 28

/** 状态文件覆盖环境变量（测试临时路径）。 */
export const OVERLAY_STATE_FILE_ENV = 'VT_OVERLAY_STATE_FILE'
/** 数据根覆盖环境变量（同 download-queue 口径）。 */
const DATA_ROOT_ENV = 'VT_DATA_ROOT'

const HISTORY_FONT_FLOOR = 12

/** 持久化状态（fontSub / history 字号由 main 派生，不入库）。 */
interface OverlayPersisted {
  fontMain: number
  clickThrough: boolean
  bounds: OverlayBounds | null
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

/** history 字号 = max(12, sub−6)。 */
export function deriveHistoryFont(subFont: number): number {
  return Math.max(HISTORY_FONT_FLOOR, subFont - 6)
}

/** main 钳 14–72。 */
export function clampMainFont(mainFont: number): number {
  const num = Math.floor(Number(mainFont))
  if (!Number.isFinite(num)) return OVERLAY_FONT_MAIN_DEFAULT
  return clamp(num, OVERLAY_FONT_MAIN_MIN, OVERLAY_FONT_MAIN_MAX)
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
      height: 120,
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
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

    // 拖动后落盘 bounds（节流；程序化定位期间抑制）。
    win.on('move', () => {
      if (this.suppressMovePersist || this.disposed) return
      const rect = win.getBounds()
      this.bounds = { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
      this.schedulePersist()
      this.broadcast()
    })

    // 右键菜单：回底部 / 切换穿透 / 字号±2 / 隐藏。
    win.webContents.on('context-menu', () => {
      this.popupMenu()
    })

    // 首帧加载完成后先推一帧状态，preload 侧同步缓存据此初始化。
    win.webContents.once('did-finish-load', () => {
      this.broadcast()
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
      { label: '回到屏幕底部', click: () => this.moveToBottom() },
      {
        label: '鼠标穿透',
        type: 'checkbox',
        checked: state.clickThrough,
        click: () => this.setClickThrough(!this.clickThrough)
      },
      { label: '字号 +2', click: () => this.setFontSize(OVERLAY_FONT_STEP) },
      { label: '字号 −2', click: () => this.setFontSize(-OVERLAY_FONT_STEP) },
      { label: '隐藏', click: () => this.hide() }
    ])
    const win = this.win
    if (win && !win.isDestroyed()) menu.popup({ window: win })
  }

  /* ---------------- 布局计算 ---------------- */

  private measureHeight(): number {
    const sub = deriveSubFont(this.fontMain)
    const history = deriveHistoryFont(sub)
    const textHeight = Math.round((history + this.fontMain + sub) * OVERLAY_LINE_HEIGHT)
    return textHeight + OVERLAY_PADDING_Y
  }

  /** 光标所在 display 的 workArea 底部居中默认 bounds。 */
  private defaultBounds(): OverlayBounds {
    const point = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(point)
    const wa = display.workArea
    const ratio = clamp(OVERLAY_WIDTH_RATIO, OVERLAY_WIDTH_RATIO_MIN, OVERLAY_WIDTH_RATIO_MAX)
    const width = Math.min(Math.round(wa.width * ratio), wa.width - OVERLAY_MARGIN_PX)
    const height = this.measureHeight()
    const x = Math.round(wa.x + (wa.width - width) / 2)
    const y = Math.round(wa.y + wa.height - height - OVERLAY_MARGIN_PX)
    const clampedX = clamp(x, wa.x, Math.max(wa.x, wa.x + wa.width - width))
    const clampedY = clamp(y, wa.y, Math.max(wa.y, wa.y + wa.height - height))
    return { x: clampedX, y: clampedY, w: width, h: height }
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
    if (!this.bounds) {
      this.bounds = this.defaultBounds()
      this.applyBounds(this.bounds)
    } else {
      this.applyBounds(this.bounds)
    }
    win.setIgnoreMouseEvents(this.clickThrough, { forward: false })
    // showInactive：不抢焦点（focusable=false 双保险）。
    win.showInactive()
    this.visible = true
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
    // 字号变化后高度可能变化：bounds 落在 workArea 内重排一次。
    if (this.bounds) {
      const next = { ...this.bounds, h: this.measureHeight() }
      this.bounds = next
      this.applyBounds(next)
    } else if (this.win && !this.win.isDestroyed() && this.visible) {
      this.applyBounds(this.defaultBounds())
    }
    this.schedulePersist()
    this.broadcast()
  }

  /** 回到屏幕底部：清持久化 bounds，回默认底部居中。 */
  moveToBottom(): void {
    this.bounds = null
    const win = this.win
    if (win && !win.isDestroyed()) {
      this.applyBounds(this.defaultBounds())
    }
    this.schedulePersist()
    this.broadcast()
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
