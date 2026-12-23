
import type { AgentMessage, ToolCall } from './types.js'

export interface LlmToolSpec {
  name: string
  description: string
  parameters: unknown
}

/**
 * 思考强度档位：内置文档表按五档 canonical 值映射后传入；
 * 也允许设置页手动填写的自定义值（如 minimal/none/ultra 或第三方网关自定义档位）原样透传。
 */
export type LlmReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | (string & {})

export interface LlmRequest {
  messages: AgentMessage[]
  tools?: LlmToolSpec[]
  signal?: AbortSignal
  temperature?: number
  /** v3 W2：输出预算（防截断）。 */
  maxTokens?: number
  /** v3 W2：结构化输出；能力不足时由网关降级。 */
  responseFormat?: 'text' | 'json_object' | 'json_schema'
  jsonSchema?: { name: string; schema: unknown; strict?: boolean }
  parallelToolCalls?: boolean
  timeoutMs?: number
  /** 2026-12-22：按角色下发的隐式思考开关（false → enable_thinking:false；true → enable_thinking:true，省略 temperature）。 */
  thinking?: boolean
  /** 思考强度档位（thinking!==false 时随请求下发 reasoning_effort；thinking===true 时同时发 enable_thinking:true）。 */
  reasoningEffort?: LlmReasoningEffort
  /** 可选前缀缓存路由亲和键（端点不支持时自动降级，不影响兼容）。 */
  promptCacheKey?: string
}

export interface LlmUsage {
  promptTokens: number
  completionTokens: number
  /** 归一化后的缓存命中输入 token；不可观测时为 undefined。 */
  cachedTokens?: number
  /** 显式缓存写入 token（若供应商返回）。 */
  cacheWriteTokens?: number
  /** 端点响应是否包含可识别的缓存命中字段。 */
  cacheObservable?: boolean
  /** 隐式思考 token（completion_tokens_details.reasoning_tokens；端点返回时才有）。 */
  reasoningTokens?: number
}

function getByDotPath(obj: unknown, dotPath: string): unknown {
  let cur: unknown = obj
  for (const seg of dotPath.split('.').map((s) => s.trim()).filter(Boolean)) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

/**
 * 通用 usage 归一化：不绑定单一供应商，按顺序识别常见缓存字段形态。
 * 找不到时返回 cacheObservable: false（cachedTokens 为 undefined）。
 */
export function normalizeUsage(raw: unknown, customPath?: string): LlmUsage {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const promptTokens = Number(rec.prompt_tokens ?? rec.input_tokens ?? 0) || 0
  const completionTokens = Number(rec.completion_tokens ?? rec.output_tokens ?? 0) || 0
  const reasoningRaw = getByDotPath(rec, 'completion_tokens_details.reasoning_tokens') ?? getByDotPath(rec, 'output_tokens_details.reasoning_tokens')
  const reasoningTokens =
    typeof reasoningRaw === 'number' && Number.isFinite(reasoningRaw) ? reasoningRaw : undefined
  const reasoning = reasoningTokens !== undefined ? { reasoningTokens } : {}

  if (customPath) {
    const val = getByDotPath(rec, customPath)
    if (typeof val === 'number' && Number.isFinite(val)) {
      return { promptTokens, completionTokens, cachedTokens: val, cacheObservable: true, ...reasoning }
    }
  }

  const promptDetails = rec.prompt_tokens_details as Record<string, unknown> | undefined
  if (promptDetails && typeof promptDetails.cached_tokens === 'number') {
    return {
      promptTokens,
      completionTokens,
      cachedTokens: promptDetails.cached_tokens,
      cacheObservable: true,
      ...reasoning
    }
  }

  const inputDetails = rec.input_tokens_details as Record<string, unknown> | undefined
  if (inputDetails && typeof inputDetails.cached_tokens === 'number') {
    return {
      promptTokens,
      completionTokens,
      cachedTokens: inputDetails.cached_tokens,
      cacheObservable: true,
      ...reasoning
    }
  }

  if (typeof rec.prompt_cache_hit_tokens === 'number') {
    return {
      promptTokens,
      completionTokens,
      cachedTokens: rec.prompt_cache_hit_tokens,
      cacheObservable: true,
      ...reasoning
    }
  }

  if (typeof rec.cache_read_input_tokens === 'number') {
    const writeVal = typeof rec.cache_creation_input_tokens === 'number' ? rec.cache_creation_input_tokens : undefined
    return {
      promptTokens,
      completionTokens,
      cachedTokens: rec.cache_read_input_tokens,
      ...(writeVal !== undefined ? { cacheWriteTokens: writeVal } : {}),
      cacheObservable: true,
      ...reasoning
    }
  }

  return { promptTokens, completionTokens, cacheObservable: false, ...reasoning }
}

export interface LlmResponse {
  content: string
  toolCalls: ToolCall[]
  usage?: LlmUsage
  /** 平台响应里回报的实际服务模型名（可能与请求别名不同）。 */
  model?: string
}

export type LlmStreamChunk =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'done'; response: LlmResponse }

