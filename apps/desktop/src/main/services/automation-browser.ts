/**
 * 自动化内置浏览器服务（Electron WebContentsView）。
 *
 * - 使用独立持久化 partition (`persist:automation-browser`) 保存登录态与 Cookie；
 * - 支持显示/隐藏/定位到预览区矩形、前进/后退/刷新、capturePage 抓帧；
 * - 支持通过 webContents.sendInputEvent / insertText 后台注入键鼠动作，不抢占系统鼠标。
 */
import { WebContentsView, type BrowserWindow } from 'electron'
import type {
  AutomationBounds,
  AutomationBrowserCommand,
  AutomationCapture,
  AutomationInputPayload
} from '../../shared/contracts/app'

const PARTITION = 'persist:automation-browser'
const DEFAULT_URL = 'https://member.bilibili.com/platform/upload/video/frame'

export interface AutomationBrowserService {
  navigate(hostWindow: BrowserWindow, rawUrl: string): Promise<{ url: string; title: string; visible: boolean }>
  control(
    hostWindow: BrowserWindow,
    command: AutomationBrowserCommand,
    bounds?: AutomationBounds
  ): { url: string; title: string; visible: boolean }
  capture(hostWindow: BrowserWindow): Promise<AutomationCapture>
  sendInput(hostWindow: BrowserWindow, input: AutomationInputPayload): Promise<string>
  dispose(): void
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return DEFAULT_URL
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(candidate)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`不支持的协议：${parsed.protocol}（仅允许 http / https）`)
  }
  return parsed.toString()
}

function parseKeyCombo(combo: string): {
  keyCode: string
  modifiers: Array<'control' | 'shift' | 'alt' | 'meta'>
} {
  const parts = combo
    .split('+')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  const modifiers: Array<'control' | 'shift' | 'alt' | 'meta'> = []
  let key = ''
  for (const part of parts) {
    if (part === 'ctrl' || part === 'control') modifiers.push('control')
    else if (part === 'shift') modifiers.push('shift')
    else if (part === 'alt') modifiers.push('alt')
    else if (part === 'meta' || part === 'cmd' || part === 'win') modifiers.push('meta')
    else key = part
  }
  const alias: Record<string, string> = {
    enter: 'Return',
    return: 'Return',
    esc: 'Escape',
    escape: 'Escape',
    tab: 'Tab',
    backspace: 'Backspace',
    del: 'Delete',
    delete: 'Delete',
    space: 'Space',
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown'
  }
  const keyCode = alias[key] ?? (key.length === 1 ? key.toUpperCase() : key || 'Return')
  return { keyCode, modifiers }
}

function clampRect(bounds: AutomationBounds): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.max(0, Math.round(bounds.x)),
    y: Math.max(0, Math.round(bounds.y)),
    width: Math.max(1, Math.round(bounds.width)),
    height: Math.max(1, Math.round(bounds.height))
  }
}

