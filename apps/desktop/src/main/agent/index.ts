import { app, BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipc-contract'
import type { AgentHostPingResult, AgentHostStatus } from '../../shared/types'
import { AgentHostSupervisor } from './host-supervisor'
import { resolveAgentHostEntry } from './host-paths'

let supervisor: AgentHostSupervisor | null = null

function broadcastStatus(status: AgentHostStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.agentHostStatus, status)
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

export function agentHostStatus(): AgentHostStatus {
  return supervisor?.status() ?? stoppedAgentHostStatus()
}

export async function agentHostPing(): Promise<AgentHostPingResult> {
  if (!supervisor) throw new Error('Agent Host 未启动')
  return supervisor.ping()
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
