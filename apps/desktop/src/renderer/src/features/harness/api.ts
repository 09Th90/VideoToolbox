/**
 * AI 托管积木的服务边界（唯一接触 preload 方法 / 通道语义的文件）。
 *
 * 封装三路真实通道：
 * - window.harness.command / onStatus / onLog（外部 DeepSeek Harness / dsh 自动探测、交互控制台与 headless 任务）；
 * - window.agentHost.status / control / ping / onStatus（底层校准 Host 诊断）；
 * - window.api.run({ action: 'harnessProbe' })（Python 环境与 AI 配置自检）。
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
import type {
  HarnessApi,
  HarnessCommand,
  HarnessCommandResult,
  HarnessLogEvent,
  HarnessStatus
} from '../../../../shared/harness-contract'

type FullApi = SubtitleApi & Partial<AutomationApi>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function stoppedHostStatus(): AgentHostStatus {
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

function missingHarnessStatus(): HarnessStatus {
  return {
    state: 'missing',
    detail: '宿主未提供外部 harness 控制通道。',
    dir: '',
    source: 'missing',
    launcher: [],
    webAlive: false,
    webUrl: '',
    webPid: null,
    runningTask: false,
    lastError: null
  }
}

function controlUnavailable(message: string): AgentHostControlResult {
  return { ok: false, status: stoppedHostStatus(), error: message }
}

function resolveHarness(): Partial<HarnessApi> | null {
  if (typeof window === 'undefined') return null
  const h = (window as unknown as { harness?: Partial<HarnessApi> }).harness
  if (h && typeof h.command === 'function') return h
  return null
}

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
  harnessAvailable: boolean
  hostAvailable: boolean
  probeAvailable: boolean
  harnessCommand(cmd: HarnessCommand): Promise<HarnessCommandResult>
  onHarnessStatus(cb: (status: HarnessStatus) => void): () => void
  onHarnessLog(cb: (event: HarnessLogEvent) => void): () => void
  getStatus(): Promise<AgentHostStatus>
  onStatus(cb: (status: AgentHostStatus) => void): () => void
  control(request: AgentHostControlRequest): Promise<AgentHostControlResult>
  ping(): Promise<AgentHostPingResult>
  probe(): Promise<AutomationResult>
}

export function createHarnessApi(bridge?: SubtitleApi): HarnessApiBoundary {
  const harness = resolveHarness()
  const host = resolveAgentHost()
  const candidate = bridge as FullApi | undefined

  return {
    harnessAvailable: Boolean(harness),
    hostAvailable: Boolean(host),
    probeAvailable: typeof candidate?.run === 'function',

    async harnessCommand(cmd) {
      if (!harness?.command) {
        return {
          ok: false,
          status: missingHarnessStatus(),
          error: '宿主未提供外部 harness 控制通道。'
        }
      }
      try {
        return await harness.command(cmd)
      } catch (error) {
        return {
          ok: false,
          status: missingHarnessStatus(),
          error: '外部 harness 调用异常：' + errorText(error)
        }
      }
    },

    onHarnessStatus(cb) {
      if (harness?.onStatus) return harness.onStatus(cb)
      return () => {}
    },

    onHarnessLog(cb) {
      if (harness?.onLog) return harness.onLog(cb)
      return () => {}
    },

    async getStatus() {
      if (!host?.status) return stoppedHostStatus()
      try {
        return await host.status()
      } catch {
        return stoppedHostStatus()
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
