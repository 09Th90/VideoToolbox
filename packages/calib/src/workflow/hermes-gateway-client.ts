/**
 * Hermes 网关客户端（常驻 Hermes 运行时，供 HermesProposer 使用）。
 *
 * 设计（2026-12-31 动态调整，替代计划里的 ACP stdio 首选）：
 * - Hermes 官方桌面端以常驻 `hermes gateway run` 为唯一聊天后端；`hermes acp` 只是连到网关的
 *   查看器（且运行环境未安装 acp 依赖），因此这里直接走网关 `/api/ws` JSON-RPC。
 * - 每次作业：复制预置包 → 临时 profile（HERMES_HOME）→ 渲染 config.yaml（不写明文密钥，
 *   密钥只经子进程环境变量 CUSTOM_API_KEY 传入）→ 启动网关 → attach 取 ticket → WS 连接。
 * - 会话：session.create → prompt.submit → 轮询 session.events.since / prompt.receipt →
 *   解析最终 JSON 文本与 usage；支持取消（session.interrupt）与回收（session.detach）。
 * - 所有 spawn 都是异步的；退出时 taskkill 进程树，清理临时 profile。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

export const HERMES_GATEWAY_WS_PROTOCOL = 'hermes-gateway-v1'

export interface HermesGatewayPython {
  exe: string
  argsPrefix?: string[]
  serverPath: string
  cwd?: string
  env?: Record<string, string>
}

export interface HermesGatewayModel {
  baseUrl: string
  model: string
  apiKey: string
  reasoningEffort?: string
}

export interface HermesGatewayOptions {
  /** hermes 可执行文件（venv Scripts/hermes.exe 或 PATH 中的 hermes）。 */
  hermesExe: string
  /** vt-calib 预置包目录（SOUL.md / skills / config.template.yaml）。 */
  presetDir: string
  /** 临时 profile 的父目录；缺省 os.tmpdir()/vt-calib-hermes。 */
  profileRoot?: string
  /** 会话默认 cwd（作业工作目录）。 */
  cwd: string
  python: HermesGatewayPython
  model: HermesGatewayModel
  /** 暴露给 Hermes 的 MCP 工具白名单（只读证据工具）。 */
  exposeTools: string[]
  /** 网关监听端口；缺省自动挑空闲端口。 */
  port?: number
  startupTimeoutMs?: number
  turnTimeoutMs?: number
  pollIntervalMs?: number
  /** 诊断日志（不写密钥）。 */
  log?: (line: string) => void
}

export interface HermesSessionHandle {
  sessionId: string
  subscriptionId: string
  replayEpoch: string
  chunkKey: string
}

export interface HermesTurnUsage {
  model?: string
  requests: number
  promptTokens: number
  completionTokens: number
  cachedTokens: number
}

export interface HermesTurnResult {
  text: string
  outcome: string
  usage: HermesTurnUsage
  toolCalls: number
  elapsedMs: number
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class HermesCancelledError extends Error {
  constructor(message = 'Hermes 请求已取消') {
    super(message)
    this.name = 'HermesCancelledError'
  }
}

export class HermesGatewayError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HermesGatewayError'
  }
}

function yamlString(value: string): string {
  return JSON.stringify(value)
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('无法分配空闲端口'))))
    })
  })
}

function runCapture(
  exe: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, cwd: path.dirname(exe), windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false
    const done = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      done(() => reject(new Error('已取消')))
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      done(() => reject(new Error(`${path.basename(exe)} ${args.join(' ')} 超时`)))
    }, timeoutMs)
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk) => (stdout += String(chunk)))
    child.stderr?.on('data', (chunk) => (stderr += String(chunk)))
    child.once('error', (error) => done(() => reject(error)))
    child.once('close', (code) => done(() => resolve({ code: code ?? -1, stdout, stderr })))
  })
}

function lastJsonLine(text: string): Record<string, unknown> | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line.startsWith('{')) continue
    try {
      return JSON.parse(line) as Record<string, unknown>
    } catch {
      /* 继续向上找 */
    }
  }
  return null
}

