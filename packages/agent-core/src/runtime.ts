
import type { EventStore } from './event-store.js'
import type { LlmProvider } from './llm.js'
import type { PolicyGuard } from './policy.js'
import { ToolScheduler } from './scheduler.js'
import type { Telemetry } from './telemetry.js'
import type { ToolRegistry } from './tools.js'
import type {
  AgentEvent,
  AgentEventType,
  AgentMessage,
  RunResult,
  RunStatus,
  RunUsageSummary,
  ToolCall,
  ToolResult
} from './types.js'

/**
 * 上下文与缓存友好策略：
 * - 单条工具输出在追加时按 maxToolOutputChars 封顶（保持前缀不可变，不破坏 KV 缓存）；
 * - 仅当总字符数超过 compactThresholdChars 时才触发旧工具输出清理，保留最近 keepRecentToolTurns 个工具轮原文；
 * - 所有提醒/审查反馈一律追加到消息末尾，避免修改历史开头造成缓存失效。
 */
export interface AgentContextPolicy {
  /** 单条工具输出写入上下文时的最大字符数；超出部分替换为预览 + 事件日志引用。 */
  maxToolOutputChars?: number
  /** 仅当消息总字符数超过此阈值时才清理历史工具输出；避免小运行破坏提示缓存。 */
  compactThresholdChars?: number
  /** 触发清理时保留最近多少条 tool 消息原文（按倒序保留）。默认 2。 */
  keepRecentToolTurns?: number
}

export interface AgentVerifyContext {
  runId: string
  turn: number
  attempt: number
  assistantContent: string
  messages: AgentMessage[]
  events: AgentEvent[]
  signal: AbortSignal
}

export interface AgentVerifyVerdict {
  ok: boolean
  /** 审查不通过时追加到对话末尾的具体反馈与证据要求。 */
  feedback?: string
}

/** 独立审查者/验收器：避免执行者单方自报完成。 */
export type AgentVerifier = (ctx: AgentVerifyContext) => Promise<AgentVerifyVerdict> | AgentVerifyVerdict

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
  /** 运行级墙钟超时（ms）；到达后不再发起新 turn。 */
  maxDurationMs?: number
  /** 连续多少轮所有工具调用均失败/被拒则判为 stalled 并提前止损。不设则保持无限容忍。 */
  maxStalledTurns?: number
  /** 上下文清理与提示缓存保护策略。 */
  context?: AgentContextPolicy
  /**
   * 缓存安全前缀模式：末轮也保留同一份 tools 清单、且不改写历史 tool 消息（跳过上下文清理）。
   * 适合供应商按严格前缀缓存（换 tools 或回改历史消息都会令 cached_tokens 归零）的音画工具循环。
   */
  cacheStablePrefix?: boolean
  /** 独立验收/审查器：在模型无工具调用准备收答时触发。 */
  verifier?: AgentVerifier
  /** 独立验收最大次数（含首次）；默认 2。 */
  maxVerifyRetries?: number
}

export interface RunInput {
  runId?: string
  messages: AgentMessage[]
  signal?: AbortSignal
}

const PRUNED_MARKER = '[已清理历史工具输出'

function estimateMessageChars(messages: AgentMessage[]): number {
  let total = 0
  for (const msg of messages) {
    total += msg.content.length
    if (msg.toolCalls) {
      for (const call of msg.toolCalls) {
        try {
          total += JSON.stringify(call.arguments ?? {}).length + call.name.length
        } catch {
          total += 32
        }
      }
    }
  }
  return total
}

function formatToolContent(runId: string, result: ToolResult, maxChars?: number): string {
  const payload = result.ok ? { ok: true, output: result.output } : { ok: false, error: result.error }
  let serialized: string
  try {
    serialized = JSON.stringify(payload)
  } catch {
    serialized = JSON.stringify({ ok: result.ok, error: result.error ?? '工具结果无法序列化' })
  }
  if (!maxChars || maxChars <= 0 || serialized.length <= maxChars) return serialized
  const previewLen = Math.max(80, Math.floor(maxChars * 0.6))
  const preview = serialized.slice(0, previewLen)
  return JSON.stringify({
    ok: result.ok,
    truncated: true,
    originalChars: serialized.length,
    preview,
    hint: `输出已截断以保护上下文；完整结果见事件日志 runId=${runId} callId=${result.callId}，不要重复调用本工具。`
  })
}

