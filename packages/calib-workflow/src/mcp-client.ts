// @version 4.22.5

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'

export interface CalibToolPort {
  start(): Promise<void>
  callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T>
  close(): Promise<void>
}

export interface StdioCalibOptions {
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

export class McpToolError extends Error {
  constructor(
    message: string,
    readonly tool: string
  ) {
    super(message)
    this.name = 'McpToolError'
  }
}

/** 一 run 一进程的 stdio MCP 客户端；不做跨 run 复用，避免共享会话状态。 */
export class StdioCalibToolPort implements CalibToolPort {
  private child: ChildProcessWithoutNullStreams | null = null
  private readonly pending = new Map<number, PendingCall>()
  private nextId = 1
  private stderr = ''

  constructor(private readonly options: StdioCalibOptions) {}

  async start(): Promise<void> {
    if (this.child) return
    // Python 默认按系统 ANSI 码页写 stderr（中文路径会变成乱码），统一强制 UTF-8。
    const baseEnv = this.options.env ?? process.env
    const env: NodeJS.ProcessEnv = {
      ...baseEnv,
      PYTHONUTF8: baseEnv.PYTHONUTF8 ?? '1',
      PYTHONIOENCODING: baseEnv.PYTHONIOENCODING ?? 'utf-8'
    }
    const child = spawn(this.options.command, this.options.args, {
      cwd: this.options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('exit', (code) => {
      const argv = [this.options.command, ...this.options.args].join(' ')
      this.rejectAll(new Error(`MCP 进程退出（code=${code}）：${argv}\n${this.stderr.trim()}`))
    })
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => this.onLine(line))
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
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'vt-calib-workflow', version: '0.1.0' }
    })
    this.notify('notifications/initialized', {})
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

  private request(method: string, params: unknown): Promise<unknown> {
    const child = this.child
    if (!child) return Promise.reject(new Error('MCP 客户端未启动'))
    const id = this.nextId++
    const timeoutMs = this.options.timeoutMs ?? 30000
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP 调用超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  private notify(method: string, params: unknown): void {
    this.child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = (await this.request('tools/call', { name, arguments: args })) as {
      isError?: boolean
      content?: Array<{ text?: string }>
      structuredContent?: { data?: T }
    }
    if (result.isError) {
      throw new McpToolError(result.content?.[0]?.text || `工具失败：${name}`, name)
    }
    return (result.structuredContent?.data ?? result) as T
  }

  kill(): void {
    const child = this.child
    this.child = null
    this.rejectAll(new Error('MCP 客户端已强制终止'))
    if (!child) return
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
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
