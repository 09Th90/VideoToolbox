// @version 4.22.5

import { MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron'
import type { AgentHostPingResult, AgentHostStatus } from '../../shared/types'
import { hostHashPathOf, verifyHostEntry } from './host-paths'

export interface HostSupervisorOptions {
  entry: string
  onStatus?: (status: AgentHostStatus) => void
  onLog?: (scope: 'stdout' | 'stderr', text: string) => void
  /** v3 W3：Host → Main 的 RpcEvent（无 id 的 method 消息），如 calib.event。 */
  onEvent?: (method: string, params: unknown) => void
  pingTimeoutMs?: number
  maxRestarts?: number
  restartBaseMs?: number
  /** 测试注入：替换 utilityProcess.fork。 */
  fork?: typeof utilityProcess.fork
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const MAX_LAST_ERROR = 500

/**
 * Agent Host 生命周期管理器（跑在 Electron Main）。
 *
 * - 只用 `utilityProcess.fork`，不把 Host 逻辑放进 Main；
 * - 启动前校验 `agent-host.sha256`，失败直接 failed，不回退到未校验入口；
 * - 通过 MessageChannelMain 下发独立 MessagePort，RPC 不占用 parentPort；
 * - 非预期退出按 0.5s/1s/2s 退避重启，最多 3 次；超过后 failed，等待人工/下次启动；
 * - 所有状态变化经 `onStatus` 推送，渲染层只读。
 */
export class AgentHostSupervisor {
  private readonly entry: string
  private readonly onStatus: (status: AgentHostStatus) => void
  private readonly onLog: (scope: 'stdout' | 'stderr', text: string) => void
  private readonly onEvent: (method: string, params: unknown) => void
  private readonly pingTimeoutMs: number
  private readonly maxRestarts: number
  private readonly restartBaseMs: number
  private readonly fork: typeof utilityProcess.fork

  private child: UtilityProcess | null = null
  private port: MessagePortMain | null = null
  private channel: MessageChannelMain | null = null
  private pending = new Map<string, PendingRequest>()
  private requestSeq = 0
  private restartTimer: NodeJS.Timeout | null = null
  private readonly stderrTail: string[] = []

  private state: AgentHostStatus['state'] = 'stopped'
  private pid: number | null = null
  private restarts = 0
  private lastPingMs: number | null = null
  private readyAt: number | null = null
  private lastError: string | null = null
  private stopping = false

  constructor(options: HostSupervisorOptions) {
    this.entry = options.entry
    this.onStatus = options.onStatus ?? (() => undefined)
    this.onLog = options.onLog ?? (() => undefined)
    this.onEvent = options.onEvent ?? (() => undefined)
    this.pingTimeoutMs = options.pingTimeoutMs ?? 3000
    this.maxRestarts = options.maxRestarts ?? 3
    this.restartBaseMs = options.restartBaseMs ?? 500
    this.fork = options.fork ?? utilityProcess.fork
  }

  status(): AgentHostStatus {
    return {
      state: this.state,
      pid: this.pid,
      restarts: this.restarts,
      lastPingMs: this.lastPingMs,
      readyAt: this.readyAt,
      lastError: this.lastError,
      entry: this.entry,
      transport: 'utility-process'
    }
  }

  start(): void {
    if (this.state === 'starting' || this.state === 'ready' || this.state === 'restarting') return
    this.stopping = false
    this.restarts = 0
    this.lastError = null
    this.launch()
  }

  private launch(): void {
    const verified = verifyHostEntry(this.entry)
    if (!verified.ok) {
      const reason =
        verified.expected === null
          ? `Host 完整性文件缺失：${hostHashPathOf(this.entry)}`
          : `Host 哈希不匹配：expected=${verified.expected} actual=${verified.actual}`
      this.fail(reason)
      return
    }

    this.transition('starting')
    try {
      this.channel = new MessageChannelMain()
      this.port = this.channel.port1
      this.port.on('message', (event) => this.handlePortMessage(event.data))
      this.port.start()

      const child = this.fork(this.entry, [], {
        serviceName: 'vt-agent-host',
        stdio: 'pipe',
        env: { ...process.env, VT_HOST_TRANSPORT: 'parent-port' }
      })
      this.child = child
      this.pid = child.pid ?? null

      child.stdout?.on('data', (chunk: Buffer) => this.onLog('stdout', chunk.toString('utf8')))
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        this.stderrTail.push(text.trim())
        while (this.stderrTail.length > 8) this.stderrTail.shift()
        this.onLog('stderr', text)
      })

      child.on('exit', (code) => this.handleExit(code))
      child.postMessage({ type: 'init' }, [this.channel.port2])
      this.probeReady(child, 0)
    } catch (error) {
      this.fail(`Host 启动异常：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private probeReady(child: UtilityProcess, attempt: number): void {
    if (this.child !== child || this.state === 'failed' || this.stopping) return
    this.request('host.ping', undefined, Math.min(this.pingTimeoutMs, 1500))
      .then(() => {
        if (this.child !== child || this.stopping) return
        this.pid = child.pid ?? null
        this.readyAt = this.readyAt ?? Date.now()
        this.transition('ready')
      })
      .catch(() => {
        if (this.child !== child || this.stopping) return
        if (attempt >= 14) {
          this.fail('Host 启动超时：15 次 ping 未收到 pong')
          return
        }
        setTimeout(() => this.probeReady(child, attempt + 1), 200)
      })
  }

  private handlePortMessage(raw: unknown): void {
    const message = raw as { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { message?: string; code?: string } } | null
    if (!message) return
    if (typeof message.method === 'string' && typeof message.id !== 'string') {
      this.onEvent(message.method, message.params)
      return
    }
    if (typeof message.id !== 'string') return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) {
      const error = new Error(message.error.message || 'Host RPC 失败') as Error & { code?: string }
      error.code = message.error.code
      pending.reject(error)
      return
    }
    pending.resolve(message.result)
  }

  private request(method: string, params?: unknown, timeoutMs = this.pingTimeoutMs): Promise<unknown> {
    if (!this.port) return Promise.reject(new Error('Host 传输未就绪'))
    const id = `h${++this.requestSeq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Host RPC 超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.port?.postMessage({ id, method, ...(params === undefined ? {} : { params }) })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** 供 AgentRpcClient 复用的业务 RPC 入口；不经 preload。 */
  requestRpc<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    return this.request(method, params, timeoutMs) as Promise<T>
  }

  async ping(): Promise<AgentHostPingResult> {    const started = Date.now()
    const result = (await this.request('host.ping')) as { pong?: boolean; ts?: number; uptimeMs?: number }
    if (!result?.pong) throw new Error('Host ping 返回无效')
    this.lastPingMs = Date.now() - started
    return {
      pong: true,
      ts: typeof result.ts === 'number' ? result.ts : Date.now(),
      uptimeMs: typeof result.uptimeMs === 'number' ? result.uptimeMs : 0,
      pid: this.pid
    }
  }

  private handleExit(code: number | null): void {
    this.cleanupPort()
    this.child = null
    this.pid = null
    if (this.stopping) {
      this.transition('stopped')
      return
    }
    const tail = this.stderrTail.join('\n').slice(-MAX_LAST_ERROR)
    this.lastError = `Host 退出 code=${String(code)}${tail ? `：${tail}` : ''}`
    this.restarts += 1
    if (this.restarts > this.maxRestarts) {
      this.fail(`Host 连续退出，已达重启上限 ${this.maxRestarts} 次`)
      return
    }
    this.transition('restarting')
    const delay = this.restartBaseMs * 2 ** (this.restarts - 1)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.launch()
    }, delay)
  }

  private fail(reason: string): void {
    this.lastError = reason.slice(0, MAX_LAST_ERROR)
    this.transition('failed')
  }

  private transition(next: AgentHostStatus['state']): void {
    this.state = next
    this.onStatus(this.status())
  }

  private cleanupPort(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Host 连接已关闭'))
    }
    this.pending.clear()
    try {
      this.port?.close()
    } catch {
      /* 已关闭 */
    }
    try {
      this.channel?.port1.close()
      this.channel?.port2.close()
    } catch {
      /* 已关闭 */
    }
    this.port = null
    this.channel = null
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const child = this.child
    this.cleanupPort()
    if (!child) {
      this.transition('stopped')
      return
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        child.kill()
      } catch {
        clearTimeout(timer)
        resolve()
      }
    })
    this.child = null
    this.pid = null
    this.transition('stopped')
  }
}
