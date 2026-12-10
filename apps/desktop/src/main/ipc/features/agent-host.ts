// @version 4.22.5

/** 功能：Agent Host 健康检查与生命周期（agentHost:ping / status / control）。 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { agentHostControl, agentHostPing, agentHostStatus } from '../../agent'
import type {
  AgentHostControlRequest,
  AgentHostControlResult,
  AgentHostPingResult,
  AgentHostStatus
} from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

export interface AgentHostFeatureDeps {
  readonly ping?: () => Promise<AgentHostPingResult>
  readonly status?: () => AgentHostStatus
  readonly control?: (request: AgentHostControlRequest) => Promise<AgentHostControlResult>
}

export function createAgentHostHandlers(deps: AgentHostFeatureDeps = {}): FeatureIpcHandlers {
  const ping = deps.ping ?? agentHostPing
  const status = deps.status ?? agentHostStatus
  const control = deps.control ?? agentHostControl
  return {
    [IPC_CHANNELS.agentHostPing]: () => ping(),
    [IPC_CHANNELS.agentHostStatus]: () => status(),
    [IPC_CHANNELS.agentHostControl]: (_event, request) => control(request)
  } satisfies FeatureIpcHandlers
}

export const agentHostHandlers = createAgentHostHandlers()
