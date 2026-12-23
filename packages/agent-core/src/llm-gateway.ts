
import {
  LlmGatewayError,
  OpenAiCompatibleProvider,
  type LlmProvider,
  type LlmReasoningEffort,
  type LlmRequest,
  type LlmResponse,
  type LlmStreamChunk,
  type LlmErrorKind
} from './llm.js'

/** v3 W2：常驻 LLM 网关——角色路由 / 能力探测降级 / 错误分类重试 / preflight / 计量 / 脱敏。 */

export interface LlmCapabilities {
  tools: boolean
  parallelToolCalls: boolean
  jsonSchema: boolean
  stream: boolean
  /** 端点是否接受思考相关参数（总闸；400 探测到明确字段时再细分下面两项）。 */
  thinking: boolean
  /** 端点是否接受 enable_thinking；false 时只省略该字段，不丢 reasoning_effort。 */
  enableThinking: boolean
  /** 端点是否接受 reasoning_effort；false 时只省略该字段，不关闭思考。 */
  reasoningEffort: boolean
}

export const DEFAULT_CAPABILITIES: LlmCapabilities = {
  tools: true,
  parallelToolCalls: true,
  jsonSchema: true,
  stream: true,
  thinking: true,
  enableThinking: true,
  reasoningEffort: true
}

export interface LlmRoleConfig {
  baseUrl: string
  apiKey: string
  model: string
  name?: string
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  /** 2026-12-22：按角色默认思考开关；不填=不发 enable_thinking（沿用端点默认）。 */
  thinking?: boolean
  /** 思考强度档位（五档；thinking!==false 时随请求下发）。 */
  reasoningEffort?: LlmReasoningEffort
  /** 显式能力声明优先于探测（v2 §6.5 口径）。 */
  capabilities?: Partial<LlmCapabilities>
  /** v1.2：通用前缀缓存配置（不按 baseUrl 硬编码判断供应商）。 */
  cacheMode?: 'auto' | 'explicit' | 'off'
  cacheTtlSeconds?: number
  cachePricingRatio?: number
  cacheUsagePath?: string
}

export interface GatewayUsage {
  requests: number
  promptTokens: number
  completionTokens: number
  /** 归一化后的累计缓存命中输入 token。 */
  cachedPromptTokens: number
  /** 不可观测时为 null，避免误导显示 0%。 */
  cacheHitRate: number | null
  cacheObservable: boolean
  /** 累计隐式思考 token（供应商返回 reasoning_tokens 时才有）。 */
  reasoningTokens: number
  errors: number
  retries: number
  /** 已收到并完成计量的请求数（与 requests 对比可发现未回收请求）。 */
  completedRequests?: number
  /** 客户端超时次数；unaccountedTimeouts 表示超时且没有 usage 回执、平台可能仍计费的请求。 */
  timeouts?: number
  unaccountedTimeouts?: number
  /** 平台响应实际回报的服务模型分布（请求次数）。 */
  servedModels?: Record<string, number>
  /** 按平台实际服务模型汇总的请求与 token 用量。 */
  byModel?: Record<
    string,
    {
      requests: number
      completedRequests: number
      promptTokens: number
      completionTokens: number
      cachedPromptTokens: number
      timeouts: number
      unaccountedTimeouts: number
    }
  >
}

export interface LlmGatewayOptions {
  roles: Record<string, LlmRoleConfig>
  fetchImpl?: typeof fetch
  retry?: { maxAttempts?: number; baseDelayMs?: number; maxDelayMs?: number }
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  random?: () => number
}

