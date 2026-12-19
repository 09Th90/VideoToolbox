// @version 4.26.1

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
      // 最后一轮强制收束：不再暴露工具，逼模型给出最终答案而不是继续检索。
      // 否则工具型子代理会把预算全花在 turn 上，整块判 max-turns。
      const finalTurn = turn === this.maxTurns && this.tools.list().length > 0
      if (finalTurn) {
        messages.push({ role: 'user', content: '工具轮次已用尽：本轮禁止调用任何工具，必须直接输出最终答案。' })
      }
      const span = this.telemetry?.startSpan('llm.complete', { runId, turn, provider: this.provider.name })

      let response
      try {
        response = await this.provider.complete({
          messages,
          tools: finalTurn ? [] : this.tools.specs(),
          signal
        })
        if (span) this.telemetry?.endSpan(span)
      } catch (error) {
        if (span) this.telemetry?.endSpan(span, error)
        if (signal.aborted) return finish('cancelled')
        return finish('failed', error instanceof Error ? error.message : String(error))
      }

      if (response.usage) {
        const totalTokens = response.usage.promptTokens + response.usage.completionTokens
        try {
          this.policy?.recordTokens(totalTokens)
        } catch (error) {
          // 运行级 token 预算超限：明确失败，避免继续烧预算。
          return finish('failed', error instanceof Error ? error.message : String(error))
        }
        this.telemetry?.observe('llm.tokens', totalTokens)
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
    // 策略拒绝（工具越权 / 调用预算 / 重复调用）以工具错误回给模型，
    // 让模型基于已有证据收束，而不是因为一次越界调用直接判整块失败。
    const outcomesByIndex: ToolResult[] = new Array(calls.length)
    const allowed: Array<{ call: ToolCall; index: number }> = []
    for (let index = 0; index < calls.length; index += 1) {
      const call = calls[index]
      try {
        this.policy?.checkTool(call.name, call.arguments)
        emit('tool.called', { id: call.id, name: call.name, arguments: call.arguments })
        allowed.push({ call, index })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const rejected: ToolResult = { callId: call.id, name: call.name, ok: false, error: message, durationMs: 0 }
        outcomesByIndex[index] = rejected
        this.telemetry?.increment('tool.rejected')
        emit('tool.result', { id: rejected.callId, name: rejected.name, ok: false, error: message, durationMs: 0 })
      }
    }
    const outcomes = allowed.length
      ? await this.scheduler.schedule(
          allowed.map(({ call }) => ({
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
      : []
    outcomes.forEach((outcome, offset) => {
      const { call, index } = allowed[offset]!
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
      outcomesByIndex[index] = result
      this.telemetry?.increment('tool.calls')
      this.telemetry?.observe('tool.duration_ms', result.durationMs)
      emit('tool.result', {
        id: result.callId,
        name: result.name,
        ok: result.ok,
        ...(result.ok ? { output: result.output } : { error: result.error }),
        durationMs: result.durationMs
      })
    })
    return outcomesByIndex
  }
}
