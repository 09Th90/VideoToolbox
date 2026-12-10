// @version 4.22.5

export interface Span {
  name: string
  startedAt: number
  endedAt?: number
  attributes: Record<string, unknown>
  status: 'ok' | 'error'
  error?: string
}

/** 内存 telemetry：span + counter/histogram；P7 可替换为导出器。 */
export class Telemetry {
  private readonly spans: Span[] = []
  private readonly counters = new Map<string, number>()
  private readonly histograms = new Map<string, number[]>()

  startSpan(name: string, attributes: Record<string, unknown> = {}): Span {
    const span: Span = { name, startedAt: Date.now(), attributes, status: 'ok' }
    this.spans.push(span)
    return span
  }

  endSpan(span: Span, error?: unknown): void {
    span.endedAt = Date.now()
    if (error) {
      span.status = 'error'
      span.error = error instanceof Error ? error.message : String(error)
    }
  }

  async withSpan<T>(name: string, attributes: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
    const span = this.startSpan(name, attributes)
    try {
      const result = await fn()
      this.endSpan(span)
      return result
    } catch (error) {
      this.endSpan(span, error)
      throw error
    }
  }

  increment(name: string, delta = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + delta)
  }

  observe(name: string, value: number): void {
    const list = this.histograms.get(name) ?? []
    list.push(value)
    this.histograms.set(name, list)
  }

  snapshot(): { spans: Span[]; counters: Record<string, number>; histograms: Record<string, number[]> } {
    return {
      spans: this.spans.map((span) => ({ ...span, attributes: { ...span.attributes } })),
      counters: Object.fromEntries(this.counters),
      histograms: Object.fromEntries(this.histograms)
    }
  }

  reset(): void {
    this.spans.length = 0
    this.counters.clear()
    this.histograms.clear()
  }
}
