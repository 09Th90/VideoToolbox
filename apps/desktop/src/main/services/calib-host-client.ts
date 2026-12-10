// @version 4.22.5

import {
  CALIB_HOST_EVENT,
  type CalibHostEvent,
  type CalibHostJobStatus,
  type CalibHostLineageStartParams,
  type CalibHostLineageStatus,
  type CalibHostStartParams
} from '@vt/shared'
import type { CalibAgentEvent, CalibJobStatus } from '../../shared/types'
import { AgentEventBridge } from './agent-event-bridge'

export interface CalibHostTransport {
  requestRpc<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>
  subscribe(listener: (method: string, params: unknown) => void): () => void
}

/**
 * v3 W3：Main 侧 Host 薄客户端。
 *
 * 作业执行/状态/事件全部在 Host；Main 只做 RPC 转发与事件桥（seq/去重/批量冲刷）。
 * 渲染层契约（CalibJobStatus / CalibAgentEvent）保持不变。
 */
export class CalibHostClient {
  private readonly bridges = new Map<string, AgentEventBridge>()
  private readonly unsubscribe: () => void

  constructor(
    private readonly transport: CalibHostTransport,
    private readonly onEvent: (event: CalibAgentEvent) => void
  ) {
    this.unsubscribe = transport.subscribe((method, params) => {
      if (method !== CALIB_HOST_EVENT) return
      const event = params as CalibHostEvent
      if (!event?.jobId || !event.type) return
      let bridge = this.bridges.get(event.jobId)
      if (!bridge) {
        bridge = new AgentEventBridge(this.onEvent)
        this.bridges.set(event.jobId, bridge)
      }
      bridge.push(event)
      bridge.flush()
    })
  }

  async start(params: CalibHostStartParams): Promise<CalibJobStatus> {
    const status = await this.transport.requestRpc<CalibHostJobStatus>('calib.start', params, 30000)
    return status as CalibJobStatus
  }

  async cancel(jobId: string): Promise<CalibJobStatus> {
    const status = await this.transport.requestRpc<CalibHostJobStatus>('calib.cancel', { jobId }, 10000)
    return status as CalibJobStatus
  }

  async resume(jobId: string): Promise<CalibJobStatus> {
    const status = await this.transport.requestRpc<CalibHostJobStatus>('calib.resume', { jobId }, 10000)
    return status as CalibJobStatus
  }

  async status(jobId?: string): Promise<CalibJobStatus | CalibJobStatus[]> {
    const result = await this.transport.requestRpc<CalibHostJobStatus | CalibHostJobStatus[]>(
      'calib.status',
      jobId ? { jobId } : {},
      10000
    )
    return result as CalibJobStatus | CalibJobStatus[]
  }

  // ---------- v3 W7：谱系 RPC 转发 ----------

  async lineageResolve(params: { sourcePath: string; mode: string; workRoot?: string }): Promise<CalibHostLineageStatus> {
    return this.transport.requestRpc<CalibHostLineageStatus>('calib.lineage.resolve', params, 30000)
  }

  async lineageStart(params: CalibHostLineageStartParams): Promise<CalibHostLineageStatus> {
    return this.transport.requestRpc<CalibHostLineageStatus>('calib.lineage.start', params, 30000)
  }

  async lineageStatus(lineageId: string): Promise<CalibHostLineageStatus> {
    return this.transport.requestRpc<CalibHostLineageStatus>('calib.lineage.status', { lineageId }, 10000)
  }

  async lineageResume(lineageId: string): Promise<CalibHostLineageStatus> {
    return this.transport.requestRpc<CalibHostLineageStatus>('calib.lineage.resume', { lineageId }, 10000)
  }

  async lineageCancel(lineageId: string): Promise<CalibHostLineageStatus> {
    return this.transport.requestRpc<CalibHostLineageStatus>('calib.lineage.cancel', { lineageId }, 10000)
  }

  /** Main 侧本地事件（如 RPC 转发失败）注入同一 per-job 事件桥，保证 seq 单一来源。 */
  emitLocal(event: Omit<CalibAgentEvent, 'seq'>): void {
    let bridge = this.bridges.get(event.jobId)
    if (!bridge) {
      bridge = new AgentEventBridge(this.onEvent)
      this.bridges.set(event.jobId, bridge)
    }
    bridge.push(event)
    bridge.flush()
  }

  dispose(): void {
    this.unsubscribe()
    this.bridges.clear()
  }
}