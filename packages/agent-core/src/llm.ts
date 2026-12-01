import type { AgentMessage, ToolCall } from './types'

export interface LlmToolSpec {
  name: string
  description: string
  parameters: unknown
}

export interface LlmRequest {
  messages: AgentMessage[]
  tools?: LlmToolSpec[]
  signal?: AbortSignal
  temperature?: number
}

export interface LlmUsage {
  promptTokens: number
  completionTokens: number
}

export interface LlmResponse {
  content: string
  toolCalls: ToolCall[]
  usage?: LlmUsage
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

/** OpenAI-compatible `/chat/completions` 适配器（无 SDK 依赖）。 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly model: string
  private readonly fetchImpl: typeof fetch

  constructor(options: { baseUrl: string; apiKey: string; model: string; name?: string; fetchImpl?: typeof fetch }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey
    this.model = options.model
    this.name = options.name ?? 'openai-compatible'
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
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
        ...(request.temperature === undefined ? {} : { temperature: request.temperature })
      }),
      signal: request.signal
    })
    if (!response.ok) {
      throw new LlmError('http', `LLM HTTP ${response.status}：${(await response.text()).slice(0, 200)}`)
    }
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const message = payload.choices?.[0]?.message
    if (!message) throw new LlmError('invalid_response', 'LLM 响应缺少 choices[0].message')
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
      ...(payload.usage
        ? {
            usage: {
              promptTokens: payload.usage.prompt_tokens ?? 0,
              completionTokens: payload.usage.completion_tokens ?? 0
            }
          }
        : {})
    }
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
