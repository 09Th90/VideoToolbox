/**
 * 内置 Hermes 内核常驻客户端（纯 Node，不依赖 electron，可单测）。
 *
 * 与 bridge/kernel_host.py 通信：
 *  - 子进程 stdio[3]（子进程 fd 3，只读）：主进程写入请求/取消帧（一行一帧 UTF-8 NDJSON）
 *  - 子进程 stdio[4]（子进程 fd 4，只写）：主进程读取回复/事件帧（独立写管道，避免 Windows 双向管道多线程锁互斥）
 *  - stdout / stderr 仅作为内核与普通日志输出通道，绝不混入协议帧
 *  - stdin 置 ignore，密钥只通过 init/run_job 帧内存传递（不进 argv / env / config.yaml），任何日志都过 redactSecrets
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import type { Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import * as path from 'node:path'
import { resolveKernelPythonExe } from '../hermes-probe'

export interface KernelLogLine {
  tag: 'stdout' | 'stderr' | 'bridge' | 'err'
  text: string
}

export interface KernelClientOptions {
  root: string
  vendorDir?: string
  hermesHome?: string
  presetDir?: string
  bridgeScript?: string
  pythonExe?: string
  secrets?: string[]
  onEvent?: (ev: Record<string, unknown>) => void
  onLog?: (entry: KernelLogLine) => void
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void
}

interface PendingRequest {
  resolve: (msg: Record<string, unknown>) => void
  reject: (err: Error) => void
  /** null 表示该请求不设客户端超时（如 run_job 长任务）。 */
  timer: NodeJS.Timeout | null
  type: string
}

/** run_job 默认不设客户端硬超时（长字幕校准可达 5–10 小时）；仍可按需传入正数毫秒用于测试/调试。 */
export const RUN_JOB_TIMEOUT_MS = 0

export function runJobTimeoutMs(): number {
  return RUN_JOB_TIMEOUT_MS
}

/**
 * 内核 init 参数的配置指纹：任一字段变化都必须重新 init。
 * 含集群开关与成员列表：改集群配置后不能复用旧 init（旧参数里没有 MoA 成员）。
 */
export function configFingerprintOf(params: Record<string, unknown>): string {
  const ai = (params.ai ?? {}) as Record<string, unknown>
  const calib = (params.calib ?? {}) as Record<string, unknown>
  const hermes = (params.hermes ?? {}) as Record<string, unknown>
  return JSON.stringify([
    ai.baseUrl,
    ai.key,
    ai.textModel,
    calib.reasoningEffort,
    calib.webEnabled,
    calib.clusterEnabled,
    calib.clusterModels,
    hermes.backgroundReview,
    params.mcp
  ])
}

/** 跨 chunk 的 UTF-8 NDJSON 行解码器（纯函数式状态机，便于单测半包/多字节截断） */
export class NdjsonLineDecoder {
  private buf = ''
  private decoder = new StringDecoder('utf8')

  push(chunk: Buffer | string): Record<string, unknown>[] {
    this.buf += typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    const out: Record<string, unknown>[] = []
    let idx: number
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim()
      this.buf = this.buf.slice(idx + 1)
      if (!line) continue
      try {
        const parsed = JSON.parse(line) as unknown
        if (parsed && typeof parsed === 'object') out.push(parsed as Record<string, unknown>)
      } catch {
        // 非协议行忽略（调用方日志流单独走 stdout/stderr）
      }
    }
    return out
  }

  flush(): Record<string, unknown>[] {
    this.buf += this.decoder.end()
    const tail = this.buf.trim()
    this.buf = ''
    if (!tail) return []
    try {
      const parsed = JSON.parse(tail) as unknown
      return parsed && typeof parsed === 'object' ? [parsed as Record<string, unknown>] : []
    } catch {
      return []
    }
  }
}

/** 脱敏：明文与 JSON 字符串转义形态都替换为占位符 */
export function redactSecrets(text: string, secrets: Iterable<string>): string {
  let out = text
  const list = [...secrets].filter((s) => typeof s === 'string' && s.length >= 8).sort((a, b) => b.length - a.length)
  for (const s of list) {
    if (out.includes(s)) out = out.split(s).join('***REDACTED***')
    const escaped = JSON.stringify(s).slice(1, -1)
    if (escaped !== s && out.includes(escaped)) out = out.split(escaped).join('***REDACTED***')
  }
  return out
}

export function defaultKernelPythonExe(root: string): string {
  return resolveKernelPythonExe(root) ?? path.join(root, '.runtime', 'hermes-venv', 'Scripts', 'python.exe')
}

export class KernelBridgeClient {
  readonly root: string
  readonly vendorDir: string
  readonly hermesHome: string
  readonly presetDir: string
  readonly bridgeScript: string
  readonly pythonExe: string

  private child: ChildProcess | null = null
  private alive = false
  private seq = 0
  private pending = new Map<number, PendingRequest>()
  private startPromise: Promise<void> | null = null
  private helloDone = false
  private ready = false
  private stopping = false
  private readonly secrets = new Set<string>()
  private stderrTail: string[] = []
  private initializedKey = ''