export function createAutomationBrowser(): AutomationBrowserService {
  let view: WebContentsView | null = null
  let attachedTo: BrowserWindow | null = null
  let visible = false

  function ensureView(hostWindow: BrowserWindow): WebContentsView {
    if (!view || view.webContents.isDestroyed()) {
      view = new WebContentsView({
        webPreferences: {
          partition: PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true
        }
      })
      view.setVisible(false)
      void view.webContents.loadURL(DEFAULT_URL).catch(() => {
        /* 首屏未联网时保持空白可手动跳转 */
      })
      attachedTo = null
    }
    if (attachedTo !== hostWindow && !hostWindow.isDestroyed()) {
      if (attachedTo && !attachedTo.isDestroyed()) {
        try {
          attachedTo.contentView.removeChildView(view)
        } catch {
          /* ignore */
        }
      }
      hostWindow.contentView.addChildView(view)
      attachedTo = hostWindow
      hostWindow.once('closed', () => {
        if (attachedTo === hostWindow) {
          attachedTo = null
          visible = false
        }
      })
    }
    return view
  }

  function stateOf(current: WebContentsView | null): { url: string; title: string; visible: boolean } {
    if (!current || current.webContents.isDestroyed()) {
      return { url: DEFAULT_URL, title: '', visible: false }
    }
    return {
      url: current.webContents.getURL() || DEFAULT_URL,
      title: current.webContents.getTitle() || '',
      visible
    }
  }

  function mapPoint(current: WebContentsView, input: AutomationInputPayload): { x: number; y: number } {
    const viewBounds = current.getBounds()
    const rawX = Number.isFinite(input.x) ? Number(input.x) : Math.round(viewBounds.width / 2)
    const rawY = Number.isFinite(input.y) ? Number(input.y) : Math.round(viewBounds.height / 2)
    if (input.frameWidth && input.frameHeight && input.frameWidth > 0 && input.frameHeight > 0 && viewBounds.width > 0 && viewBounds.height > 0) {
      return {
        x: Math.max(0, Math.min(viewBounds.width, Math.round((rawX / input.frameWidth) * viewBounds.width))),
        y: Math.max(0, Math.min(viewBounds.height, Math.round((rawY / input.frameHeight) * viewBounds.height)))
      }
    }
    return { x: Math.max(0, Math.round(rawX)), y: Math.max(0, Math.round(rawY)) }
  }

  return {
    async navigate(hostWindow, rawUrl) {
      const targetUrl = normalizeUrl(rawUrl)
      const current = ensureView(hostWindow)
      await current.webContents.loadURL(targetUrl)
      return stateOf(current)
    },

    control(hostWindow, command, bounds) {
      const current = ensureView(hostWindow)
      const wc = current.webContents
      if (bounds) {
        current.setBounds(clampRect(bounds))
      }
      switch (command) {
        case 'back':
          if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
          break
        case 'forward':
          if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
          break
        case 'reload':
          wc.reload()
          break
        case 'stop':
          wc.stop()
          break
        case 'open':
        case 'show':
          if (bounds) current.setBounds(clampRect(bounds))
          current.setVisible(true)
          visible = true
          break
        case 'hide':
          current.setVisible(false)
          visible = false
          break
        case 'status':
          break
      }
      return stateOf(current)
    },

    async capture(hostWindow) {
      const current = ensureView(hostWindow)
      const image = await current.webContents.capturePage()
      const size = image.getSize()
      return {
        dataUrl: image.toDataURL(),
        width: size.width,
        height: size.height,
        source: 'browser',
        url: current.webContents.getURL() || DEFAULT_URL,
        title: current.webContents.getTitle() || ''
      }
    },

    async sendInput(hostWindow, input) {
      const current = ensureView(hostWindow)
      const wc = current.webContents
      wc.focus()

      if (input.kind === 'wait') {
        const ms = Math.max(0, Math.min(30000, Math.round(input.waitMs ?? 300)))
        await new Promise((resolve) => setTimeout(resolve, ms))
        return `已等待 ${ms} ms`
      }

      if (input.kind === 'typeText') {
        const text = input.text ?? ''
        if (!text) return '空文本，未输入'
        await wc.insertText(text)
        return `已输入文本（${text.length} 字符）`
      }

      if (input.kind === 'key') {
        const combo = (input.keys ?? 'enter').trim()
        const { keyCode, modifiers } = parseKeyCombo(combo)
        wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
        wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
        return `已发送按键：${combo}`
      }

      const pt = mapPoint(current, input)
      if (input.kind === 'move') {
        wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y })
        return `鼠标移动至 (${pt.x}, ${pt.y})`
      }
      if (input.kind === 'down') {
        wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
        return `鼠标按下 (${pt.x}, ${pt.y})`
      }
      if (input.kind === 'up') {
        wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
        return `鼠标抬起 (${pt.x}, ${pt.y})`
      }
      if (input.kind === 'wheel') {
        const dx = Math.round(input.deltaX ?? 0)
        const dy = Math.round(input.deltaY ?? -120)
        wc.sendInputEvent({ type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: dx, deltaY: dy })
        return `滚轮 (${dx}, ${dy}) @ (${pt.x}, ${pt.y})`
      }
      if (input.kind === 'rightClick') {
        wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y })
        wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'right', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'right', clickCount: 1 })
        return `右键点击 (${pt.x}, ${pt.y})`
      }
      if (input.kind === 'dblclick') {
        wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y })
        wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 2 })
        wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 2 })
        return `双击 (${pt.x}, ${pt.y})`
      }
      wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y })
      wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
      return `左键点击 (${pt.x}, ${pt.y})`
    },

    dispose() {
      if (view && attachedTo && !attachedTo.isDestroyed()) {
        try {
          attachedTo.contentView.removeChildView(view)
        } catch {
          /* ignore */
        }
      }
      if (view && !view.webContents.isDestroyed()) {
        view.webContents.close()
      }
      view = null
      attachedTo = null
      visible = false
    }
  }
}
