/**
 * 功能：自动化命令（automation:command）。
 * 把 Python CLI、本机假投稿服务、内置 WebContentsView 浏览器与模板落盘注入 services/automation-ops。
 */
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, type WebContents } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { createAutomationBrowser } from '../../services/automation-browser'
import { createAutomationOps, type AutomationDeps, type AutomationOps } from '../../services/automation-ops'
import { callPythonJson } from '../../services/status'
import type { FeatureIpcHandlers } from '../registry'

const FAKE_ENDPOINT_ENV = 'VT_FAKE_BILI_ENDPOINT'
const DEFAULT_FAKE_ENDPOINT = 'http://127.0.0.1:8791/api/submit'

const browserService = createAutomationBrowser()

function resolveHostWindow(candidate?: unknown): BrowserWindow | null {
  if (candidate instanceof BrowserWindow && !candidate.isDestroyed()) return candidate
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null
}

function sanitizeTemplateName(raw: string): string {
  const cleaned = raw.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/\.png$/i, '')
  return cleaned || `template_${Date.now()}`
}

const defaultDeps: AutomationDeps = {
  callPythonJson: (args, label) => callPythonJson(args, {}, label),
  exists: (target) => {
    try {
      return fs.existsSync(target)
    } catch {
      return false
    }
  },
  postJson: async (url, body) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const response = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
      const text = await response.text()
      let parsed: unknown = text
      try {
        parsed = JSON.parse(text)
      } catch {
        /* 保持纯文本 */
      }
      return { status: response.status, body: parsed }
    } finally {
      clearTimeout(timer)
    }
  },
  fakeEndpoint: () => (process.env[FAKE_ENDPOINT_ENV] ?? DEFAULT_FAKE_ENDPOINT).trim(),
  browserNavigate: async (url, hostWindow) => {
    const win = resolveHostWindow(hostWindow)
    if (!win) throw new Error('未找到可用主窗口')
    return await browserService.navigate(win, url)
  },
  browserControl: (command, bounds, hostWindow) => {
    const win = resolveHostWindow(hostWindow)
    if (!win) throw new Error('未找到可用主窗口')
    return browserService.control(win, command, bounds)
  },
  browserCapture: async (hostWindow) => {
    const win = resolveHostWindow(hostWindow)
    if (!win) throw new Error('未找到可用主窗口')
    return await browserService.capture(win)
  },
  inputSimulate: async (input, hostWindow) => {
    const win = resolveHostWindow(hostWindow)
    if (!win) throw new Error('未找到可用主窗口')
    return await browserService.sendInput(win, input)
  },
  saveTemplate: (template) => {
    const savedDir = path.join(app.getPath('userData'), 'auto_vision', 'bili')
    fs.mkdirSync(savedDir, { recursive: true })
    const name = sanitizeTemplateName(template.name)
    const filePath = path.join(savedDir, `${name}.png`)
    const base64 = template.dataUrl.slice('data:image/png;base64,'.length)
    fs.writeFileSync(filePath, Buffer.from(base64, 'base64'))
    const count = fs.readdirSync(savedDir).filter((file) => file.toLowerCase().endsWith('.png')).length
    return { name, path: filePath, savedDir, count }
  }
}

export interface AutomationFeatureDeps {
  readonly ops?: AutomationOps
}

export function createAutomationHandlers(deps: AutomationFeatureDeps = {}): FeatureIpcHandlers {
  const ops = deps.ops ?? createAutomationOps(defaultDeps)
  return {
    [IPC_CHANNELS.automationCommand]: (event, request) => {
      const win = BrowserWindow.fromWebContents(event.sender as WebContents)
      return ops.run(request, { window: win })
    }
  } satisfies FeatureIpcHandlers
}

export const automationHandlers = createAutomationHandlers()
