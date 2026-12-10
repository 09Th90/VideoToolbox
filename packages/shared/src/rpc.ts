// @version 4.22.5

/**
 * VT Agent Host RPC 协议（P0 最小集）。
 *
 * 传输层无关：Electron 内走 MessagePort，CI/headless 走 NDJSON over stdio。
 * 消息形状与 JSON-RPC 2.0 语义一致，但不引入其版本字段，避免与 MCP 混淆。
 */

export const AGENT_PROTOCOL_VERSION = 1

export type RpcId = string

export interface RpcRequest {
  id: RpcId
  method: string
  params?: unknown
}

export interface RpcError {
  code: RpcErrorCode | string
  message: string
  data?: unknown
}

export interface RpcResponse {
  id: RpcId
  result?: unknown
  error?: RpcError
}

export interface RpcEvent {
  method: string
  params?: unknown
}

export type RpcMessage = RpcRequest | RpcResponse | RpcEvent

export type RpcErrorCode =
  | 'invalid_request'
  | 'method_not_found'
  | 'invalid_params'
  | 'internal'
  | 'cancelled'
  | 'shutting_down'

export interface HostCapabilities {
  name: 'vt-agent-host'
  protocol: number
  version: string
  node: string
  electron?: string
  methods: string[]
}

export function isRpcRequest(message: unknown): message is RpcRequest {
  if (!message || typeof message !== 'object') return false
  const value = message as Record<string, unknown>
  return typeof value.id === 'string' && typeof value.method === 'string' && value.method.length > 0
}

export function isRpcResponse(message: unknown): message is RpcResponse {
  if (!message || typeof message !== 'object') return false
  const value = message as Record<string, unknown>
  return typeof value.id === 'string' && !('method' in value)
}

export function isRpcEvent(message: unknown): message is RpcEvent {
  if (!message || typeof message !== 'object') return false
  const value = message as Record<string, unknown>
  return typeof value.method === 'string' && !('id' in value)
}
