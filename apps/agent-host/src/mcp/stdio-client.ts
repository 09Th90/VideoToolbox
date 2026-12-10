// @version 4.22.5

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'

/**
 * P0 诊断用最小 MCP stdio 客户端（NDJSON 分帧）。
 *
 * 这不是 P2 的 McpHub：不含重连、工具快照、命名空间与结果规范化。
 * 它只证明 Host 进程能启动 Python MCP Server、完成 initialize / tools/list / tools/call。
 */

export interface McpProbeOptions {
  command: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class McpStdioClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private readonly pending = new Map<number, PendingCall>()
  private nextId = 1
  private stderr = ''

  constructor(private readonly options: McpProbeOptions) {}

  async start(): Promise<void> {
    if (this.child) return
    const child = spawn(this.options.command, this.options.args, {
      cwd: this.options.cwd,
      env: this.options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('exit', (code) => {
      this.rejectAll(new Error(`MCP 进程退出（code=${code}）：${this.stderr.trim()}`))
    })
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
    reader.on('line', (line) => this.onLine(line))
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('MCP 进程启动超时')), 5000)
      child.once('spawn', () => {
        clearTimeout(timer)
        resolve()
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
  }

  private onLine(line: string): void {
    const text = line.trim()
    if (!text) return
    let message: { id?: number; result?: unknown; error?: { message?: string } }
    try {
      message = JSON.parse(text)
    } catch {
      return
    }
    if (typeof message.id !== 'number') return
    const call = this.pending.get(message.id)
    if (!call) return
    this.pending.delete(message.id)
    clearTimeout(call.timer)
    if (message.error) call.reject(new Error(message.error.message || 'MCP 调用失败'))
    else call.resolve(message.result)
  }

  request(method: string, params: unknown): Promise<unknown> {
    const child = this.child
    if (!child) return Promise.reject(new Error('MCP 客户端未启动'))
    const id = this.nextId++
    const timeoutMs = this.options.timeoutMs ?? 15000
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP 调用超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  notify(method: string, params: unknown): void {
    this.child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  async close(): Promise<void> {
    const child = this.child
    this.child = null
    this.rejectAll(new Error('MCP 客户端已关闭'))
    if (!child) return
    child.stdin.end()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill()
        resolve()
      }, 1500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private rejectAll(error: Error): void {
    for (const [, call] of this.pending) {
      clearTimeout(call.timer)
      call.reject(error)
    }
    this.pending.clear()
  }
}
