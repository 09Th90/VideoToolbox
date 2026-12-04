import type { EventStore } from './event-store.js'
import type { LlmProvider } from './llm.js'
import type { PolicyGuard } from './policy.js'
import { ToolScheduler } from './scheduler.js'
import type { Telemetry } from './telemetry.js'
import type { ToolRegistry } from './tools.js'
import type { AgentEvent, AgentEventType, AgentMessage, RunResult, RunStatus, ToolCall, ToolResult } from './types.js'

export interface AgentRuntimeOptions {
  provider: LlmProvider
  tools: ToolRegistry
  scheduler?: ToolScheduler
  policy?: PolicyGuard
  telemetry?: Telemetry
  eventStore?: EventStore
  maxTurns?: number
  /** 并行工具调用上限；设为 1 即串行。 */
  toolConcurrency?: number
  toolTimeoutMs?: number
}

export interface RunInput {
  runId?: string
  messages: AgentMessage[]
  signal?: AbortSignal
}

/**
 * Agent 运行时：turn/step 状态机 + 工具循环。
 *
 * 每 turn：LLM → assistant 消息 → 工具调用（策略校验 + 调度）→ tool 消息。
 * 无工具调用即完成；超过 maxTurns 返回 max-turns；取消/异常都落一条终止事件。
 */
export class AgentRuntime {
  private readonly provider: LlmProvider
  private readonly tools: ToolRegistry
  private readonly scheduler: ToolScheduler
  private readonly policy?: PolicyGuard
  private readonly telemetry?: Telemetry
  private readonly eventStore?: EventStore
  private readonly maxTurns: number
  private readonly toolConcurrency: number
  private readonly toolTimeoutMs?: number

  constructor(options: AgentRuntimeOptions) {
    this.provider = options.provider
    this.tools = options.tools
    this.scheduler = options.scheduler ?? new ToolScheduler()
    this.policy = options.policy
    this.telemetry = options.telemetry
    this.eventStore = options.eventStore
    this.maxTurns = options.maxTurns ?? 4
    this.toolConcurrency = options.toolConcurrency ?? 4
    this.toolTimeoutMs = options.toolTimeoutMs
  }

  async run(input: RunInput): Promise<RunResult> {
    const runId = input.runId ?? `run-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    const signal = input.signal ?? new AbortController().signal
    const messages: AgentMessage[] = [...input.messages]
    const events: AgentEvent[] = []
    let seq = 0

    const emit = (type: AgentEventType, data?: unknown): AgentEvent => {
      if (this.eventStore) {
        const event = this.eventStore.append({ runId, type, data })
        events.push(event)
        return event
      }
      seq += 1
      const event: AgentEvent = { runId, seq, ts: new Date().toISOString(), type, ...(data === undefined ? {} : { data }) }
      events.push(event)
      return event
    }

    const finish = (status: RunStatus, error?: string): RunResult => {
      emit(status === 'failed' ? 'run.failed' : status === 'cancelled' ? 'run.cancelled' : 'run.finished', {
        status,
        ...(error ? { error } : {})
      })
      return { runId, status, messages, events, ...(error ? { error } : {}) }
    }

    if (signal.aborted) return finish('cancelled')
    emit('run.started', { provider: this.provider.name, tools: this.tools.list().map((tool) => tool.name) })

    for (let turn = 1; turn <= this.maxTurns; turn += 1) {
      if (signal.aborted) return finish('cancelled')
      emit('turn.started', { turn })
      const span = this.telemetry?.startSpan('llm.complete', { runId, turn, provider: this.provider.name })

      let response
      try {
        response = await this.provider.complete({
          messages,
          tools: this.tools.specs(),
          signal
        })
        if (span) this.telemetry?.endSpan(span)
      } catch (error) {
        if (span) this.telemetry?.endSpan(span, error)
        if (signal.aborted) return finish('cancelled')
        return finish('failed', error instanceof Error ? error.message : String(error))
      }

      if (response.usage) {
        this.policy?.recordTokens(response.usage.promptTokens + response.usage.completionTokens)
        this.telemetry?.observe('llm.tokens', response.usage.promptTokens + response.usage.completionTokens)
      }

      const assistant: AgentMessage = {
        role: 'assistant',
        content: response.content,
        ...(response.toolCalls.length ? { toolCalls: response.toolCalls } : {})
      }
      messages.push(assistant)
      emit('assistant.message', {
        content: assistant.content,
        toolCalls: response.toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments }))
      })

      if (response.toolCalls.length === 0) {
        emit('turn.finished', { turn })
        return finish('completed')
      }

      let results: ToolResult[]
      try {
        results = await this.executeTools(runId, response.toolCalls, signal, emit)
      } catch (error) {
        return finish('failed', error instanceof Error ? error.message : String(error))
      }

      for (const result of results) {
        messages.push({
          role: 'tool',
          toolCallId: result.callId,
          content: JSON.stringify(result.ok ? { ok: true, output: result.output } : { ok: false, error: result.error })
        })
      }
      emit('turn.finished', { turn, toolResults: results.map((item) => ({ id: item.callId, ok: item.ok })) })
    }

    return finish('max-turns', `超过最大轮次 ${this.maxTurns}`)
  }

  private async executeTools(
    runId: string,
    calls: ToolCall[],
    signal: AbortSignal,
    emit: (type: AgentEventType, data?: unknown) => AgentEvent
  ): Promise<ToolResult[]> {
    for (const call of calls) {
      this.policy?.checkTool(call.name, call.arguments)
      emit('tool.called', { id: call.id, name: call.name, arguments: call.arguments })
    }
    const outcomes = await this.scheduler.schedule(
      calls.map((call) => ({
        id: call.id,
        run: async (taskSignal: AbortSignal) => {
          const result = await this.tools.invoke(call.name, call.arguments, {
            runId,
            callId: call.id,
            signal: taskSignal
          })
          return result
        }
      })),
      {
        mode: this.toolConcurrency === 1 ? 'serial' : 'parallel',
        concurrency: this.toolConcurrency,
        timeoutMs: this.toolTimeoutMs,
        signal
      }
    )
    return outcomes.map((outcome, index) => {
      const call = calls[index]
      const value = outcome.value as ToolResult | undefined
      const result: ToolResult =
        value ??
        ({
          callId: call.id,
          name: call.name,
          ok: false,
          error: outcome.error ?? '工具未返回结果',
          durationMs: outcome.durationMs
        } as ToolResult)
      this.telemetry?.increment('tool.calls')
      this.telemetry?.observe('tool.duration_ms', result.durationMs)
      emit('tool.result', {
        id: result.callId,
        name: result.name,
        ok: result.ok,
        ...(result.ok ? { output: result.output } : { error: result.error }),
        durationMs: result.durationMs
      })
      return result
    })
  }
}
