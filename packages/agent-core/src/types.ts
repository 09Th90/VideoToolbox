
/** Agent Core 公共类型：消息、工具调用、事件、运行结果。 */

export type Role = 'system' | 'user' | 'assistant' | 'tool'

export interface ToolCall {
  id: string
  name: string
  arguments: unknown
}

export interface AgentMessage {
  role: Role
  content: string
  /** assistant 消息携带的工具调用。 */
  toolCalls?: ToolCall[]
  /** tool 消息回指的调用 id。 */
  toolCallId?: string
}

export type AgentEventType =
  | 'run.started'
  | 'turn.started'
  | 'assistant.message'
  | 'tool.called'
  | 'tool.result'
  | 'context.pruned'
  | 'verify.started'
  | 'verify.finished'
  | 'turn.finished'
  | 'run.stalled'
  | 'run.finished'
  | 'run.failed'
  | 'run.cancelled'

export interface AgentEvent {
  runId: string
  seq: number
  ts: string
  type: AgentEventType
  data?: unknown
}

export type RunStatus = 'completed' | 'failed' | 'cancelled' | 'max-turns' | 'stalled'

export interface RunUsageSummary {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cachedTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  cacheObservable: boolean
  cacheHitRate?: number
  llmCalls: number
  toolCalls: number
  toolFailures: number
  stalledTurns: number
  verifyAttempts: number
  durationMs: number
}

export interface RunResult {
  runId: string
  status: RunStatus
  messages: AgentMessage[]
  events: AgentEvent[]
  error?: string
  usage?: RunUsageSummary
}

export interface ToolResult {
  callId: string
  name: string
  ok: boolean
  output?: unknown
  error?: string
  durationMs: number
}

export interface JsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: unknown[]
  description?: string
  additionalProperties?: boolean
}

export interface ToolContext {
  runId: string
  signal: AbortSignal
  callId: string
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: JsonSchema
  handler: (args: unknown, ctx: ToolContext) => Promise<unknown> | unknown
}
