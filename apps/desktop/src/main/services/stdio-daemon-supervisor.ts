
/**
 * 常驻 stdio daemon 监管基类（player / pipeline / live 共用）。
 *
 * 收敛三份 daemon 的公共生命周期：
 * - spawn → 行缓冲（1 MiB 尾部保护）→ ready 握手（超时/提前退出）；
 * - 请求/响应关联表（超时、管道写失败、进程关闭统一 reject）；
 * - 崩溃重启预算、restarting 状态流转、旧 transport 迟来事件隔离；
 * - terminate/dispose：quit 帧 → stdin EOF → 宽限等待 → kill → 兜底等待。
 *
 * 业务差异由 hooks 注入；`shouldRestart(exitCode, outcome)` 是显式策略钩子：
 * pipeline/live 用退出码 2/3/0 拒绝重启，player 默认始终允许重启。
 */

import { spawn, type ChildProcess } from 'node:child_process'

import { killProcessTree } from './python-cli'

/** daemon 确定性退出码（与 Python daemon EXIT_* 对齐）。 */
export const EXIT_CODES = Object.freeze({
  OK: 0,
  CRASH: 1,
  ALREADY_RUNNING: 2,
  REFUSE_PROD_STATE: 3
} as const)

export type DaemonExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES]

/** daemon 客户端显式错误的公共基类；子类沿用自身类名与错误码联合。 */
export class DaemonError<TCode extends string> extends Error {
  readonly code: TCode

  constructor(code: TCode, message: string) {
    super(message)
    this.code = code
    this.name = new.target.name
  }
}

export interface StdioDaemonTransport {
  readonly pid: number | undefined
  write(line: string): boolean
  end(): void
  kill(): void
  onData(cb: (chunk: string) => void): void
  onStderr(cb: (line: string) => void): void
  onClose(cb: (code: number | null) => void): void
  onError(cb: (error: Error) => void): void
}

/** 产品 spawn 参数白名单校验：精确匹配禁带旗标，由调用方构造本域错误。 */
export function assertNoForbiddenFlags(
  argv: readonly string[],
  forbiddenFlags: readonly string[],
  makeError: (message: string) => Error
): void {
  const forbidden = argv.filter((arg) => forbiddenFlags.includes(arg))
  if (forbidden.length === 0) return
  throw makeError(`产品 spawn 参数不得包含 ${forbidden.join(' / ')}（仅测试隔离 launch 可带）。`)
}

export interface NodeStdioTransportOptions {
  executable: string
  args: readonly string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  /** 把 spawn 同步失败映射为各 daemon 自己的错误类型与提示。 */
  onSpawnError: (executable: string, error: unknown) => Error
}

/** Node 子进程 → StdioDaemonTransport 的公共适配器（显式 UTF-8、行分帧、256 KiB stderr 尾保护）。 */
export function createNodeStdioTransport(options: NodeStdioTransportOptions): StdioDaemonTransport {
  let child: ChildProcess
  try {
    child = spawn(options.executable, options.args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...options.env,
        // 子进程 stdin/stdout 必须显式 UTF-8（-I 模式默认跟 locale，cp936 会炸中文路径）。
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1'
      }
    })
  } catch (error) {
    throw options.onSpawnError(options.executable, error)
  }

  let stderrBuf = ''
  return {
    pid: child.pid,
    write(line: string): boolean {
      if (!child.stdin || !child.stdin.writable) return false
      try {
        child.stdin.write(line + '\n', 'utf8')
        return true
      } catch {
        return false
      }
    },
    end(): void {
      try {
        child.stdin?.end()
      } catch {
        /* 进程已退出 */
      }
    },
    kill(): void {
      void killProcessTree(child).catch(() => {})
    },
    onData(cb): void {
      child.stdout?.on('data', (chunk: Buffer | string) => cb(chunk.toString('utf8')))
    },
    onStderr(cb): void {
      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderrBuf += chunk.toString('utf8')
        let idx = stderrBuf.indexOf('\n')
        while (idx >= 0) {
          const line = stderrBuf.slice(0, idx).replace(/\r$/, '')
          stderrBuf = stderrBuf.slice(idx + 1)
          if (line.trim()) cb(line)
          idx = stderrBuf.indexOf('\n')
        }
        if (stderrBuf.length > 256 * 1024) stderrBuf = stderrBuf.slice(-256 * 1024)
      })
    },
    onClose(cb): void {
      child.on('close', (code) => cb(code))
    },
    onError(cb): void {
      child.on('error', (error: Error) => cb(error))
    }
  }
}