export interface LlmProvider {
  readonly name: string
  complete(request: LlmRequest): Promise<LlmResponse>
  stream?(request: LlmRequest): AsyncIterable<LlmStreamChunk>
}

export class LlmError extends Error {
  constructor(readonly code: 'http' | 'invalid_response' | 'aborted' | 'no_script', message: string) {
    super(message)
    this.name = 'LlmError'
  }
}

/** v3 W2：细粒度错误分类（dsh llm-retry / ZCode model-errors 模式）。 */
export type LlmErrorKind =
  | 'rate_limit'
  | 'quota_exhausted'
  | 'context_overflow'
  | 'content_inspection'
  | 'truncated'
  | 'invalid_json'
  | 'cancelled'
  | 'timeout'
  /** 传输层失败（fetch failed / 连接重置 / 响应读取中断）：属于瞬态错误，网关自动重试。 */
  | 'network'
  | 'http'
  | 'invalid_response'

export class LlmGatewayError extends LlmError {
  readonly kind: LlmErrorKind
  readonly status?: number
  readonly retryAfterMs?: number
  /** 请求已产生计费/缓存用量但输出被截断等失败时，随错误带回真实用量（便于诚实计量与缓存观测）。 */
  readonly usage?: LlmUsage

  constructor(kind: LlmErrorKind, message: string, status?: number, retryAfterMs?: number, usage?: LlmUsage) {
    super(
      kind === 'cancelled' ? 'aborted' : kind === 'invalid_response' || kind === 'invalid_json' ? 'invalid_response' : 'http',
      message
    )
    this.name = 'LlmGatewayError'
    this.kind = kind
    this.status = status
    this.retryAfterMs = retryAfterMs
    this.usage = usage
  }

  /** 网关层可自动重试的类别；其余交由工作流决策（裁剪/二分/跳过）。 */
  get retryable(): boolean {
    if (this.kind === 'rate_limit' || this.kind === 'timeout' || this.kind === 'network') return true
    return this.kind === 'http' && this.status !== undefined && this.status >= 500
  }
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(header)
  if (Number.isFinite(date)) return Math.max(0, date - Date.now())
  return undefined
}

export function classifyLlmFailure(status: number, body: string, retryAfterMs?: number): LlmGatewayError {
  const text = body.toLowerCase()
  const brief = body.slice(0, 200)
  if (status === 429) {
    return new LlmGatewayError('rate_limit', `LLM HTTP 429：${brief}`, status, retryAfterMs)
  }
  if (status === 402 || /quota|insufficient|余额|额度|arrearage|billing|exceeded your current/.test(text)) {
    return new LlmGatewayError('quota_exhausted', `LLM HTTP ${status}：${brief}`, status, retryAfterMs)
  }
  if (/context.{0,20}(length|window|limit)|token.{0,20}(limit|exceed|maximum)|maximum.{0,20}token|too long|上下文|超长/.test(text)) {
    return new LlmGatewayError('context_overflow', `LLM HTTP ${status}：${brief}`, status, retryAfterMs)
  }
  if (/content.{0,20}(inspection|filter|policy|moderation)|sensitive|风控|敏感|内容安全|data_inspection/.test(text)) {
    return new LlmGatewayError('content_inspection', `LLM HTTP ${status}：${brief}`, status, retryAfterMs)
  }
  return new LlmGatewayError('http', `LLM HTTP ${status}：${brief}`, status, retryAfterMs)
}

function toOpenAiMessages(messages: AgentMessage[]): unknown[] {
  return messages.map((message) => {
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant',
        content: message.content || null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) }
        }))
      }
    }
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content }
    }
    return { role: message.role, content: message.content }
  })
}

