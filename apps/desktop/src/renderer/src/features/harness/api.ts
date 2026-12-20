
/**
 * AI 托管积木的服务边界（唯一接触 preload 方法 / 通道语义的文件）。
 *
 * 页面只调用本文件导出的函数，不认识 agentHost:* / automation:* 通道名，
 * 也不直接读 preload 全局对象。
 *
 * 封装的真实通道：
 * - window.agentHost.status / control / ping / onStatus（宿主生命周期 + 只读 RPC）；
 * - window.api.run({ action: 'harnessProbe' })（Python 环境与 AI 配置自检）。
 *
 * 桥缺失或方法形状不符时如实返回失败信封 / 空取消函数，不伪造成功。
 */
import type {
  AgentHostControlRequest,
  AgentHostControlResult,
  AgentHostPingResult,
  AgentHostStatus,
  AutomationRequest,
  AutomationResult
} from '../../../../shared/contracts/app'
import type {
  AgentHostApi,
  AutomationApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'

type FullApi = SubtitleApi & Partial<AutomationApi>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function stoppedStatus(): AgentHostStatus {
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

function controlUnavailable(message: string): AgentHostControlResult {
  return { ok: false, status: stoppedStatus(), error: message }
}

/** 取独立事件平面桥；桥缺失或方法形状不符返回 null，由调用方降级。 */
function resolveAgentHost(): Partial<AgentHostApi> | null {
  if (typeof window === 'undefined') return null
  const host = (window as unknown as { agentHost?: Partial<AgentHostApi> }).agentHost
  if (
    host &&
    typeof host.status === 'function' &&
    typeof host.control === 'function' &&
    typeof host.ping === 'function'
  ) {
    return host
  }
  return null
}

export interface HarnessApiBoundary {
  /** Agent Host 桥是否在位；false 时页面必须如实提示，不得假装在线。 */
  hostAvailable: boolean
  /** 自动化命令通道（harnessProbe）是否在位。 */
  probeAvailable: boolean
  getStatus(): Promise<AgentHostStatus>
  onStatus(cb: (status: AgentHostStatus) => void): () => void
  control(request: AgentHostControlRequest): Promise<AgentHostControlResult>
  ping(): Promise<AgentHostPingResult>
  /** Python 环境与 AI 配置自检（automation:command / harnessProbe）。 */
  probe(): Promise<AutomationResult>
}

export function createHarnessApi(bridge?: SubtitleApi): HarnessApiBoundary {
  const host = resolveAgentHost()
  const candidate = bridge as FullApi | undefined
  const hostAvailable = Boolean(host)
  const probeAvailable = typeof candidate?.run === 'function'

  return {
    hostAvailable,
    probeAvailable,

    async getStatus() {
      if (!host?.status) return stoppedStatus()
      try {
        return await host.status()
      } catch {
        return stoppedStatus()
      }
    },

    onStatus(cb) {
      if (host?.onStatus) return host.onStatus(cb)
      return () => {}
    },

    async control(request) {
      if (typeof host?.control !== 'function') {
        return controlUnavailable('宿主未提供 Agent Host 控制通道。')
      }
      try {
        return await host.control(request)
      } catch (error) {
        return controlUnavailable('Agent Host 调用异常：' + errorText(error))
      }
    },

    async ping() {
      if (typeof host?.ping !== 'function') {
        throw new Error('宿主未提供 Agent Host ping 通道。')
      }
      return await host.ping()
    },

    async probe() {
      if (typeof candidate?.run !== 'function') {
        return { ok: false, action: 'harnessProbe', message: '宿主未提供自动化命令通道。', error: 'bridge-missing' }
      }
      const request: AutomationRequest = { action: 'harnessProbe' }
      try {
        return await candidate.run(request)
      } catch (error) {
        return { ok: false, action: 'harnessProbe', message: '环境自检调用失败', error: errorText(error) }
      }
    }
  }
}
