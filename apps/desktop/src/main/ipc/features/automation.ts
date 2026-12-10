// @version 4.22.5

/**
 * 功能：自动化命令（automation:command）。
 * 把 Python CLI 与本机假投稿服务注入 services/automation-ops，业务逻辑留在纯模块。
 */
import fs from 'node:fs'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { createAutomationOps, type AutomationDeps, type AutomationOps } from '../../services/automation-ops'
import { callPythonJson } from '../../services/status'
import type { FeatureIpcHandlers } from '../registry'

const FAKE_ENDPOINT_ENV = 'VT_FAKE_BILI_ENDPOINT'
const DEFAULT_FAKE_ENDPOINT = 'http://127.0.0.1:8791/api/submit'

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
  fakeEndpoint: () => (process.env[FAKE_ENDPOINT_ENV] ?? DEFAULT_FAKE_ENDPOINT).trim()
}

export interface AutomationFeatureDeps {
  readonly ops?: AutomationOps
}

export function createAutomationHandlers(deps: AutomationFeatureDeps = {}): FeatureIpcHandlers {
  const ops = deps.ops ?? createAutomationOps(defaultDeps)
  return {
    [IPC_CHANNELS.automationCommand]: (_event, request) => ops.run(request)
  } satisfies FeatureIpcHandlers
}

export const automationHandlers = createAutomationHandlers()
