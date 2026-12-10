// @version 4.22.5

import { createInterface, type Interface } from 'node:readline'
import type { RpcMessage } from '@vt/shared'
import type { HostTransport } from './types'

/**
 * NDJSON over stdio：CI / headless 调试用。
 *
 * - 一行一条 RPC 消息；
 * - 解析失败只写 stderr，不回错误响应（没有可信 id）；
 * - stdout 只允许协议数据，日志一律 stderr。
 */
export class StdioTransport implements HostTransport {
  private readonly input: NodeJS.ReadableStream
  private readonly output: NodeJS.WritableStream
  private readonly error: NodeJS.WritableStream
  private reader: Interface | null = null
  private messageHandler: ((message: unknown) => void) | null = null
  private closeHandler: (() => void) | null = null
  private started = false

  constructor(options: {
    input?: NodeJS.ReadableStream
    output?: NodeJS.WritableStream
    error?: NodeJS.WritableStream
  } = {}) {
    this.input = options.input ?? process.stdin
    this.output = options.output ?? process.stdout
    this.error = options.error ?? process.stderr
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.reader = createInterface({ input: this.input, crlfDelay: Infinity })
    this.reader.on('line', (line) => {
      const text = line.trim()
      if (!text) return
      try {
        this.messageHandler?.(JSON.parse(text))
      } catch (error) {
        this.error.write(`[host] 非法 NDJSON：${(error as Error).message}\n`)
      }
    })
    this.reader.on('close', () => this.closeHandler?.())
  }

  send(message: RpcMessage): void {
    this.output.write(`${JSON.stringify(message)}\n`)
  }

  onMessage(handler: (message: unknown) => void): void {
    this.messageHandler = handler
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler
  }

  async close(): Promise<void> {
    this.reader?.close()
    this.reader = null
    this.started = false
  }
}