export type DaemonReadyOutcome = 'ready' | 'closed' | 'timeout'
export type DaemonLifecycleState = 'idle' | 'starting' | 'ready' | 'restarting' | 'failed'

export interface SupervisorRestartInfo {
  exitCode: number | null
  outcome: DaemonReadyOutcome
  restarts: number
  limit: number
}

export interface StdioDaemonSupervisorHooks<
  TFrame,
  TTransport extends StdioDaemonTransport,
  TError extends Error
> {
  readyTimeoutMs: number
  restartLimit: number
  quitGraceMs: number
  postKillMs?: number
  sleep?: (ms: number) => Promise<void>
  createTransport: () => TTransport
  parseFrame: (line: string) => TFrame | null
  /** isResponse=true 时 requestId 为响应关联 id；null 表示缺 id 的响应帧。 */
  inspectFrame: (frame: TFrame) => { isResponse: boolean; requestId: string | null }
  onEventFrame: (frame: TFrame) => void
  /** 命中 waiter 的响应帧 resolve 前的钩子（live 用于把响应里的状态快照入库）。 */
  onResponseFrame?: (frame: TFrame) => void
  onNonFrameLine?: (text: string) => void
  onStderrLine?: (line: string) => void
  onProcessError?: (error: Error) => void
  onResponseMissingId?: () => void
  onTransportAttached?: () => void
  onCloseCode?: (code: number | null) => void

  /** 退出码 / 握手结果 → 是否允许自动重启。省略时始终允许（player 语义）。 */
  shouldRestart?: (exitCode: number | null, outcome: DaemonReadyOutcome) => boolean
  onReady?: () => void
  onStartRestart?: (info: SupervisorRestartInfo) => void
  /** 启动周期内命中 shouldRestart=false：构造错误并写子类 failure 字段。 */
  makeNonRestartError?: (exitCode: number | null, outcome: DaemonReadyOutcome) => TError
  /** 启动周期内达到重启上限：构造错误并写子类 failure 字段。 */
  makeExhaustedError?: (info: SupervisorRestartInfo) => TError
  onStartFailure?: (error: unknown) => void

  /** 运行期（ready 后）命中 shouldRestart=false：写子类失败字段并记日志。 */
  onRuntimeNonRestart?: (exitCode: number | null) => void
  onRuntimeExhausted?: (info: SupervisorRestartInfo) => void
  onRuntimeRestart?: (info: SupervisorRestartInfo) => void

  closedWaitersMessage?: (exitCode: number | null, willRestart: boolean) => string
  closingWaitersMessage: () => string
  notReadyMessage: () => string
  terminatingMessage: () => string
  failedMessage: () => string
  requestTimeoutMessage: (label: string, timeoutMs: number) => string
  writeFailedMessage: () => string
  makeError: (code: 'timeout' | 'daemon-down', message: string) => TError

  /** 退出时写给 daemon 的 quit 帧（返回空串表示不写帧）。 */
  quitFrame: () => string
  /** terminate 后是否把重启计数归零（player 保留计数，pipeline/live 清零）。 */
  resetRestartsOnTerminate?: boolean
  onDisposed?: (reason: string) => void
}

interface Waiter<TFrame, TError extends Error> {
  readonly resolve: (frame: TFrame) => void
  readonly reject: (error: TError) => void
  readonly timer: NodeJS.Timeout
}

const MAX_LINE_BUFFER_CHARS = 1024 * 1024

export class StdioDaemonSupervisor<
  TFrame,
  TTransport extends StdioDaemonTransport = StdioDaemonTransport,
  TError extends Error = Error