function normalizeUsage(
  payload: Record<string, unknown> | undefined,
  model: string | undefined
): HermesTurnUsage {
  const usage: HermesTurnUsage = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0 }
  if (model) usage.model = model
  if (!payload) return usage
  const source = (payload.usage && typeof payload.usage === 'object' ? payload.usage : payload) as Record<string, unknown>
  const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const prompt = num(payload.prompt_tokens ?? source.prompt ?? source.prompt_tokens ?? 0)
  const completion = num(payload.completion_tokens ?? source.completion ?? source.completion_tokens ?? 0)
  const cached = num(payload.cache_read_tokens ?? source.cache_read_tokens ?? 0)
  const calls = num(payload.api_calls ?? source.calls ?? 1)
  usage.promptTokens = Math.max(0, Math.round(prompt))
  usage.completionTokens = Math.max(0, Math.round(completion))
  usage.cachedTokens = Math.max(0, Math.round(cached))
  usage.requests = Math.max(1, Math.round(calls))
  const modelName = (payload.model ?? source.model) as string | undefined
  if (typeof modelName === 'string' && modelName.trim()) usage.model = modelName.trim()
  return usage
}

export class HermesGatewayClient {
  private readonly options: HermesGatewayOptions
  private readonly log: (line: string) => void
  private profileDir: string | null = null
  private gatewayProc: ChildProcess | null = null
  private gatewayPort = 0
  private ws: WebSocket | null = null
  private starting: Promise<void> | null = null
  private rpcSeq = 0
  private readonly pending = new Map<number, PendingRpc>()
  private closed = false
  private sessions = new Set<string>()
  private lockPath: string | null = null
  private lockRoot: string | null = null
  /** 同进程内的网关占用表（文件锁对同 pid 无法区分两个并发作业，这里补一道）。 */
  private static readonly activeRoots = new Set<string>()

  constructor(options: HermesGatewayOptions) {
    this.options = options
    const sink = options.log ?? (() => undefined)
    const secret = options.model.apiKey?.trim() ?? ''
    // 日志统一脱敏：任何一行都不允许带出模型密钥。
    this.log = (line: string) => sink(secret ? line.split(secret).join('***') : line)
  }

  /** 启动（或复用）常驻网关并建立 WS 连接；并发调用共享同一次启动。传入 signal 可在启动期间取消。 */
  async ensureStarted(signal?: AbortSignal): Promise<void> {
    if (this.closed) throw new HermesGatewayError('Hermes 网关客户端已关闭')
    if (signal?.aborted) throw new HermesCancelledError()
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return
    if (!this.starting) {
      this.starting = this.start(signal).finally(() => {
        this.starting = null
      })
    }
    await this.starting
  }