export interface PreflightResult {
  ok: boolean
  kind?: LlmErrorKind
  message?: string
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LlmGatewayError('cancelled', '重试等待被取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new LlmGatewayError('cancelled', '重试等待被取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 端点不支持某能力时的 400 文案探测（启发式；显式声明永远优先）。 */
function probeCapability(message: string): Partial<LlmCapabilities> | undefined {
  const text = message.toLowerCase()
  const unsupported = /unsupported|not support|invalid|unknown|unrecognized|does not|not allowed|不支持/.test(text)
  if (!unsupported) return undefined
  // 按报错点名字段细分降级：enable_thinking 不支持只去掉开关，reasoning_effort 不支持只去掉强度；
  // 不能像旧逻辑那样一看到思考参数报错就把整个 thinking 关掉。
  if (/enable_thinking/.test(text)) {
    return { enableThinking: false }
  }
  if (/reasoning[_\s-]?effort/.test(text)) {
    return { reasoningEffort: false }
  }
  if (/\bthinking\b/.test(text)) {
    return { thinking: false }
  }
  if (/tool/.test(text)) {
    return { tools: false, parallelToolCalls: false }
  }
  if (/response_format|json_schema/.test(text)) {
    return { jsonSchema: false }
  }
  if (/stream/.test(text)) {
    return { stream: false }
  }
  return undefined
}

/** 绑定角色的 Provider 适配器：AgentRuntime 经它获得重试/计量/能力降级。 */
class GatewayRoleProvider implements LlmProvider {
  readonly name: string

  constructor(
    private readonly gateway: LlmGateway,
    private readonly role: string
  ) {
    this.name = `gateway:${role}`
  }

  complete(request: LlmRequest): Promise<LlmResponse> {
    return this.gateway.complete(this.role, request)
  }

  stream(request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    return this.gateway.stream(this.role, request)
  }
}

export class LlmGateway {
  private readonly roles: Record<string, LlmRoleConfig>
  private readonly fetchImpl?: typeof fetch
  private readonly retry: { maxAttempts: number; baseDelayMs: number; maxDelayMs: number }
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly random: () => number
  private readonly providers = new Map<string, GatewayRoleProvider>()
  private readonly rawProviders = new Map<string, OpenAiCompatibleProvider>()
  private readonly caps = new Map<string, LlmCapabilities>()
  private readonly usageMap = new Map<string, GatewayUsage>()

  constructor(options: LlmGatewayOptions) {
    this.roles = options.roles
    this.fetchImpl = options.fetchImpl
    this.retry = {
      maxAttempts: options.retry?.maxAttempts ?? 3,
      baseDelayMs: options.retry?.baseDelayMs ?? 500,
      maxDelayMs: options.retry?.maxDelayMs ?? 15000
    }
    this.sleep = options.sleep ?? defaultSleep
    this.random = options.random ?? Math.random
    for (const role of Object.keys(this.roles)) {
      this.caps.set(role, { ...DEFAULT_CAPABILITIES, ...this.roles[role].capabilities })
      this.usageMap.set(role, {
        requests: 0,
        promptTokens: 0,
        completionTokens: 0,
        cachedPromptTokens: 0,
        cacheHitRate: null,
        cacheObservable: false,
        reasoningTokens: 0,
        errors: 0,
        retries: 0,
        completedRequests: 0,
        timeouts: 0,
        unaccountedTimeouts: 0,
        servedModels: {}
      })
    }
  }

  providerFor(role: string): LlmProvider {
    const config = this.roles[role]
    if (!config) throw new LlmGatewayError('http', `未知 LLM 角色：${role}`)
    let provider = this.providers.get(role)
    if (!provider) {
      provider = new GatewayRoleProvider(this, role)
      this.providers.set(role, provider)
    }
    return provider
  }

  /** 底层 HTTP Provider（complete/stream 内部使用；providerFor 是给 AgentRuntime 的适配器，二者不可混用）。 */
  private rawProviderFor(role: string): OpenAiCompatibleProvider {
    const config = this.roles[role]
    if (!config) throw new LlmGatewayError('http', `未知 LLM 角色：${role}`)
    let provider = this.rawProviders.get(role)
    if (!provider) {
      provider = new OpenAiCompatibleProvider({
        // Python 侧 base_url 可能已带 /chat/completions 后缀，这里统一剥离。
        baseUrl: config.baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/, ''),
        apiKey: config.apiKey,
        model: config.model,
        name: config.name ?? `raw:${role}`,
        fetchImpl: this.fetchImpl,
        maxTokens: config.maxTokens,
        timeoutMs: config.timeoutMs,
        cacheUsagePath: config.cacheUsagePath
      })
      this.rawProviders.set(role, provider)
    }
    return provider
  }

  capabilitiesFor(role: string): LlmCapabilities {
    return this.caps.get(role) ?? DEFAULT_CAPABILITIES
  }

  usage(): Record<string, GatewayUsage> {
    return Object.fromEntries([...this.usageMap].map(([role, usage]) => [role, { ...usage }]))
  }

  /** 错误消息脱敏：任何角色的密钥都不允许出现在日志/事件里。 */
  redact(text: string): string {
    let result = text
    for (const config of Object.values(this.roles)) {
      if (config.apiKey && config.apiKey.length >= 6) {
        result = result.split(config.apiKey).join('***')
      }
    }
    return result
  }

  private meter(
    role: string,
    response?: LlmResponse,
    error?: boolean,
    meta?: { timeout?: boolean; unaccountedTimeout?: boolean }
  ): void {
    const usage = this.usageMap.get(role)
    if (!usage) return
    usage.requests += 1
    if (error) usage.errors += 1
    else usage.completedRequests = (usage.completedRequests ?? 0) + 1
    if (meta?.timeout) {
      usage.timeouts = (usage.timeouts ?? 0) + 1
      if (meta.unaccountedTimeout) usage.unaccountedTimeouts = (usage.unaccountedTimeouts ?? 0) + 1
    }
    if (response?.model) {
      const models = (usage.servedModels ??= {})
      models[response.model] = (models[response.model] ?? 0) + 1
    }
    if (response?.usage) {
      usage.promptTokens += response.usage.promptTokens
      usage.completionTokens += response.usage.completionTokens
      if (response.usage.cacheObservable && response.usage.cachedTokens !== undefined) {
        usage.cacheObservable = true
        usage.cachedPromptTokens += response.usage.cachedTokens
        usage.cacheHitRate = usage.promptTokens > 0 ? usage.cachedPromptTokens / usage.promptTokens : 0
      }
      if (response.usage.reasoningTokens !== undefined) {
        usage.reasoningTokens += response.usage.reasoningTokens
      }
    }
    const modelName = response?.model || this.roles[role]?.model || 'unknown'
    const byModelMap = (usage.byModel ??= {})
    const modelUsage = (byModelMap[modelName] ??= {
      requests: 0,
      completedRequests: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedPromptTokens: 0,
      timeouts: 0,
      unaccountedTimeouts: 0
    })
    modelUsage.requests += 1
    if (error) modelUsage.completedRequests += 0
    else modelUsage.completedRequests += 1
    if (meta?.timeout) {
      modelUsage.timeouts += 1
      if (meta.unaccountedTimeout) modelUsage.unaccountedTimeouts += 1
    }
    if (response?.usage) {
      modelUsage.promptTokens += response.usage.promptTokens
      modelUsage.completionTokens += response.usage.completionTokens
      if (response.usage.cacheObservable && response.usage.cachedTokens !== undefined) {
        modelUsage.cachedPromptTokens += response.usage.cachedTokens
      }
    }
  }

  private adapt(role: string, request: LlmRequest): LlmRequest {
    const config = this.roles[role]
    const caps = this.capabilitiesFor(role)
    const requestedThinking = request.thinking ?? config?.thinking
    const thinkingAllowed = caps.thinking && caps.enableThinking !== false
    const effortAllowed = caps.thinking && caps.reasoningEffort !== false
    // 角色配置的 reasoningEffort 只在开启思考时生效；调用方显式指定的 effort 可独立于 enable_thinking 下发。
    const reasoningEffort = effortAllowed
      ? request.reasoningEffort ?? (requestedThinking === true ? config?.reasoningEffort : undefined)
      : undefined
    const thinking = thinkingAllowed ? requestedThinking : undefined
    let adapted: LlmRequest = {
      ...request,
      temperature: request.temperature ?? config?.temperature,
      maxTokens: request.maxTokens ?? config?.maxTokens,
      timeoutMs: request.timeoutMs ?? config?.timeoutMs,
      ...(thinking === undefined ? {} : { thinking }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort })
    }
    if (!caps.tools) {
      adapted = { ...adapted, tools: undefined, parallelToolCalls: undefined }
    } else if (!caps.parallelToolCalls) {
      adapted = { ...adapted, parallelToolCalls: undefined }
    }
    if (!caps.thinking) {
      adapted = { ...adapted, thinking: undefined, reasoningEffort: undefined }
    }
    if (!caps.jsonSchema && adapted.responseFormat === 'json_schema') {
      adapted = { ...adapted, responseFormat: 'json_object', jsonSchema: undefined }
    }
    return adapted
  }