  onEvent: (ev: Record<string, unknown>) => void
  onLog: (entry: KernelLogLine) => void
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void

  constructor(opts: KernelClientOptions) {
    this.root = path.resolve(opts.root)
    this.vendorDir = opts.vendorDir ?? path.join(this.root, 'vendor', 'hermes-agent')
    this.hermesHome = opts.hermesHome ?? path.join(this.root, 'userData', 'hermes-home')
    this.presetDir = opts.presetDir ?? path.join(this.root, 'hermes-preset', 'vt-calib')
    this.bridgeScript = opts.bridgeScript ?? path.join(this.root, 'bridge', 'kernel_host.py')
    this.pythonExe = opts.pythonExe ?? defaultKernelPythonExe(this.root)
    for (const s of opts.secrets ?? []) this.addSecret(s)
    this.onEvent = opts.onEvent ?? (() => undefined)
    this.onLog = opts.onLog ?? (() => undefined)
    this.onExit = opts.onExit
  }

  get isRunning(): boolean {
    return this.alive && this.helloDone && this.child !== null && this.child.exitCode === null
  }

  get isInitialized(): boolean {
    return this.isRunning && this.ready
  }

  get hermesHomeDir(): string {
    return this.hermesHome
  }

  addSecret(secret: string | undefined | null): void {
    if (secret && typeof secret === 'string') this.secrets.add(secret)
  }

  redact(text: string): string {
    return redactSecrets(text, this.secrets)
  }

  private log(tag: KernelLogLine['tag'], text: string): void {
    const clean = this.redact(text)
    if (tag === 'stderr') {
      for (const line of clean.split(/\r?\n/)) {
        if (!line.trim()) continue
        this.stderrTail.push(line)
        if (this.stderrTail.length > 60) this.stderrTail.shift()
      }
    }
    this.onLog({ tag, text: clean })
  }

