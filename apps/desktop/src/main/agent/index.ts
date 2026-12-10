// @version 4.22.5

import { app, BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipc-contract'
import type { AgentHostControlRequest, AgentHostControlResult, AgentHostPingResult, AgentHostStatus } from '../../shared/types'
import { AgentHostSupervisor } from './host-supervisor'
import { resolveAgentHostEntry } from './host-paths'
import { sendToWindow } from '../services/window-send'

let supervisor: AgentHostSupervisor | null = null

type HostEventListener = (method: string, params: unknown) => void
const hostEventListeners = new Set<HostEventListener>()

/** v3 W3：订阅 Host → Main 事件（如 calib.event）；返回取消订阅函数。 */
export function onAgentHostEvent(listener: HostEventListener): () => void {
  hostEventListeners.add(listener)
  return () => hostEventListeners.delete(listener)
}

function dispatchHostEvent(method: string, params: unknown): void {
  for (const listener of hostEventListeners) {
    try {
      listener(method, params)
    } catch {
      /* 单个订阅者异常不影响其它订阅者 */
    }
  }
}

function broadcastStatus(status: AgentHostStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendToWindow(win, IPC_CHANNELS.agentHostStatus, status)
  }
}

/** 未配置时的只读状态：明确 stopped，不伪装 ready。 */
export function stoppedAgentHostStatus(): AgentHostStatus {
  return {
    state: 'stopped',
    pid: null,
    restarts: 0,
    lastPingMs: null,
    readyAt: null,
    lastError: null,
    entry: null,
    transport: 'utility-process'
  }
}

export function getAgentHostSupervisor(): AgentHostSupervisor | null {
  return supervisor
}

/**
 * 懒装配：引导阶段不再自动拉起 Host（用户要求去掉多余自启项）。
 * 只有真正用到 Host 的调用（status / ping）才会装配并启动，等价于
 * 「打开自动化页才起」，且重复调用复用同一个 Supervisor。
 */
function ensureSupervisor(): AgentHostSupervisor | null {
  if (supervisor) return supervisor
  return configureAgentHost()
}

export function agentHostStatus(): AgentHostStatus {
  return ensureSupervisor()?.status() ?? stoppedAgentHostStatus()
}

export async function agentHostPing(): Promise<AgentHostPingResult> {
  const current = ensureSupervisor()
  if (!current) throw new Error('Agent Host 未启动')
  return current.ping()
}

/**
 * 应用启动时装配 Supervisor。入口缺失只登记 failed-like 日志，不阻塞主窗口；
 * 状态事件广播到所有存活窗口（渲染层通过 window.agentHost.onStatus 订阅）。
 */
export function configureAgentHost(): AgentHostSupervisor | null {
  const entry = resolveAgentHostEntry({
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  })
  if (!entry) {
    console.warn('[agent-host] 未找到 Host 入口；window.agentHost 将返回 stopped')
    return null
  }
  supervisor = new AgentHostSupervisor({
    entry,
    onStatus: broadcastStatus,
    onEvent: dispatchHostEvent,
    onLog: (scope, text) => {
      const line = text.trimEnd()
      if (!line) return
      if (scope === 'stderr') console.warn(`[agent-host] ${line}`)
      else console.info(`[agent-host] ${line}`)
    }
  })
  supervisor.start()
  return supervisor
}

export async function stopAgentHost(): Promise<void> {
  const current = supervisor
  supervisor = null
  await current?.stop()
}

/** capabilities 需要 Host 就绪；启动期按 200ms × 15 次重试，与 Supervisor 判定同口径。 */
async function requestWhenReady<T>(method: string, params?: unknown): Promise<T> {
  const current = ensureSupervisor()
  if (!current) throw new Error('Agent Host 未配置入口')
  let lastError: unknown = null
  for (let attempt = 0; attempt < 15; attempt += 1) {
    try {
      return await current.requestRpc<T>(method, params, 5000)
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/**
 * Host 控制入口（agentHost:control）：
 * 生命周期三动作 + 只读 RPC 透传，渲染层不直接接触 Supervisor。
 */
export async function agentHostControl(
  request: AgentHostControlRequest
): Promise<AgentHostControlResult> {
  try {
    switch (request.action) {
      case 'start': {
        const current = ensureSupervisor()
        current?.start()
        return { ok: Boolean(current), status: agentHostStatus(), ...(current ? {} : { error: '未找到 Host 入口' }) }
      }
      case 'stop': {
        await stopAgentHost()
        return { ok: true, status: agentHostStatus() }
      }
      case 'restart': {
        await stopAgentHost()
        const current = configureAgentHost()
        return { ok: Boolean(current), status: agentHostStatus(), ...(current ? {} : { error: '未找到 Host 入口' }) }
      }
      case 'capabilities': {
        const result = (await requestWhenReady<{ methods?: string[] }>('host.capabilities')) ?? {}
        return {
          ok: true,
          status: agentHostStatus(),
          result,
          ...(Array.isArray(result.methods) ? { methods: result.methods } : {})
        }
      }
      case 'rpc': {
        const method = (request.method ?? '').trim()
        if (!method) return { ok: false, status: agentHostStatus(), error: '缺少 RPC 方法名' }
        const result = await requestWhenReady<unknown>(method, request.params)
        return { ok: true, status: agentHostStatus(), result }
      }
      case 'status':
      default:
        return { ok: true, status: agentHostStatus() }
    }
  } catch (error) {
    return {
      ok: false,
      status: agentHostStatus(),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
