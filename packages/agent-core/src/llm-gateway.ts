
import {
  LlmGatewayError,
  OpenAiCompatibleProvider,
  type LlmProvider,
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
  /** 端点是否接受 enable_thinking / reasoning_effort 参数（400 探测降级为 false）。 */
  thinking: boolean
}

export const DEFAULT_CAPABILITIES: LlmCapabilities = {
  tools: true,
  parallelToolCalls: true,
  jsonSchema: true,
  stream: true,
  thinking: true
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
  /** 思考强度档位（仅 thinking===true 时生效）。 */
  reasoningEffort?: 'low' | 'medium' | 'high'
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
  if (/enable_thinking|reasoning_effort/.test(text) && /unsupported|not support|invalid|unknown|unrecognized|does not/.test(text)) {
    return { thinking: false }
  }
  if (/tool/.test(text) && /unsupported|not support|invalid|unknown|unrecognized|does not/.test(text)) {
    return { tools: false, parallelToolCalls: false }
  }
  if (/response_format|json_schema/.test(text) && /unsupported|not support|invalid|unknown|unrecognized|does not/.test(text)) {
    return { jsonSchema: false }
  }
  if (/stream/.test(text) && /unsupported|not support|invalid|unknown|unrecognized|does not/.test(text)) {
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
        retries: 0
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

  private meter(role: string, response?: LlmResponse, error?: boolean): void {
    const usage = this.usageMap.get(role)
    if (!usage) return
    usage.requests += 1
    if (error) usage.errors += 1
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
  }

  private adapt(role: string, request: LlmRequest): LlmRequest {
    const config = this.roles[role]
    const caps = this.capabilitiesFor(role)
    const thinking = request.thinking ?? config?.thinking
    const reasoningEffort = request.reasoningEffort ?? (thinking === true ? config?.reasoningEffort : undefined)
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
        this.meter(role, undefined, true)
        const gatewayError =
          error instanceof LlmGatewayError
            ? error
            : new LlmGatewayError('http', this.redact((error as Error).message))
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
        if (!started) this.meter(role, undefined, true)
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