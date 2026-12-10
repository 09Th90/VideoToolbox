// @version 4.22.5

import type { CalibAgentEvent } from '../../shared/types'

export type AgentEventInput = Omit<CalibAgentEvent, 'seq'>

/**
 * 主进程 → 渲染层的事件桥：
 * - 为每个作业维护单调 seq；
 * - 按 type/state/chunk/at 去重；
 * - 小批量异步冲刷，避免高频事件阻塞 IPC。
 */
export class AgentEventBridge {
  private seq = 0
  private readonly seen = new Set<string>()
  private readonly queue: CalibAgentEvent[] = []
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly emit: (event: CalibAgentEvent) => void,
    private readonly batchSize = 32
  ) {}

  push(input: AgentEventInput): CalibAgentEvent | null {
    const key = [input.jobId, input.type, input.state ?? '', input.chunkId ?? '', input.at].join('\u0000')
    if (this.seen.has(key)) return null
    this.seen.add(key)
    const event: CalibAgentEvent = { ...input, seq: ++this.seq }
    this.queue.push(event)
    this.schedule()
    return event
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.batchSize)
      for (const event of batch) this.emit(event)
    }
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush()
    }, 0)
  }
}