  async start(): Promise<void> {
    if (this.isRunning) return
    if (this.startPromise) return this.startPromise
    this.stopping = false
    this.startPromise = this.doStart().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private doStart(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const args = [
        '-B',
        '-u',
        this.bridgeScript,
        '--vendor', this.vendorDir,
        '--hermes-home', this.hermesHome,
        '--preset-dir', this.presetDir,
        '--root', this.root
      ]
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        HERMES_HOME: this.hermesHome
      }
      delete env.OPENAI_API_KEY
      delete env.ANTHROPIC_API_KEY

      let child: ChildProcess
      try {
        child = spawn(this.pythonExe, args, {
          stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
          env,
          cwd: this.root,
          windowsHide: true
        })
      } catch (err) {
        reject(err as Error)
        return
      }
      this.child = child
      this.alive = true
      this.helloDone = false
      this.ready = false

      const decoder = new NdjsonLineDecoder()
      let settled = false
      const helloTimer = setTimeout(() => {
        if (settled) return
        settled = true
        const err = new Error('内置内核桥接握手超时（15s）')
        this.killTree()
        reject(err)
      }, 15000)

      const protoOut = child.stdio?.[4]
      if (!protoOut || typeof protoOut.on !== 'function') {
        clearTimeout(helloTimer)
        settled = true
        reject(new Error('内核子进程缺少协议回传管道 stdio[4]'))
        return
      }
      protoOut.on('data', (chunk: Buffer) => {
        for (const msg of decoder.push(chunk)) this.handleFrame(msg)
      })
      protoOut.on('end', () => {
        for (const msg of decoder.flush()) this.handleFrame(msg)
      })

      child.stdout?.on('data', (c: Buffer) => this.log('stdout', c.toString('utf8').trimEnd()))
      child.stderr?.on('data', (c: Buffer) => this.log('stderr', c.toString('utf8').trimEnd()))

      child.on('error', (err) => {
        this.alive = false
        this.ready = false
        const e = new Error(`内核进程启动失败：${this.redact(err.message)}`)
        this.rejectAll(e)
        if (!settled) {
          settled = true
          clearTimeout(helloTimer)
          reject(e)
        }
      })

      child.on('exit', (code, signal) => {
        const wasStopping = this.stopping
        this.alive = false
        this.ready = false
        this.initializedKey = ''
        this.child = null
        const tail = this.stderrTail.slice(-4).join(' | ')
        const exitErr = new Error(
          `内置内核进程退出（code=${code ?? signal ?? '?'}）${wasStopping ? '' : tail ? '：' + this.redact(tail.slice(-300)) : ''}`
        )
        this.rejectAll(exitErr)
        if (!settled) {
          settled = true
          clearTimeout(helloTimer)
          reject(exitErr)
        }
        this.onExit?.(code, signal)
      })

      this.helloHandler = () => {
        if (!settled) {
          settled = true
          this.helloDone = true
          clearTimeout(helloTimer)
          resolve()
        }
      }
    })
  }

  private helloHandler: (() => void) | null = null

  private handleFrame(msg: Record<string, unknown>): void {
    if (msg.type === 'hello') {
      this.onLog({ tag: 'bridge', text: `内核桥接已握手（pid=${String(msg.pid)}）` })
      this.helloHandler?.()
      return
    }
    if (msg.type === 'reply') {
      const p = this.pending.get(Number(msg.id))
      if (!p) return
      this.pending.delete(Number(msg.id))
      if (p.timer) clearTimeout(p.timer)
      if (msg.ok === false) {
        const tail = msg.tracebackTail ? '\n' + String(msg.tracebackTail).split('\n').slice(-6).join('\n') : ''
        const err = new Error(this.redact(String(msg.error || `内核命令 ${p.type} 失败`) + tail))
        p.reject(err)
      } else {
        p.resolve(msg)
      }
      return
    }
    if (msg.type === 'event') {
      this.onEvent(msg)
    }
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  private sendRaw(type: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const rawStream = this.child?.stdio?.[3]
    const protoIn = rawStream as Writable | undefined
    if (!protoIn || typeof protoIn.write !== 'function' || !this.alive) {
      return Promise.reject(new Error('内置内核进程未运行'))
    }
    const id = ++this.seq
    const frame = JSON.stringify({ id, type, params }) + '\n'
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      // timeoutMs <= 0：不设客户端超时，等待内核回复/取消/进程退出来收敛（run_job 长任务）。
      let timer: NodeJS.Timeout | null = null
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`内核请求 ${type} 超时（${Math.round(timeoutMs / 1000)}s）`))
        }, timeoutMs)
        timer.unref?.()
      }
      this.pending.set(id, { resolve, reject, timer, type })
      protoIn.write(frame, 'utf8', (err?: Error | null) => {
        if (err) {
          if (timer) clearTimeout(timer)
          this.pending.delete(id)
          reject(new Error(this.redact(err.message)))
        }
      })
    })
  }

  private async request(type: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    await this.start()
    return this.sendRaw(type, params, timeoutMs)
  }

  private configFingerprint(params: Record<string, unknown>): string {
    return configFingerprintOf(params)
  }

  async init(params: Record<string, unknown>, timeoutMs = 180000, force = false): Promise<Record<string, unknown>> {
    const ai = (params.ai ?? {}) as Record<string, unknown>
    if (ai.key) this.addSecret(String(ai.key))
    await this.start()
    const fp = this.configFingerprint(params)
    if (this.ready && this.initializedKey === fp && !force) return {}
    const r = await this.sendRaw('init', params, timeoutMs)
    this.ready = true
    this.initializedKey = fp
    return (r.result ?? {}) as Record<string, unknown>
  }

  async probe(timeoutMs = 20000): Promise<Record<string, unknown>> {
    await this.start()
    const r = await this.sendRaw('probe', {}, timeoutMs)
    return (r.result ?? {}) as Record<string, unknown>
  }

  async runJob(params: Record<string, unknown>, timeoutMs: number = RUN_JOB_TIMEOUT_MS): Promise<Record<string, unknown>> {
    await this.start()
    const r = await this.sendRaw('run_job', params, timeoutMs)
    return (r.result ?? {}) as Record<string, unknown>
  }

  async cancel(jobId: string): Promise<boolean> {
    try {
      if (!this.isRunning) return false
      const r = await this.sendRaw('cancel', { jobId }, 15000)
      const result = (r.result ?? {}) as Record<string, unknown>
      return Boolean(result.cancelled ?? result.hardInterruptSent ?? true)
    } catch {
      return false
    }
  }

  /** 优雅关闭；超时则强杀进程树，保证无孤儿 worker / MCP server */
  async shutdown(timeoutMs = 10000): Promise<void> {
    this.stopping = true
    if (!this.child) {
      this.ready = false
      return
    }
    const child = this.child
    try {
      if (this.alive) {
        let timer: NodeJS.Timeout | undefined
        try {
          await Promise.race([
            this.sendRaw('shutdown', {}, timeoutMs),
            new Promise((_, rej) => {
              timer = setTimeout(() => rej(new Error('shutdown timeout')), timeoutMs)
            })
          ])
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
    } catch {
      // 进入兜底强杀
    } finally {
      this.waitAndKill(child, 2500)
      this.alive = false
      this.ready = false
    }
  }

  private waitAndKill(child: ChildProcess, graceMs: number): void {
    if (child.exitCode !== null || child.signalCode !== null) return
    let done = false
    child.once('exit', () => {
      done = true
    })
    setTimeout(() => {
      if (!done && child.exitCode === null) this.killTree()
    }, graceMs).unref?.()
  }

  /** 同步强杀内核进程树（taskkill /T /F 级联清理 vt_calib MCP 子进程），用于取消看门狗与退出兜底 */
  killTree(): void {
    this.alive = false
    this.helloDone = false
    this.ready = false
    const pid = this.child?.pid
    if (pid && process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 8000 })
      } catch {
        try { this.child?.kill('SIGKILL') } catch { /* ignore */ }
      }
    } else if (this.child) {
      try { this.child.kill('SIGKILL') } catch { /* ignore */ }
    }
    this.rejectAll(new Error('内置内核进程已终止'))
  }
}
