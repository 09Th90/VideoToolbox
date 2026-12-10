// @version 4.22.5

import type { RpcMessage } from '@vt/shared'
import type { HostTransport } from './types'

/**
 * Electron utilityProcess 传输：process.parentPort + 一个初始化时下发的 MessagePort。
 *
 * 兼容两种父进程行为：
 * - 标准路径：父进程先 postMessage({type:'init'}, [port])，后续 RPC 全走该 port；
 * - 退化路径：父进程直接在 parentPort 上发 RPC（spike/调试用）。
 *
 * 注意：Node 侧 MessagePort 需要 start() 才会派发消息；Electron 的 parentPort 自动派发。
 */

interface MessagePortLike {
  on(event: 'message', listener: (value: unknown) => void): void
  postMessage(message: unknown): void
  start?(): void
  close?(): void
  off?(event: 'message', listener: (value: unknown) => void): void
  removeListener?(event: 'message', listener: (value: unknown) => void): void
}

interface ParentPortLike {
  on(event: 'message', listener: (event: unknown) => void): void
  postMessage(message: unknown, transfer?: unknown[]): void
  start?(): void
  off?(event: 'message', listener: (event: unknown) => void): void
  removeListener?(event: 'message', listener: (event: unknown) => void): void
}

interface ParentPortEvent {
  data?: unknown
  ports?: MessagePortLike[]
}

function parentPortOf(): ParentPortLike | null {
  const candidate = (process as unknown as { parentPort?: ParentPortLike }).parentPort
  return candidate && typeof candidate.on === 'function' ? candidate : null
}

function unwrap(event: unknown): unknown {
  if (event && typeof event === 'object' && 'data' in (event as Record<string, unknown>)) {
    return (event as ParentPortEvent).data
  }
  return event
}

export class ElectronParentPortTransport implements HostTransport {
  private readonly parentPort: ParentPortLike | null
  private port: MessagePortLike | null = null
  private messageHandler: ((message: unknown) => void) | null = null
  private closeHandler: (() => void) | null = null
  private readonly onParentMessage = (event: unknown): void => this.receiveFromParent(event)
  private readonly onPortMessage = (value: unknown): void => this.messageHandler?.(unwrap(value))
  private started = false
  private closed = false

  constructor(parentPort: ParentPortLike | null = parentPortOf()) {
    this.parentPort = parentPort
  }

  async start(): Promise<void> {
    if (this.started) return
    if (!this.parentPort) throw new Error('process.parentPort 不可用：不在 Electron utilityProcess 中')
    this.started = true
    this.parentPort.on('message', this.onParentMessage)
    this.parentPort.start?.()
  }

  private receiveFromParent(event: unknown): void {
    const ports = (event as ParentPortEvent | null)?.ports
    if (Array.isArray(ports) && ports.length > 0) {
      this.adoptPort(ports[0])
      return
    }
    this.messageHandler?.(unwrap(event))
  }

  private adoptPort(port: MessagePortLike): void {
    if (this.port === port) return
    this.port = port
    port.on('message', this.onPortMessage)
    port.start?.()
  }

  send(message: RpcMessage): void {
    if (this.closed) return
    if (this.port) this.port.postMessage(message)
    else this.parentPort?.postMessage(message)
  }

  onMessage(handler: (message: unknown) => void): void {
    this.messageHandler = handler
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.port?.off?.('message', this.onPortMessage)
    this.port?.removeListener?.('message', this.onPortMessage)
    this.port?.close?.()
    this.port = null
    this.parentPort?.off?.('message', this.onParentMessage)
    this.parentPort?.removeListener?.('message', this.onParentMessage)
    this.closeHandler?.()
  }
}
