// @version 4.22.5

export interface ScheduledTask<T = unknown> {
  id: string
  run: (signal: AbortSignal) => Promise<T>
}

export interface ScheduleOptions {
  mode?: 'parallel' | 'serial'
  concurrency?: number
  timeoutMs?: number
  retries?: number
  signal?: AbortSignal
}

export interface ScheduledOutcome<T = unknown> {
  id: string
  ok: boolean
  value?: T
  error?: string
  attempts: number
  durationMs: number
}

class TimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`任务超时：${timeoutMs}ms`)
    this.name = 'TimeoutError'
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 工具调度器：并行/串行、每任务超时、取消、有限重试。
 * - 外部 signal 取消后不再发起新任务；
 * - 超时通过独立 AbortController 传入任务，任务应尽快响应；
 * - 结果顺序与输入一致（并行也不乱序）。
 */
export class ToolScheduler {
  async schedule<T>(tasks: ScheduledTask<T>[], options: ScheduleOptions = {}): Promise<Array<ScheduledOutcome<T>>> {
    const mode = options.mode ?? 'parallel'
    const concurrency = mode === 'serial' ? 1 : Math.max(1, options.concurrency ?? 4)
    const results: Array<ScheduledOutcome<T>> = new Array(tasks.length)
    let cursor = 0

    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor++
        if (index >= tasks.length) return
        results[index] = await this.runOne(tasks[index], options)
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()))
    return results
  }

  private async runOne<T>(task: ScheduledTask<T>, options: ScheduleOptions): Promise<ScheduledOutcome<T>> {
    const started = Date.now()
    const retries = Math.max(0, options.retries ?? 0)
    let attempts = 0
    let lastError = ''

    while (attempts <= retries) {
      if (options.signal?.aborted) {
        return { id: task.id, ok: false, error: 'cancelled', attempts, durationMs: Date.now() - started }
      }
      attempts += 1
      const controller = new AbortController()
      const onAbort = (): void => controller.abort()
      options.signal?.addEventListener('abort', onAbort, { once: true })
      let timer: NodeJS.Timeout | null = null

      try {
        const execution = (async () => task.run(controller.signal))()
        const timeout = new Promise<never>((_, reject) => {
          if (!options.timeoutMs || options.timeoutMs <= 0) return
          timer = setTimeout(() => {
            controller.abort()
            reject(new TimeoutError(options.timeoutMs!))
          }, options.timeoutMs)
        })
        const value = await Promise.race([execution, timeout])
        return { id: task.id, ok: true, value, attempts, durationMs: Date.now() - started }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        if (options.signal?.aborted) {
          return { id: task.id, ok: false, error: 'cancelled', attempts, durationMs: Date.now() - started }
        }
        if (attempts <= retries) await sleep(50 * attempts)
      } finally {
        if (timer) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
      }
    }
    return { id: task.id, ok: false, error: lastError, attempts, durationMs: Date.now() - started }
  }
}
