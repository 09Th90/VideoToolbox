// @version 4.22.5

import type { AgentHostStatus } from '../../shared/types'

export interface AgentRpcTransport {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
}

/**
 * Host RPC 的窄客户端：业务侧不直接碰 MessagePort。
 * P6 作业由 Main 的 CalibrationJobService 执行；本客户端用于 Host 健康检查与后续 Host 业务 RPC。
 */
export class AgentRpcClient {
  constructor(private readonly transport: AgentRpcTransport) {}

  call<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    return this.transport.request(method, params, timeoutMs) as Promise<T>
  }

  async ping(): Promise<{ pong: true; pid?: number | null }> {
    const result = await this.call<{ pong?: boolean; pid?: number | null }>('host.ping')
    if (!result?.pong) throw new Error('Host ping 返回无效')
    return { pong: true, pid: result.pid ?? null }
  }

  async status(): Promise<AgentHostStatus | null> {
    const result = await this.call<{ status?: AgentHostStatus }>('host.status')
    return result?.status ?? null
  }
}
