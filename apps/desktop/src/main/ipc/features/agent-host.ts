/** 功能：Agent Host 健康检查（agentHost:ping / agentHost:status）。 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { agentHostPing, agentHostStatus } from '../../agent'
import type { AgentHostPingResult, AgentHostStatus } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

export interface AgentHostFeatureDeps {
  readonly ping?: () => Promise<AgentHostPingResult>
  readonly status?: () => AgentHostStatus
}

export function createAgentHostHandlers(deps: AgentHostFeatureDeps = {}): FeatureIpcHandlers {
  const ping = deps.ping ?? agentHostPing
  const status = deps.status ?? agentHostStatus
  return {
    [IPC_CHANNELS.agentHostPing]: () => ping(),
    [IPC_CHANNELS.agentHostStatus]: () => status()
  } satisfies FeatureIpcHandlers
}

export const agentHostHandlers = createAgentHostHandlers()