> {
  private readonly hooks: StdioDaemonSupervisorHooks<TFrame, TTransport, TError>
  private readonly sleep: (ms: number) => Promise<void>
  private transportRef: TTransport | null = null
  private currentState: DaemonLifecycleState = 'idle'
  private lineBuf = ''
  private readonly waiters = new Map<string, Waiter<TFrame, TError>>()
  private restarts = 0
  private terminating = false
  private terminatePromise: Promise<void> | null = null
  private closeNotice: ((code: number | null) => void) | null = null
  private activeReady: Promise<void> | null = null
  private readySettle: ((outcome: DaemonReadyOutcome) => void) | null = null
  private readyTimer: NodeJS.Timeout | null = null
  private lastCloseCode: number | null = null

  constructor(hooks: StdioDaemonSupervisorHooks<TFrame, TTransport, TError>) {
    this.hooks = hooks
    this.sleep = hooks.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  }

  get state(): DaemonLifecycleState {
    return this.currentState
  }

  get restartCount(): number {
    return this.restarts
  }

  get transport(): TTransport | null {
    return this.transportRef
  }

  get isTerminating(): boolean {
    return this.terminating
  }

  /** 当前 spawn→ready 周期（含崩溃重启链）；用于崩溃后把重启串行挂到已有周期上。 */
  private get activeReadyPromise(): Promise<void> | null {
    return this.activeReady
  }

  /** 就绪后返回 true；未就绪先走 spawn→ready 握手（单飞；含崩溃重启）。 */
  ensureStarted(): Promise<void> {
    if (this.currentState === 'ready') return Promise.resolve()
    if (this.terminating) {
      return Promise.reject(this.hooks.makeError('daemon-down', this.hooks.terminatingMessage()))
    }
    if (this.activeReady) return this.activeReady
    if (this.currentState === 'failed') {
      return Promise.reject(this.hooks.makeError('daemon-down', this.hooks.failedMessage()))
    }
    this.activeReady = this.startCycle()
    return this.activeReady
  }

  /** 懒启动（幂等）：失败降级不阻塞窗口，后续请求返回失败信封。 */
  start(): void {
    void this.ensureStarted().catch(() => {
      /* 终态 failed；诊断已落子类错误字段 / 主进程日志，不向上抛 */
    })
  }

  /** 由事件帧处理回调在收到 ready 帧时调用，放行握手等待者。 */
  completeReady(): void {
    const settle = this.readySettle
    if (!settle) return
    this.readySettle = null
    this.clearReadyTimer()
    settle('ready')
  }

  /** 直接向当前 transport 写一行（rect / quit 等 fire-and-forget 帧）。 */
  writeRaw(line: string): boolean {
    const transport = this.transportRef
    if (!transport) return false
    try {
      return transport.write(line)
    } catch {
      return false
    }
  }

  /** 带超时的请求/响应关联；调用方负责分配 requestId 与序列化帧。 */
  async request(
    label: string,
    requestId: string,
    buildLine: () => string,
    timeoutMs: number
  ): Promise<TFrame> {
    await this.ensureStarted()
    const transport = this.transportRef
    if (!transport || this.currentState !== 'ready') {
      throw this.hooks.makeError('daemon-down', this.hooks.notReadyMessage())
    }
    return new Promise<TFrame>((resolve, reject) => {
      // 保持 ref 句柄：响应到达 / 超时 / daemon-down 都会 clearTimeout；unref 会让
      // fake transport 单测环境下超时定时器不触发（事件循环提前排空）。
      const timer = setTimeout(() => {
        this.waiters.delete(requestId)
        reject(
          this.hooks.makeError(
            'timeout',
            this.hooks.requestTimeoutMessage(label, timeoutMs)
          )
        )
      }, timeoutMs)
      this.waiters.set(requestId, { resolve, reject, timer })
      let sent = false
      try {
        sent = transport.write(buildLine())
      } catch {
        sent = false
      }
      if (!sent) {
        this.waiters.delete(requestId)
        clearTimeout(timer)
        reject(this.hooks.makeError('daemon-down', this.hooks.writeFailedMessage()))
      }
    })
  }

  private shouldRestart(exitCode: number | null, outcome: DaemonReadyOutcome): boolean {
    return this.hooks.shouldRestart ? this.hooks.shouldRestart(exitCode, outcome) : true
  }

  private async startCycle(): Promise<void> {
    const limit = this.hooks.restartLimit
    try {
      for (;;) {
        const outcome = await this.spawnAndAwait()
        if (outcome === 'ready') {
          this.currentState = 'ready'
          this.hooks.onReady?.()
          return
        }
        if (this.terminating) return
        const exitCode = this.lastCloseCode
        if (!this.shouldRestart(exitCode, outcome)) {
          this.currentState = 'failed'
          throw this.hooks.makeNonRestartError
            ? this.hooks.makeNonRestartError(exitCode, outcome)
            : this.hooks.makeError('daemon-down', `进程退出（code=${exitCode ?? 'null'}），不自动重启。`)
        }
        if (this.restarts >= limit) {
          this.currentState = 'failed'
          const info: SupervisorRestartInfo = { exitCode, outcome, restarts: this.restarts, limit }
          throw this.hooks.makeExhaustedError
            ? this.hooks.makeExhaustedError(info)
            : this.hooks.makeError('daemon-down', `连续 ${this.restarts + 1} 次未就绪，已放弃自动重启。`)
        }
        this.restarts += 1
        this.hooks.onStartRestart?.({
          exitCode,
          outcome,
          restarts: this.restarts,
          limit
        })
        this.destroyTransport()
      }
    } catch (error) {
      this.currentState = 'failed'
      this.hooks.onStartFailure?.(error)
      throw error
    }
  }

  /** 单次 spawn + ready 握手；closed / timeout 返回给上层按重启处理。 */
  private spawnAndAwait(): Promise<DaemonReadyOutcome> {
    const transport = this.hooks.createTransport()
    this.lineBuf = ''
    this.lastCloseCode = null
    this.hooks.onTransportAttached?.()
    this.transportRef = transport
    this.currentState = 'starting'
    // 数据 / stderr 回调按 transport 身份过滤，避免旧进程的残留帧污染新周期。
    transport.onData((chunk) => {
      if (transport === this.transportRef) this.consumeStdout(chunk)
    })
    transport.onStderr((line) => {
      if (transport === this.transportRef) this.hooks.onStderrLine?.(line)
    })
    transport.onError((error) => {
      if (transport !== this.transportRef) return
      this.hooks.onProcessError?.(error)
      if (this.readySettle) {
        const settle = this.readySettle
        this.readySettle = null
        this.clearReadyTimer()
        settle('closed')
      }
    })
    transport.onClose((code) => this.handleClose(transport, code))
    return new Promise<DaemonReadyOutcome>((resolve) => {
      this.readySettle = resolve
      const timeout = this.hooks.readyTimeoutMs
      if (timeout > 0) {
        this.readyTimer = setTimeout(() => {
          this.readyTimer = null
          const settle = this.readySettle
          this.readySettle = null
          settle?.('timeout')
        }, timeout)
      }
    })
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
  }

  private destroyTransport(): void {
    const transport = this.transportRef
    this.transportRef = null
    if (!transport) return
    try {
      transport.end()
    } catch {
      /* 已退出 */
    }
    try {
      transport.kill()
    } catch {
      /* 已退出 */
    }
  }

  private consumeStdout(chunk: string): void {
    this.lineBuf += chunk
    // 游标扫描：多行单 chunk 只切片一次，避免逐行 slice 造成 O(n²) 拷贝。
    let start = 0
    try {
      let idx = this.lineBuf.indexOf('\n', start)
      while (idx >= 0) {
        const line = this.lineBuf.slice(start, idx).replace(/\r$/, '')
        start = idx + 1
        idx = this.lineBuf.indexOf('\n', start)
        this.handleLine(line)
      }
    } finally {
      if (start > 0) this.lineBuf = this.lineBuf.slice(start)
    }
    // 防御单帧无限增长（协议不该出现；只保留尾部 1 MiB）。
    if (this.lineBuf.length > MAX_LINE_BUFFER_CHARS) {
      this.lineBuf = this.lineBuf.slice(-MAX_LINE_BUFFER_CHARS)
    }
  }

  private handleLine(line: string): void {
    const frame = this.hooks.parseFrame(line)
    if (!frame) {
      const text = line.trim()
      if (text) this.hooks.onNonFrameLine?.(text)
      return
    }
    const info = this.hooks.inspectFrame(frame)
    if (info.isResponse) {
      if (info.requestId === null) {
        this.hooks.onResponseMissingId?.()
        return
      }
      const waiter = this.waiters.get(info.requestId)
      if (!waiter) return // fire-and-forget 响应：静默丢弃
      this.waiters.delete(info.requestId)
      clearTimeout(waiter.timer)
      this.hooks.onResponseFrame?.(frame)
      waiter.resolve(frame)
      return
    }
    this.hooks.onEventFrame(frame)
  }

  /** 就绪后崩溃 / 超宽限退出的统一入口（只处理当前 transport 的 close）。 */
  private handleClose(transport: TTransport, code: number | null): void {
    if (transport !== this.transportRef) return // 旧 transport 的迟来 close，忽略
    if (this.terminating) {
      // 退出流程先注册好的关闭通知：让 terminate 立即结束等待，不必等满宽限。
      const notify = this.closeNotice
      this.closeNotice = null
      notify?.(code)
      return
    }
    this.lastCloseCode = code
    this.hooks.onCloseCode?.(code)

    if (this.readySettle) {
      const settle = this.readySettle
      this.readySettle = null
      this.clearReadyTimer()
      settle('closed')
      return
    }
    if (this.currentState !== 'ready' && this.currentState !== 'restarting') return

    const willRestart = this.shouldRestart(code, 'closed')
    this.failWaiters(
      this.hooks.closedWaitersMessage
        ? this.hooks.closedWaitersMessage(code, willRestart)
        : `daemon 已退出（code=${code ?? 'null'}）。`
    )
    if (!willRestart) {
      this.currentState = 'failed'
      this.hooks.onRuntimeNonRestart?.(code)
      return
    }
    const limit = this.hooks.restartLimit
    const info: SupervisorRestartInfo = { exitCode: code, outcome: 'closed', restarts: this.restarts, limit }
    if (this.restarts >= limit) {
      this.currentState = 'failed'
      this.hooks.onRuntimeExhausted?.({ ...info, restarts: this.restarts })
      return
    }
    this.restarts += 1
    this.currentState = 'restarting'
    this.hooks.onRuntimeRestart?.({ exitCode: code, outcome: 'closed', restarts: this.restarts, limit })
    const previous = this.activeReadyPromise ?? Promise.resolve()
    this.activeReady = previous.then(
      () => this.startCycle(),
      () => this.startCycle()
    )
  }

  private failWaiters(message: string): void {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(this.hooks.makeError('daemon-down', message))
    }
    this.waiters.clear()
  }

  /**
   * 退出收口：quit 帧 → stdin EOF → 宽限等待 → kill → 兜底等待。
   * 幂等：无 transport 且 idle 时为空操作；failed 状态也会复位到 idle；
   * 并发调用共享同一个 Promise。
   */
  terminate(reason = '应用退出'): Promise<void> {
    if (this.terminatePromise) return this.terminatePromise
    const transport = this.transportRef
    if (!transport && this.currentState === 'idle') return Promise.resolve()
    const run = this.doTerminate(transport, reason).finally(() => {
      this.terminatePromise = null
    })
    this.terminatePromise = run
    return run
  }

  private async doTerminate(transport: TTransport | null, reason: string): Promise<void> {
    this.terminating = true
    if (this.readySettle) {
      const settle = this.readySettle
      this.readySettle = null
      this.clearReadyTimer()
      settle('closed')
    }
    this.failWaiters(this.hooks.closingWaitersMessage())
    this.activeReady = null
    // 先注册「进程关闭通知 vs 计时器」竞速，再发 quit 帧 / end / kill：
    // fake transport 或快退子进程在 end()/kill() 内同步触发 close 也能被接住。
    const waitClosed = (ms: number): Promise<boolean> => {
      let onClose: ((code: number | null) => void) | null = null
      const closed = new Promise<boolean>((resolve) => {
        onClose = () => {
          if (this.closeNotice === onClose) this.closeNotice = null
          resolve(true)
        }
        this.closeNotice = onClose
      })
      return Promise.race([
        closed,
        this.sleep(Math.max(0, ms)).then(() => {
          if (this.closeNotice === onClose) this.closeNotice = null
          return false
        })
      ])
    }
    try {
      if (transport) {
        const grace = waitClosed(this.hooks.quitGraceMs)
        const quit = this.hooks.quitFrame()
        if (quit) {
          try {
            transport.write(quit)
          } catch {
            /* 管道可能已断 */
          }
        }
        try {
          transport.end()
        } catch {
          /* stdin 可能已关 */
        }
        const closedInGrace = await grace
        if (!closedInGrace) {
          // 同样先注册关闭通知再 kill，避免同步 close 漏接。
          const killed = waitClosed(this.hooks.postKillMs ?? 300)
          try {
            transport.kill()
          } catch {
            /* 进程可能已退出 */
          }
          await killed
        }
      }
    } finally {
      this.closeNotice = null
      this.transportRef = null
      this.currentState = 'idle'
      if (this.hooks.resetRestartsOnTerminate) this.restarts = 0
      this.terminating = false
      this.hooks.onDisposed?.(reason)
    }
  }
}