/** OpenAI-compatible `/chat/completions` 适配器（无 SDK 依赖）。v3 W2 增加流式/输出预算/结构化输出/错误分类。 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly model: string
  private readonly fetchImpl: typeof fetch
  private readonly defaults: { maxTokens?: number; timeoutMs?: number; cacheUsagePath?: string }
  /** 端点拒绝过大的 max_tokens 后记住它接受的上限（只降后续请求，不改设置）。 */
  private maxTokensCeiling: number | undefined
  /** 端点拒绝 prompt_cache_key 后记住并静默跳过，避免每次多一次 400 往返。 */
  private promptCacheKeyRejected = false

  constructor(options: {
    baseUrl: string
    apiKey: string
    model: string
    name?: string
    fetchImpl?: typeof fetch
    maxTokens?: number
    timeoutMs?: number
    cacheUsagePath?: string
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey
    this.model = options.model
    this.name = options.name ?? 'openai-compatible'
    this.fetchImpl = options.fetchImpl ?? fetch
    this.defaults = {
      maxTokens: options.maxTokens,
      timeoutMs: options.timeoutMs,
      cacheUsagePath: options.cacheUsagePath
    }
  }

  private body(
    request: LlmRequest,
    stream: boolean,
    maxTokens: number | undefined = request.maxTokens ?? this.defaults.maxTokens
  ): string {
    const responseFormat =
      request.responseFormat === 'json_schema' && request.jsonSchema
        ? {
            type: 'json_schema',
            json_schema: {
              name: request.jsonSchema.name,
              schema: request.jsonSchema.schema,
              ...(request.jsonSchema.strict === undefined ? {} : { strict: request.jsonSchema.strict })
            }
          }
        : request.responseFormat === 'json_object'
          ? { type: 'json_object' }
          : undefined
    return JSON.stringify({
      model: this.model,
      messages: toOpenAiMessages(request.messages),
      ...(request.tools?.length
        ? {
            tools: request.tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.parameters }
            }))
          }
        : {}),
      ...(request.temperature === undefined || request.thinking === true ? {} : { temperature: request.temperature }),
      ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
      ...(request.parallelToolCalls === undefined ? {} : { parallel_tool_calls: request.parallelToolCalls }),
      ...(request.thinking === false ? { enable_thinking: false } : {}),
      ...(request.thinking === true ? { enable_thinking: true } : {}),
      ...(request.thinking !== false && request.reasoningEffort
        ? { reasoning_effort: request.reasoningEffort }
        : {}),
      ...(request.promptCacheKey && !this.promptCacheKeyRejected ? { prompt_cache_key: request.promptCacheKey } : {}),
      ...(responseFormat ? { response_format: responseFormat } : {}),
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {})
    })
  }

  private signal(request: LlmRequest): AbortSignal | undefined {
    const timeoutMs = request.timeoutMs ?? this.defaults.timeoutMs
    const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined
    if (request.signal && timeout) return AbortSignal.any([request.signal, timeout])
    return request.signal ?? timeout
  }

  private async post(request: LlmRequest, stream: boolean): Promise<Response> {
    const requested = request.maxTokens ?? this.defaults.maxTokens
    let maxTokens =
      requested === undefined
        ? this.maxTokensCeiling
        : this.maxTokensCeiling === undefined
          ? requested
          : Math.min(requested, this.maxTokensCeiling)
    for (let downgrades = 0; ; ) {
      let response: Response
      try {
        response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
          body: this.body(request, stream, maxTokens),
          signal: this.signal(request)
        })
      } catch (error) {
        if (request.signal?.aborted) throw new LlmGatewayError('cancelled', 'LLM 请求已取消')
        const name = (error as Error)?.name
        if (name === 'TimeoutError' || name === 'AbortError') {
          throw new LlmGatewayError('timeout', `LLM 请求超时：${(error as Error).message}`)
        }
        throw new LlmGatewayError('network', `LLM 网络错误：${(error as Error).message}`)
      }
      if (response.ok) return response
      const text = await response.text().catch(() => '')
      // 自动匹配的是模型官方最大输出：个别网关只接受更小的 max_tokens，
      // 400/413/422 且报错点名 max_tokens 时减半重试，并记住这个上限（不改用户设置）。
      if (
        downgrades < 8 &&
        (response.status === 400 || response.status === 413 || response.status === 422) &&
        maxTokens !== undefined &&
        maxTokens > 1024 &&
        /max[_\s-]?(?:output[_\s-]?|completion[_\s-]?)?tokens?\b|maximum\s+(?:allowed\s+)?(?:output\s+)?tokens?\b/i.test(text)
      ) {
        downgrades += 1
        maxTokens = Math.max(1024, Math.floor(maxTokens / 2))
        this.maxTokensCeiling = maxTokens
        continue
      }
      if (
        !this.promptCacheKeyRejected &&
        request.promptCacheKey &&
        (response.status === 400 || response.status === 422) &&
        /prompt_cache_key|cache_key|unknown\s+(?:parameter|field)|extra[_\s-]?forbidden/i.test(text)
      ) {
        this.promptCacheKeyRejected = true
        continue
      }
      const retryAfter = response.headers?.get?.('retry-after') ?? null
      throw classifyLlmFailure(response.status, text, parseRetryAfter(retryAfter))
    }
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const response = await this.post(request, false)
    let payload: {
      model?: string
      choices?: Array<{
        finish_reason?: string | null
        message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    try {
      payload = (await response.json()) as typeof payload
    } catch (error) {
      if (request.signal?.aborted) throw new LlmGatewayError('cancelled', 'LLM 请求已取消')
      if ((error as Error)?.name === 'SyntaxError') {
        throw new LlmGatewayError('invalid_json', 'LLM 响应不是合法 JSON')
      }
      throw new LlmGatewayError('network', `LLM 响应读取中断：${(error as Error).message}`)
    }
    const choice = payload.choices?.[0]
    const message = choice?.message
    if (!message) throw new LlmGatewayError('invalid_response', 'LLM 响应缺少 choices[0].message')
    const usage = payload.usage ? normalizeUsage(payload.usage, this.defaults.cacheUsagePath) : undefined
    if (choice?.finish_reason === 'length') {
      throw new LlmGatewayError('truncated', 'LLM 输出被截断（finish_reason=length）', undefined, undefined, usage)
    }
    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((call) => {
      let args: unknown = {}
      try {
        args = call.function.arguments ? JSON.parse(call.function.arguments) : {}
      } catch {
        args = {}
      }
      return { id: call.id, name: call.function.name, arguments: args }
    })
    return {
      content: message.content ?? '',
      toolCalls,
      ...(usage ? { usage } : {}),
      ...(payload.model ? { model: payload.model } : {})
    }
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    const response = await this.post(request, true)
    if (!response.body) {
      const full = await this.complete(request)
      for (const char of full.content) yield { type: 'text', text: char }
      for (const call of full.toolCalls) yield { type: 'tool_call', call }
      yield { type: 'done', response: full }
      return
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    let usage: LlmUsage | undefined
    const partial = new Map<number, { id: string; name: string; arguments: string }>()
    let finishReason: string | null | undefined
    let servedModel: string | undefined
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') continue
          let event: {
            model?: string
            choices?: Array<{
              finish_reason?: string | null
              delta?: {
                content?: string | null
                tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }>
              }
            }>
            usage?: { prompt_tokens?: number; completion_tokens?: number }
          }
          try {
            event = JSON.parse(data) as typeof event
          } catch {
            continue
          }
          if (event.model) servedModel = event.model
          if (event.usage) {
            usage = normalizeUsage(event.usage, this.defaults.cacheUsagePath)
          }
          const choice = event.choices?.[0]
          if (!choice) continue
          if (choice.finish_reason) finishReason = choice.finish_reason
          const delta = choice.delta
          if (delta?.content) {
            content += delta.content
            yield { type: 'text', text: delta.content }
          }
          for (const call of delta?.tool_calls ?? []) {
            const existing = partial.get(call.index) ?? { id: '', name: '', arguments: '' }
            if (call.id) existing.id = call.id
            if (call.function?.name) existing.name += call.function.name
            if (call.function?.arguments) existing.arguments += call.function.arguments
            partial.set(call.index, existing)
          }
        }
      }
    } catch (error) {
      if (error instanceof LlmGatewayError) throw error
      if (request.signal?.aborted) throw new LlmGatewayError('cancelled', 'LLM 请求已取消')
      const name = (error as Error)?.name
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new LlmGatewayError('timeout', `LLM 流式请求超时：${(error as Error).message}`)
      }
      throw new LlmGatewayError('network', `LLM 流式连接中断：${(error as Error).message}`)
    } finally {
      reader.releaseLock()
    }
    if (finishReason === 'length') {
      throw new LlmGatewayError('truncated', 'LLM 流式输出被截断（finish_reason=length）')
    }
    const toolCalls: ToolCall[] = [...partial.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => {
        let args: unknown = {}
        try {
          args = call.arguments ? JSON.parse(call.arguments) : {}
        } catch {
          args = {}
        }
        return { id: call.id, name: call.name, arguments: args }
      })
    const full: LlmResponse = { content, toolCalls, ...(usage ? { usage } : {}), ...(servedModel ? { model: servedModel } : {}) }
    for (const call of toolCalls) yield { type: 'tool_call', call }
    yield { type: 'done', response: full }
  }
}

type MockScript = LlmResponse | ((request: LlmRequest, index: number) => LlmResponse | Promise<LlmResponse>)

/** 固定脚本 Provider：门禁用，不发网络。 */
export class MockProvider implements LlmProvider {
  readonly name = 'mock'
  private index = 0

  constructor(private readonly script: MockScript[]) {}

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const entry = this.script[this.index]
    if (!entry) throw new LlmError('no_script', `MockProvider 脚本已用完（第 ${this.index + 1} 次）`)
    this.index += 1
    return typeof entry === 'function' ? entry(request, this.index - 1) : entry
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    const response = await this.complete(request)
    for (const char of response.content) yield { type: 'text', text: char }
    for (const call of response.toolCalls) yield { type: 'tool_call', call }
    yield { type: 'done', response }
  }
}