  private backoffMs(attempt: number, retryAfterMs?: number): number {
    const exponential = Math.min(this.retry.maxDelayMs, this.retry.baseDelayMs * 2 ** (attempt - 1))
    const jitter = this.random() * this.retry.baseDelayMs
    const delay = exponential + jitter
    return retryAfterMs === undefined ? delay : Math.max(delay, retryAfterMs)
  }

  async complete(role: string, request: LlmRequest): Promise<LlmResponse> {
    const provider = this.rawProviderFor(role)
    let adapted = this.adapt(role, request)
    let probed = false
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await provider.complete(adapted)
        this.meter(role, response)
        return response
      } catch (error) {
        const gatewayError =
          error instanceof LlmGatewayError
            ? error
            : new LlmGatewayError('http', this.redact((error as Error).message))
        // 截断等失败响应仍可能已消耗输入/输出 token（例如 single-shot 截断已写入前缀缓存）：
        // 有真实 usage 时计入计量，避免命中率/成本被低估。
        this.meter(
          role,
          gatewayError.usage ? { content: '', toolCalls: [], usage: gatewayError.usage } : undefined,
          true,
          {
            timeout: gatewayError.kind === 'timeout',
            unaccountedTimeout: gatewayError.kind === 'timeout' && !gatewayError.usage
          }
        )
        gatewayError.message = this.redact(gatewayError.message)
        if (!probed && gatewayError.kind === 'http' && gatewayError.status === 400) {
          const downgrade = probeCapability(gatewayError.message)
          if (downgrade) {
            this.caps.set(role, { ...this.capabilitiesFor(role), ...downgrade })
            adapted = this.adapt(role, request)
            probed = true
            continue
          }
        }
        if (gatewayError.retryable && attempt < this.retry.maxAttempts) {
          const usage = this.usageMap.get(role)
          if (usage) usage.retries += 1
          await this.sleep(this.backoffMs(attempt, gatewayError.retryAfterMs), request.signal)
          continue
        }
        throw gatewayError
      }
    }
  }

  async *stream(role: string, request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    const caps = this.capabilitiesFor(role)
    if (!caps.stream) {
      const response = await this.complete(role, request)
      for (const char of response.content) yield { type: 'text', text: char }
      for (const call of response.toolCalls) yield { type: 'tool_call', call }
      yield { type: 'done', response }
      return
    }
    const provider = this.rawProviderFor(role)
    const adapted = this.adapt(role, request)
    let started = false
    for (let attempt = 1; ; attempt += 1) {
      try {
        for await (const chunk of provider.stream!(adapted)) {
          started = true
          if (chunk.type === 'done') this.meter(role, chunk.response)
          yield chunk
        }
        return
      } catch (error) {
        const gatewayError =
          error instanceof LlmGatewayError
            ? error
            : new LlmGatewayError('http', this.redact((error as Error).message))
        gatewayError.message = this.redact(gatewayError.message)
        if (!started) {
          this.meter(role, undefined, true, {
            timeout: gatewayError.kind === 'timeout',
            unaccountedTimeout: gatewayError.kind === 'timeout'
          })
        } else if (gatewayError.kind === 'timeout') {
          const usage = this.usageMap.get(role)
          if (usage) {
            usage.timeouts = (usage.timeouts ?? 0) + 1
            usage.unaccountedTimeouts = (usage.unaccountedTimeouts ?? 0) + 1
          }
        }
        if (!started && gatewayError.retryable && attempt < this.retry.maxAttempts) {
          const usage = this.usageMap.get(role)
          if (usage) usage.retries += 1
          await this.sleep(this.backoffMs(attempt, gatewayError.retryAfterMs), request.signal)
          continue
        }
        throw gatewayError
      }
    }
  }

  /**
   * 长 run 开跑前的小请求探端点：只拦限流/额度类失败，
   * 避免「每块都 429、跑半小时整轮白费」（Python preflight 语义移植）。
   */
  async preflight(role: string): Promise<PreflightResult> {
    try {
      await this.complete(role, {
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 1,
        timeoutMs: this.roles[role]?.timeoutMs ?? 15000
      })
      return { ok: true }
    } catch (error) {
      const kind = error instanceof LlmGatewayError ? error.kind : 'http'
      const message = this.redact((error as Error).message)
      if (kind === 'rate_limit' || kind === 'quota_exhausted') {
        return { ok: false, kind, message }
      }
      return { ok: true, kind, message }
    }
  }
}