  private async start(signal?: AbortSignal): Promise<void> {
    const checkAbort = (): void => {
      if (signal?.aborted) throw new HermesCancelledError('Hermes 网关启动已取消')
    }
    checkAbort()
    this.validateOptions()
    let child: ChildProcess | null = null
    let stderrTail = ''
    const startupTimeout = this.options.startupTimeoutMs ?? 60000
    const startedAt = Date.now()
    const deadline = startedAt + startupTimeout
    try {
      this.acquireProfileLock()
      this.prepareProfile()
      this.gatewayPort = this.options.port ?? (await pickFreePort())
      checkAbort()
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HERMES_HOME: this.profileDir ?? undefined,
        CUSTOM_API_KEY: this.options.model.apiKey,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8'
      }
      // 避免父进程里残留的 Hermes 环境变量干扰本 profile 的模型路由。
      for (const key of ['HERMES_MODEL', 'HERMES_INFERENCE_PROVIDER', 'HERMES_BASE_URL', 'HERMES_API_KEY', 'HERMES_YOLO_MODE']) {
        delete env[key]
      }
      const args = ['gateway', 'run', '--listen', `127.0.0.1:${this.gatewayPort}`, '--quiet']
      this.log(`[hermes] 启动网关 127.0.0.1:${this.gatewayPort}（HERMES_HOME=${this.profileDir}）`)
      child = spawn(this.options.hermesExe, args, {
        env,
        cwd: this.options.cwd,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe']
      })
      this.gatewayProc = child
      child.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-2000)
      })
      child.once('error', (error) => {
        this.failAllPending(new HermesGatewayError(`Hermes 网关启动失败：${error.message}`))
      })
      await new Promise<void>((resolve, reject) => {
        const onSpawn = (): void => {
          child?.removeListener('error', onError)
          resolve()
        }
        const onError = (error: Error): void => {
          child?.removeListener('spawn', onSpawn)
          reject(new HermesGatewayError(`Hermes 可执行文件无法启动：${error.message}（${this.options.hermesExe}）`))
        }
        child?.once('spawn', onSpawn)
        child?.once('error', onError)
      })
      child.once('exit', (code) => {
        if (this.gatewayProc === child) {
          this.gatewayProc = null
          this.log(`[hermes] 网关进程退出 code=${code}`)
          this.failAllPending(new HermesGatewayError(`Hermes 网关进程已退出（code=${code}）`))
        }
      })

      // 先等端口就绪（每 250ms 探测一次，不重复拉起 Python 进程），再调用一次 attach 取 ticket。
      await this.waitForPort(this.gatewayPort, deadline, child, signal)
      checkAbort()
      const portReadyMs = Date.now() - startedAt
      let attach: Record<string, unknown> | null = null
      let lastError = ''
      let attempts = 0
      while (Date.now() < deadline) {
        checkAbort()
        if (child.exitCode !== null) {
          throw new HermesGatewayError(`Hermes 网关进程提前退出（code=${child.exitCode}）：${stderrTail.trim().slice(-400)}`)
        }
        attempts += 1
        // attach --json 用同一 HERMES_HOME 发现本 profile 的网关。
        const result = await runCapture(
          this.options.hermesExe,
          ['gateway', 'attach', '--json'],
          { ...env, HERMES_HOME: this.profileDir ?? undefined },
          15000,
          signal
        ).catch((error: unknown) => ({ code: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }))
        checkAbort()
        if (result.code === 0) {
          const payload = lastJsonLine(result.stdout)
          if (payload && typeof payload.url === 'string' && typeof payload.ticket === 'string') {
            attach = payload
            break
          }
        } else {
          lastError = (result.stderr || result.stdout).trim().slice(-300)
        }
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      if (!attach) {
        throw new HermesGatewayError(`Hermes 网关在 ${startupTimeout}ms 内未就绪${lastError ? `：${lastError}` : ''}`)
      }
      const attachMs = Date.now() - startedAt
      const url = String(attach.url).replace(/^http/i, 'ws')
      const wsUrl = url.endsWith('/api/ws') ? url : `${url.replace(/\/+$/, '')}/api/ws`
      const protocol = typeof attach.protocol === 'string' ? attach.protocol : HERMES_GATEWAY_WS_PROTOCOL
      const serverProtocols = Array.isArray(attach.protocols) ? attach.protocols.map(String) : []
      const ticketProtocol = serverProtocols.find((item) => item.startsWith('hermes-gateway-ticket.')) ?? `hermes-gateway-ticket.${String(attach.ticket)}`
      const subprotocols = [protocol, ticketProtocol]
      await this.connectWebSocket(wsUrl, subprotocols, signal)
      checkAbort()
      this.log(
        `[hermes] 网关已就绪并连接 /api/ws（端口就绪 ${portReadyMs}ms，attach×${attempts} 完成于 ${attachMs}ms，WS 完成于 ${Date.now() - startedAt}ms）`
      )
    } catch (error) {
      await this.stopGateway().catch(() => undefined)
      this.releaseProfileLock()
      await this.cleanupProfile()
      if (error instanceof HermesCancelledError || signal?.aborted) throw new HermesCancelledError()
      throw error
    }
  }

  /** 等待网关端口可连接（连接成功即断开）；支持 abort。 */
  private waitForPort(port: number, deadline: number, child: ChildProcess, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null
      const onAbort = (): void => {
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(new HermesCancelledError('Hermes 网关启动已取消'))
      }
      if (signal?.aborted) {
        reject(new HermesCancelledError('Hermes 网关启动已取消'))
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const finish = (error?: Error): void => {
        signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve()
      }
      const attempt = (): void => {
        if (signal?.aborted) return
        if (child.exitCode !== null) {
          finish(new HermesGatewayError(`Hermes 网关进程提前退出（code=${child.exitCode}）`))
          return
        }
        if (Date.now() >= deadline) {
          finish(new HermesGatewayError('Hermes 网关端口尚未就绪（启动超时）'))
          return
        }
        const socket = net.connect({ port, host: '127.0.0.1' })
        let settled = false
        const retry = (): void => {
          if (settled) return
          settled = true
          socket.destroy()
          timer = setTimeout(attempt, 250)
        }
        socket.setTimeout(1000, retry)
        socket.once('connect', () => {
          if (settled) return
          settled = true
          socket.destroy()
          finish()
        })
        socket.once('error', retry)
      }
      attempt()
    })
  }

  private validateOptions(): void {
    const { model, python } = this.options
    const missing: string[] = []
    if (!model.baseUrl.trim()) missing.push('baseUrl')
    if (!model.model.trim()) missing.push('model')
    if (!model.apiKey.trim()) missing.push('apiKey（密钥）')
    if (!python.exe.trim()) missing.push('Python 可执行文件')
    if (!python.serverPath.trim()) missing.push('MCP 服务器路径')
    if (missing.length) {
      throw new HermesGatewayError(`Hermes 运行参数不完整：缺少 ${missing.join('、')}`)
    }
    if (!fs.existsSync(this.options.presetDir)) {
      throw new HermesGatewayError(`Hermes 预置包不存在：${this.options.presetDir}`)
    }
    if (!fs.existsSync(python.serverPath)) {
      throw new HermesGatewayError(`校准 MCP 服务器不存在：${python.serverPath}`)
    }
    const hermesExe = this.options.hermesExe.trim()
    if (/[\\/]/.test(hermesExe) && !fs.existsSync(hermesExe)) {
      throw new HermesGatewayError(`Hermes 可执行文件不存在：${hermesExe}（请检查 VT_CALIB_HERMES_EXE 或安装 Hermes-Agent）`)
    }
    if (!fs.existsSync(this.options.cwd)) {
      throw new HermesGatewayError(`作业工作目录不存在：${this.options.cwd}`)
    }
  }

  /** 复制预置包到临时 profile，并写入渲染后的 config.yaml（不含密钥明文）。 */
  private prepareProfile(): void {
    if (this.profileDir) return
    const root = this.options.profileRoot ?? path.join(os.tmpdir(), 'vt-calib-hermes')
    HermesGatewayClient.sweepStaleProfiles(root)
    const dir = path.join(root, `${Date.now()}-${randomBytes(3).toString('hex')}`)
    fs.mkdirSync(dir, { recursive: true })
    const preset = this.options.presetDir
    for (const name of ['SOUL.md']) {
      const src = path.join(preset, name)
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, name))
    }
    const skillsSrc = path.join(preset, 'skills')
    if (fs.existsSync(skillsSrc)) {
      copyDirRecursive(skillsSrc, path.join(dir, 'skills'))
    }
    const config = this.renderConfigYaml()
    fs.writeFileSync(path.join(dir, 'config.yaml'), config, 'utf8')
    this.profileDir = dir
  }

  private renderConfigYaml(): string {
    const { model, python, exposeTools } = this.options
    const lines: string[] = []
    lines.push('# 由 HermesGatewayClient 运行期渲染（不含明文密钥）')
    lines.push('model:')
    lines.push(`  default: ${yamlString(model.model)}`)
    lines.push('  provider: "custom"')
    lines.push(`  base_url: ${yamlString(model.baseUrl.replace(/\/+$/, ''))}`)
    lines.push('  key_env: "CUSTOM_API_KEY"')
    lines.push('agent:')
    lines.push(`  reasoning_effort: ${yamlString(model.reasoningEffort ?? 'medium')}`)
    lines.push('mcp_servers:')
    lines.push('  vt_calib:')
    lines.push(`    command: ${yamlString(python.exe)}`)
    if (python.argsPrefix?.length) {
      lines.push('    args:')
      for (const arg of [...python.argsPrefix, python.serverPath]) lines.push(`      - ${yamlString(arg)}`)
    } else {
      lines.push('    args:')
      lines.push(`      - ${yamlString(python.serverPath)}`)
    }
    const env: Record<string, string> = {
      ...(python.env ?? {}),
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    }
    lines.push('    env:')
    for (const [key, value] of Object.entries(env)) {
      lines.push(`      ${key}: ${yamlString(String(value))}`)
    }
    if (python.cwd) lines.push(`    cwd: ${yamlString(python.cwd)}`)
    lines.push('    enabled: true')
    lines.push('    timeout: 300')
    lines.push('    connect_timeout: 60')
    lines.push('    tools:')
    lines.push('      resources: false')
    lines.push('      prompts: false')
    const tools = [...new Set(exposeTools.filter(Boolean))]
    if (tools.length) {
      lines.push('      include:')
      for (const tool of tools) lines.push(`        - ${yamlString(tool)}`)
    }
    return `${lines.join('\n')}\n`
  }

  /** 防止同一台机器上双击/并发拉起多个 Hermes 网关实例（profileRoot/gateway.lock）。 */
  private acquireProfileLock(): void {
    const root = this.options.profileRoot ?? path.join(os.tmpdir(), 'vt-calib-hermes')
    if (HermesGatewayClient.activeRoots.has(root)) {
      throw new HermesGatewayError('已有 Hermes 校准作业在使用网关（双击保护），请等待其结束或先取消当前作业')
    }
    fs.mkdirSync(root, { recursive: true })
    const lockPath = path.join(root, 'gateway.lock')
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }), { encoding: 'utf8', flag: 'wx' })
        this.lockPath = lockPath
        this.lockRoot = root
        HermesGatewayClient.activeRoots.add(root)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST') throw new HermesGatewayError(`无法创建 Hermes 网关锁：${(error as Error).message}`)
        let holder = 0
        try {
          holder = Number((JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: number }).pid) || 0
        } catch {
          holder = 0
        }
        if (holder && holder !== process.pid && this.pidAlive(holder)) {
          throw new HermesGatewayError(`已有 Hermes 校准作业在使用网关（pid=${holder}），请等待其结束或先取消`)
        }
        // 持锁进程已退出（或同进程上一次失败遗留）：清掉陈旧锁后重试。
        try {
          fs.rmSync(lockPath, { force: true })
        } catch {
          /* ignore */
        }
      }
    }
    throw new HermesGatewayError('无法获取 Hermes 网关锁（可能被其他作业占用）')
  }

  private pidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
  }

  private releaseProfileLock(): void {
    if (this.lockRoot) {
      HermesGatewayClient.activeRoots.delete(this.lockRoot)
      this.lockRoot = null
    }
    if (!this.lockPath) return
    try {
      fs.rmSync(this.lockPath, { force: true })
    } catch {
      /* ignore */
    }
    this.lockPath = null
  }

  /** 递归复制目录的调用点（保持注释可读）。 */
  private async connectWebSocket(url: string, subprotocols: string[], signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new HermesCancelledError())
        return
      }
      const ws = new WebSocket(url, subprotocols)
      let settled = false
      const onAbort = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try {
          ws.close()
        } catch {
          /* ignore */
        }
        reject(new HermesCancelledError())
      }
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        try {
          ws.close()
        } catch {
          /* ignore */
        }
        reject(new HermesGatewayError('连接 Hermes 网关 /api/ws 超时'))
      }, 15000)
      signal?.addEventListener('abort', onAbort, { once: true })
      ws.addEventListener('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.ws = ws
        resolve()
      })
      ws.addEventListener('error', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(new HermesGatewayError('Hermes 网关 /api/ws 连接失败（ticket 可能已过期）'))
      })
      ws.addEventListener('message', (event) => this.onFrame(String(event.data)))
      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null
          this.failAllPending(new HermesGatewayError('Hermes 网关连接已断开'))
        }
      })
    })
  }

  private onFrame(raw: string): void {
    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    if (typeof frame.id === 'number' && this.pending.has(frame.id)) {
      const pending = this.pending.get(frame.id) as PendingRpc
      this.pending.delete(frame.id)
      clearTimeout(pending.timer)
      if (frame.error) {
        const err = frame.error as { message?: string; code?: number }
        pending.reject(new HermesGatewayError(err.message ?? `Hermes RPC 失败（${err.code ?? 'unknown'}）`))
      } else {
        pending.resolve(frame.result ?? {})
      }
    }
  }

  private failAllPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(error)
    }
  }

  private rpc<T = Record<string, unknown>>(method: string, params: Record<string, unknown>, timeoutMs = 30000): Promise<T> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new HermesGatewayError('Hermes 网关连接未就绪'))
    }
    return new Promise<T>((resolve, reject) => {
      const id = ++this.rpcSeq
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new HermesGatewayError(`Hermes RPC 超时：${method}`))
        }
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer
      })
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  /** 新建一个 Hermes 会话（每个 CalibProposer 实例独占一个）；signal 可在启动网关期间取消。 */
  async createSession(chunkKey: string, signal?: AbortSignal): Promise<HermesSessionHandle> {
    await this.ensureStarted(signal)
    if (signal?.aborted) throw new HermesCancelledError()
    const result = await this.rpc<Record<string, unknown>>(
      'session.create',
      {
        request_id: `vt-calib-${randomUUID()}`,
        source: 'cli',
        cwd: this.options.cwd,
        toolsets: ['mcp-vt_calib'],
        skills: ['calib-subtitle'],
        yolo: true
      },
      60000
    )
    const sessionId = String(result.session_id ?? '')
    if (!sessionId) throw new HermesGatewayError('Hermes session.create 未返回 session_id')
    const handle: HermesSessionHandle = {
      sessionId,
      subscriptionId: String(result.subscription_id ?? ''),
      replayEpoch: String(result.replay_epoch ?? ''),
      chunkKey
    }
    this.sessions.add(sessionId)
    return handle
  }

  /** 结束并释放会话（尽力而为，不抛错）。 */
  async detachSession(handle: HermesSessionHandle): Promise<void> {
    this.sessions.delete(handle.sessionId)
    try {
      await this.rpc(
        'session.detach',
        {
          session_id: handle.sessionId,
          subscription_id: handle.subscriptionId,
          end_reason: 'new_session'
        },
        10000
      )
    } catch {
      try {
        await this.rpc('session.interrupt', { session_id: handle.sessionId }, 5000)
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 在指定会话里跑一轮：prompt.submit → 轮询事件与回执 → 取最终文本与 usage。
   */
  async runTurn(
    handle: HermesSessionHandle,
    text: string,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<HermesTurnResult> {
    await this.ensureStarted()
    if (options.signal?.aborted) throw new HermesCancelledError()
    const startedAt = Date.now()
    const timeoutMs = options.timeoutMs ?? this.options.turnTimeoutMs ?? 240000
    const inputId = `vt-calib-${randomUUID()}`
    const submitted = await this.rpc<Record<string, unknown>>(
      'prompt.submit',
      { session_id: handle.sessionId, input_id: inputId, text },
      60000
    )
    const admissionId = String(submitted.admission_id ?? '')
    if (!admissionId) throw new HermesGatewayError('Hermes prompt.submit 未返回 admission_id')

    const events: Array<Record<string, unknown>> = []
    let lastSequence = 0
    let receipt: Record<string, unknown> | null = null
    let terminal = false

    const pollEvents = async (): Promise<void> => {
      const replay = await this.rpc<{ events?: Array<Record<string, unknown>> }>(
        'session.events.since',
        { session_id: handle.sessionId, replay_epoch: handle.replayEpoch, last_sequence: lastSequence },
        20000
      )
      for (const event of replay.events ?? []) {
        events.push(event)
        const seq = typeof event.seq === 'number' ? event.seq : 0
        if (seq > lastSequence) lastSequence = seq
      }
    }

    while (!terminal) {
      if (options.signal?.aborted) {
        await this.interrupt(handle.sessionId)
        throw new HermesCancelledError()
      }
      if (Date.now() - startedAt > timeoutMs) {
        await this.interrupt(handle.sessionId)
        throw new HermesGatewayError(`Hermes 单轮响应超时（${Math.round(timeoutMs / 1000)}s）`)
      }
      await pollEvents()
      receipt = await this.rpc<Record<string, unknown>>(
        'prompt.receipt',
        { session_id: handle.sessionId, admission_id: admissionId },
        20000
      )
      terminal = receipt.status === 'terminal' || receipt.status === 'complete' || receipt.status === 'completed'
      if (!terminal) {
        await new Promise((resolve) => setTimeout(resolve, this.options.pollIntervalMs ?? 200))
      }
    }
    // 收尾再拉一次事件，确保最后的 message.complete / session.usage 都已入账。
    await pollEvents().catch(() => undefined)

    const outcome = String(receipt?.outcome ?? receipt?.status ?? 'completed')
    if (outcome === 'interrupted' || outcome === 'cancelled') {
      throw new HermesCancelledError('Hermes 回合被中断')
    }
    if (outcome !== 'completed' && outcome !== 'terminal' && outcome !== 'complete') {
      const detail =
        (typeof receipt?.error === 'string' && receipt.error) ||
        (typeof receipt?.detail === 'string' && receipt.detail) ||
        JSON.stringify(receipt ?? {}).slice(0, 300)
      throw new HermesGatewayError(`Hermes 回合失败（${outcome}）：${detail}`)
    }

    // 最终文本：取属于本次 admission 的最后一条 message.complete（跳过纯工具调用消息）。
    let finalText = ''
    let usagePayload: Record<string, unknown> | undefined
    let toolCalls = 0
    for (const event of events) {
      const admission = String(event.admission_id ?? '')
      if (admission && admission !== admissionId) continue
      const type = String(event.type ?? '')
      const payload = (event.payload && typeof event.payload === 'object' ? event.payload : {}) as Record<string, unknown>
      if (type === 'tool.started') toolCalls += 1
      if (type === 'session.usage') usagePayload = payload
      if (type === 'message.complete') {
        const candidate =
          (typeof payload.text === 'string' && payload.text) ||
          (typeof payload.content === 'string' && payload.content) ||
          ''
        if (candidate.trim()) finalText = candidate
        if (!usagePayload && payload.usage) usagePayload = payload
      }
    }
    if (!finalText) {
      const completeEvents = events.filter(
        (event) => String(event.type) === 'message.complete' && String(event.admission_id ?? admissionId) === admissionId
      )
      const last = completeEvents[completeEvents.length - 1]
      const payload = (last?.payload ?? {}) as Record<string, unknown>
      finalText = String(payload.text ?? payload.content ?? '').trim()
    }
    const usage = normalizeUsage(usagePayload, this.options.model.model)
    if (!finalText) {
      throw new HermesGatewayError(`Hermes 回合已完成但未返回文本内容（events=${events.length}）`)
    }
    return {
      text: finalText,
      outcome,
      usage,
      toolCalls,
      elapsedMs: Date.now() - startedAt
    }
  }

  private async interrupt(sessionId: string): Promise<void> {
    await this.rpc('session.interrupt', { session_id: sessionId }, 8000).catch(() => undefined)
  }

  /** 关闭客户端：断开 WS、回收网关进程树、清理临时 profile。 */
  async shutdown(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const handles = [...this.sessions]
    this.sessions.clear()
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      for (const sessionId of handles) {
        await this.rpc('session.interrupt', { session_id: sessionId }, 2000).catch(() => undefined)
      }
    }
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
    this.failAllPending(new HermesGatewayError('Hermes 网关客户端已关闭'))
    await this.stopGateway()
    this.releaseProfileLock()
    await this.cleanupProfile()
  }

  /** 清理本次运行的临时 profile 目录（Windows 上进程刚退出时文件可能短暂占用，重试几次；失败不抛）。 */
  private async cleanupProfile(): Promise<void> {
    if (!this.profileDir) return
    const target = this.profileDir
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.rmSync(target, { recursive: true, force: true })
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    this.profileDir = null
  }

  /** 清掉一天前遗留的临时 profile（上次异常退出留下的）。 */
  private static sweepStaleProfiles(root: string): void {
    try {
      if (!fs.existsSync(root)) return
      const cutoff = Date.now() - 24 * 60 * 60 * 1000
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const full = path.join(root, entry.name)
        try {
          if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  private async stopGateway(): Promise<void> {
    const child = this.gatewayProc
    this.gatewayProc = null
    if (!child || child.exitCode !== null) return
    const pid = child.pid
    if (!pid) return
    if (process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        const timer = setTimeout(() => {
          killer.kill()
          resolve()
        }, 10000)
        killer.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        killer.once('error', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    } else {
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
    }
  }
}

/** 递归复制目录（逐文件读写；绕开本机 Node 22 Windows 上 fs.cpSync 递归导致的进程崩溃）。 */
function copyDirRecursive(source: string, target: string): void {
  fs.mkdirSync(target, { recursive: true })
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name)
    const to = path.join(target, entry.name)
    if (entry.isDirectory()) copyDirRecursive(from, to)
    else if (entry.isFile()) fs.copyFileSync(from, to)
  }
}
