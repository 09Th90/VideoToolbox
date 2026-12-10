// @version 4.22.5

import type { RpcErrorCode, RpcRequest, RpcResponse } from '@vt/shared'

export interface RpcContext {
  readonly signal: AbortSignal
}

export type RpcHandler = (params: unknown, ctx: RpcContext) => Promise<unknown> | unknown

export class RpcHandlerError extends Error {
  readonly code: RpcErrorCode | string

  constructor(code: RpcErrorCode | string, message: string, readonly data?: unknown) {
    super(message)
    this.name = 'RpcHandlerError'
    this.code = code
  }
}

/**
 * 方法注册与调用分发。
 *
 * 约束：
 * - 方法名唯一，重复注册直接抛错（与桌面端 IPC 注册器同口径）；
 * - 每个调用有独立 AbortController，Host 关闭/取消时统一中止；
 * - 处理器抛错统一转结构化 RpcError，不让异常穿透传输层。
 */
export class RpcDispatcher {
  private readonly handlers = new Map<string, RpcHandler>()
  private readonly inflight = new Set<AbortController>()
  private closed = false

  register(method: string, handler: RpcHandler): void {
    if (!method.trim()) throw new Error('RPC 方法名不能为空')
    if (this.handlers.has(method)) throw new Error(`RPC 方法重复注册：${method}`)
    this.handlers.set(method, handler)
  }

  methods(): string[] {
    return [...this.handlers.keys()].sort()
  }

  async handle(request: RpcRequest): Promise<RpcResponse> {
    const handler = this.handlers.get(request.method)
    if (!handler) {
      return {
        id: request.id,
        error: { code: 'method_not_found', message: `未知 RPC 方法：${request.method}` }
      }
    }
    if (this.closed) {
      return { id: request.id, error: { code: 'shutting_down', message: 'Host 正在关闭' } }
    }

    const controller = new AbortController()
    this.inflight.add(controller)
    try {
      const result = await handler(request.params, { signal: controller.signal })
      return { id: request.id, result: result ?? null }
    } catch (error) {
      if (controller.signal.aborted) {
        return { id: request.id, error: { code: 'cancelled', message: '调用已取消' } }
      }
      if (error instanceof RpcHandlerError) {
        return { id: request.id, error: { code: error.code, message: error.message, data: error.data } }
      }
      const message = error instanceof Error ? error.message : String(error)
      return { id: request.id, error: { code: 'internal', message } }
    } finally {
      this.inflight.delete(controller)
    }
  }

  abortAll(): void {
    for (const controller of this.inflight) controller.abort()
    this.inflight.clear()
  }

  close(): void {
    this.closed = true
    this.abortAll()
    this.handlers.clear()
  }
}