/**
 * Agent 运行时：turn/step 状态机 + 工具循环 + 提示缓存友好上下文 + 停滞检测 + 独立验收。
 *
 * 每 turn：LLM → assistant 消息 →（无工具调用时可选独立审查）→ 工具调用（策略校验 + 调度）→ tool 消息。
 * 所有提示/反馈只追加到末尾以保持前缀稳定；超过 maxTurns 返回 max-turns；连续无进展返回 stalled。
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
  private readonly maxDurationMs?: number
  private readonly maxStalledTurns?: number
  private readonly context?: AgentContextPolicy
  private readonly cacheStablePrefix: boolean
  private readonly verifier?: AgentVerifier
  private readonly maxVerifyRetries: number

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
    this.maxDurationMs = options.maxDurationMs
    this.maxStalledTurns = options.maxStalledTurns
    this.context = options.context
    this.cacheStablePrefix = Boolean(options.cacheStablePrefix)
    this.verifier = options.verifier
    this.maxVerifyRetries = Math.max(1, options.maxVerifyRetries ?? 2)
  }

  async run(input: RunInput): Promise<RunResult> {
    const startedAt = Date.now()
    const runId = input.runId ?? `run-${startedAt}-${Math.random().toString(16).slice(2, 8)}`
    const signal = input.signal ?? new AbortController().signal
    const messages: AgentMessage[] = [...input.messages]
    const events: AgentEvent[] = []
    let seq = 0

    let promptTokens = 0
    let completionTokens = 0
    let cachedTokens = 0
    let cacheWriteTokens = 0
    let reasoningTokens = 0
    let cacheObservable = false
    let llmCalls = 0
    let toolCalls = 0
    let toolFailures = 0
    let consecutiveStalledTurns = 0
    let maxObservedStalledTurns = 0
    let verifyAttempts = 0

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

    const buildUsage = (): RunUsageSummary => {
      const totalTokens = promptTokens + completionTokens
      const usage: RunUsageSummary = {
        promptTokens,
        completionTokens,
        totalTokens,
        cacheObservable,
        llmCalls,
        toolCalls,
        toolFailures,
        stalledTurns: maxObservedStalledTurns,
        verifyAttempts,
        durationMs: Date.now() - startedAt
      }
      if (cacheObservable) {
        usage.cachedTokens = cachedTokens
        if (cacheWriteTokens > 0) usage.cacheWriteTokens = cacheWriteTokens
        if (promptTokens > 0) usage.cacheHitRate = Math.min(1, cachedTokens / promptTokens)
      }
      if (reasoningTokens > 0) usage.reasoningTokens = reasoningTokens
      return usage
    }

    const finish = (status: RunStatus, error?: string): RunResult => {
      const usage = buildUsage()
      emit(status === 'failed' ? 'run.failed' : status === 'cancelled' ? 'run.cancelled' : 'run.finished', {
        status,
        ...(error ? { error } : {})
      })
      return { runId, status, messages, events, ...(error ? { error } : {}), usage }
    }

    if (signal.aborted) return finish('cancelled')
    emit('run.started', { provider: this.provider.name, tools: this.tools.list().map((tool) => tool.name) })

    for (let turn = 1; turn <= this.maxTurns; turn += 1) {
      if (signal.aborted) return finish('cancelled')
      if (this.maxDurationMs !== undefined && this.maxDurationMs > 0 && Date.now() - startedAt >= this.maxDurationMs) {
        return finish('failed', `运行超时（${this.maxDurationMs}ms）`)
      }

      emit('turn.started', { turn })
      // 缓存安全前缀模式禁止回改历史 tool 消息，否则服务商严格前缀缓存会整轮失效。
      if (!this.cacheStablePrefix) this.maybePruneOldToolOutputs(messages, emit)

      // 最后一轮强制收束：不再暴露工具，逼模型给出最终答案而不是继续检索。
      // 提示追加在消息末尾，避免修改系统前缀破坏提示缓存。
      const finalTurn = turn === this.maxTurns && this.tools.list().length > 0
      if (finalTurn) {
        messages.push({ role: 'user', content: '工具轮次已用尽：本轮禁止调用任何工具，必须直接输出最终答案。' })
      }
      // 缓存安全前缀模式保留与原轮次一致的 tools 清单（仅靠末尾提示约束不调用工具），
      // 避免末轮删除 tools 定义导致整段前缀缓存未命中。
      const turnTools = this.cacheStablePrefix ? this.tools.specs() : finalTurn ? [] : this.tools.specs()
      const span = this.telemetry?.startSpan('llm.complete', { runId, turn, provider: this.provider.name })

      let response
      try {
        llmCalls += 1
        response = await this.provider.complete({
          messages,
          tools: turnTools,
          signal
        })
        if (span) this.telemetry?.endSpan(span)
      } catch (error) {
        if (span) this.telemetry?.endSpan(span, error)
        if (signal.aborted) return finish('cancelled')
        return finish('failed', error instanceof Error ? error.message : String(error))
      }

      if (response.usage) {
        const u = response.usage
        promptTokens += u.promptTokens
        completionTokens += u.completionTokens
        const turnTotal = u.promptTokens + u.completionTokens
        if (u.cacheObservable) {
          cacheObservable = true
          cachedTokens += u.cachedTokens ?? 0
          cacheWriteTokens += u.cacheWriteTokens ?? 0
          if (u.cachedTokens !== undefined) this.telemetry?.observe('llm.cached_tokens', u.cachedTokens)
          if (u.promptTokens > 0 && u.cachedTokens !== undefined) {
            this.telemetry?.observe('llm.cache_hit_rate', Math.min(1, u.cachedTokens / u.promptTokens))
          }
        }
        if (u.reasoningTokens !== undefined) reasoningTokens += u.reasoningTokens
        try {
          this.policy?.recordTokens(turnTotal)
        } catch (error) {
          // 运行级 token 预算超限：明确失败，避免继续烧预算。
          return finish('failed', error instanceof Error ? error.message : String(error))
        }
        this.telemetry?.observe('llm.tokens', turnTotal)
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
        if (this.verifier) {
          verifyAttempts += 1
          emit('verify.started', { turn, attempt: verifyAttempts })
          let verdict: AgentVerifyVerdict
          try {
            verdict = await this.verifier({
              runId,
              turn,
              attempt: verifyAttempts,
              assistantContent: assistant.content,
              messages,
              events,
              signal
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            emit('verify.finished', { turn, attempt: verifyAttempts, ok: false, feedback: message })
            return finish('failed', `独立验收异常：${message}`)
          }
          emit('verify.finished', {
            turn,
            attempt: verifyAttempts,
            ok: verdict.ok,
            ...(verdict.feedback ? { feedback: verdict.feedback } : {})
          })
          if (!verdict.ok) {
            if (verifyAttempts >= this.maxVerifyRetries) {
              emit('turn.finished', { turn })
              return finish('failed', verdict.feedback ?? '独立验收未通过且已达最大重试次数')
            }
            const feedbackText = verdict.feedback?.trim() || '验收未通过，请补充可核查的证据并修正结果。'
            messages.push({ role: 'user', content: `独立审查未通过：${feedbackText}` })
            emit('turn.finished', { turn })
            continue
          }
        }
        emit('turn.finished', { turn })
        return finish('completed')
      }

      let results: ToolResult[]
      try {
        results = await this.executeTools(runId, response.toolCalls, signal, emit)
      } catch (error) {
        return finish('failed', error instanceof Error ? error.message : String(error))
      }

      toolCalls += results.length
      const failedCount = results.filter((item) => !item.ok).length
      toolFailures += failedCount
      const allFailed = results.length > 0 && failedCount === results.length
      if (allFailed) {
        consecutiveStalledTurns += 1
        maxObservedStalledTurns = Math.max(maxObservedStalledTurns, consecutiveStalledTurns)
      } else {
        consecutiveStalledTurns = 0
      }

      for (const result of results) {
        messages.push({
          role: 'tool',
          toolCallId: result.callId,
          content: formatToolContent(runId, result, this.context?.maxToolOutputChars)
        })
      }

      emit('turn.finished', {
        turn,
        toolResults: results.map((item) => ({ id: item.callId, ok: item.ok })),
        ...(response.usage
          ? {
              usage: {
                promptTokens: response.usage.promptTokens,
                completionTokens: response.usage.completionTokens,
                ...(response.usage.cacheObservable ? { cachedTokens: response.usage.cachedTokens } : {})
              }
            }
          : {})
      })

      if (this.maxStalledTurns !== undefined && this.maxStalledTurns > 0 && consecutiveStalledTurns >= this.maxStalledTurns) {
        const reason = `连续 ${consecutiveStalledTurns} 轮工具调用全部失败或被拒，提前止损`
        emit('run.stalled', { turn, stalledTurns: consecutiveStalledTurns, reason })
        return finish('stalled', reason)
      }

      if (allFailed && turn < this.maxTurns) {
        messages.push({
          role: 'user',
          content: '提示：上一轮工具调用全部失败或被策略拦截，请勿重复相同调用；请调整策略或直接基于已有证据作答。'
        })
      }
    }

    return finish('max-turns', `超过最大轮次 ${this.maxTurns}`)
  }

  /**
   * 仅当上下文超过阈值时，将更早的 tool 消息压缩为短占位符。
   * system 与初始 user 消息永远不动，尽量保护提示缓存前缀。
   */
  private maybePruneOldToolOutputs(
    messages: AgentMessage[],
    emit: (type: AgentEventType, data?: unknown) => AgentEvent
  ): void {
    const threshold = this.context?.compactThresholdChars
    if (!threshold || threshold <= 0) return
    const beforeChars = estimateMessageChars(messages)
    if (beforeChars <= threshold) return

    const keepRecent = Math.max(0, this.context?.keepRecentToolTurns ?? 2)
    const toolIndices: number[] = []
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i]!.role === 'tool' && !messages[i]!.content.startsWith(PRUNED_MARKER)) {
        toolIndices.push(i)
      }
    }
    const pruneCount = toolIndices.length - keepRecent
    if (pruneCount <= 0) return

    let pruned = 0
    for (let i = 0; i < pruneCount; i += 1) {
      const idx = toolIndices[i]!
      const msg = messages[idx]!
      const origLen = msg.content.length
      messages[idx] = {
        ...msg,
        content: `${PRUNED_MARKER}：callId=${msg.toolCallId ?? 'unknown'}，原长=${origLen} 字符，原文已写入事件日志]`
      }
      pruned += 1
    }
    if (pruned > 0) {
      const afterChars = estimateMessageChars(messages)
      this.telemetry?.increment('context.pruned_messages', pruned)
      emit('context.pruned', { pruned, beforeChars, afterChars })
    }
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
