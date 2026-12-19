// @version 4.24.0

/**
 * Python CLI 调用器（设置 / 状态 / 字幕服务的统一外部依赖）。
 *
 * 设计约束（对应验收项）：
 * 1. Python 根目录只来自环境变量或显式配置，**绝不写死本机路径**；
 * 2. 子命令参数只放非敏感内容；补丁 / 密钥一律经 stdin，禁止进 argv；
 * 3. 异常文本在拼装前先过 `redact`，stdin 内容不会出现在异常里；
 * 4. runner 可注入：单元测试用假 runner，不启动真实 AI / ASR 请求；
 * 5. stdout 缓冲上限可按请求覆盖（字幕服务 32 MiB，其它服务保持 128 KiB），
 *    超限时只标记 `stdoutLimitHit`，绝不把截断文本交给 JSON 解析；
 * 6. stderr 支持按行流式回调（字幕服务用来解析 NDJSON 日志）；
 * 7. 硬超时与 idle 超时（默认关闭）都会终止整个进程树：Windows 走数值 PID 的
 *    `taskkill /T /F`，非 Windows 走进程组 signal；禁止 shell 命令拼接。
 *
 * 环境变量（按优先级从高到低：显式 configure > 环境变量 > 约定默认）：
 * - `VT_PYTHON_ROOT`    Python 工程根目录（必填，除非显式配置）
 * - `VT_PYTHON_EXE`     Python 解释器（默认 <root>/tools/python/python.exe，缺失则用 PATH 里的 python）
 * - `VT_PYTHON_ENTRY`   CLI 入口（默认 <root>/src/agent_cli.py）
 * - `VT_PYTHON_TIMEOUT_MS` 单次调用超时（默认 15000 ms）
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

import { programRoot } from './portable-paths'

export const PYTHON_ROOT_ENV = 'VT_PYTHON_ROOT'
export const PYTHON_EXE_ENV = 'VT_PYTHON_EXE'
export const PYTHON_ENTRY_ENV = 'VT_PYTHON_ENTRY'
export const PYTHON_TIMEOUT_ENV = 'VT_PYTHON_TIMEOUT_MS'

/** 默认单次调用超时：读设置 15s；连通测试由调用方单独放宽。 */
export const DEFAULT_PYTHON_TIMEOUT_MS = 15000

/** 旧服务默认 stdout 上限（按 UTF-8 字节计）。 */
export const DEFAULT_MAX_STDOUT_BYTES = 128 * 1024

/** 终止进程树后等待 close 事件的最长时间。 */
const TERMINATION_GRACE_MS = 5000

export type PythonCliErrorKind =
  | 'not-configured'
  | 'missing-root'
  | 'missing-entry'
  | 'spawn-failed'
  | 'timeout'
  | 'non-zero-exit'
  | 'invalid-json'

/** Python 调用失败的显式错误：kind 供上层映射为可读错误码，detail 已脱敏。 */
export class PythonCliError extends Error {
  readonly kind: PythonCliErrorKind
  readonly exitCode: number | null
  readonly detail: string

  constructor(
    kind: PythonCliErrorKind,
    message: string,
    options: { exitCode?: number | null; detail?: string } = {}
  ) {
    super(message)
    this.name = 'PythonCliError'
    this.kind = kind
    this.exitCode = options.exitCode ?? null
    this.detail = options.detail ?? ''
  }
}

/** 解析后的 Python CLI 定位信息。 */
export interface PythonCliConfig {
  /** Python 工程根目录（spawn 的 cwd）。 */
  root: string
  /** Python 解释器绝对路径或 PATH 中的命令名。 */
  executable: string
  /** agent_cli.py / 服务入口的绝对路径。 */
  entry: string
  /** 单次调用超时（毫秒）；0 表示不设硬超时（由 request.timeoutMs 决定实际行为）。 */
  timeoutMs: number
  /** 追加给子进程的环境变量（不会读取/保存任何密钥）。 */
  env?: NodeJS.ProcessEnv
}

/** 一次 CLI 调用：args 只允许子命令与旗标，敏感内容必须放 stdin。 */
export interface PythonCliRequest {
  readonly args: readonly string[]
  /** 补丁 / 测试草稿的 JSON 文本；只经 stdin 传给 Python。 */
  readonly stdin?: string
  /** 覆盖默认超时；0 表示不设硬超时。 */
  readonly timeoutMs?: number
  /** 连续无 stdout / stderr 输出的 idle 上限；0 / 未给表示关闭。 */
  readonly idleTimeoutMs?: number
  /** stdout 缓冲上限（UTF-8 字节）；默认 128 KiB。 */
  readonly maxStdoutBytes?: number
  /** 异常文本脱敏（上层用补丁里的密钥值构造），在错误拼装前调用。 */
  readonly redact?: (text: string) => string
  /** stdout 流式回调：仅旁路观察，不改变缓冲结果。 */
  readonly onStdout?: (chunk: string) => void
  /** stderr 按行回调：完整行（不含换行符），缓冲不截断该回调。 */
  readonly onStderrLine?: (line: string) => void
  /** 可选取消信号：触发后终止整个进程树，outcome.canceled=true。 */
  readonly signal?: AbortSignal
}

/** 一次 CLI 调用的原始结果：不包含 stdin，调用方据此判定成功/失败。 */
export interface PythonCliOutcome {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  durationMs: number
  /** stdout 超过 maxStdoutBytes；调用方不得解析被截断的文本。 */
  stdoutLimitHit?: boolean
  /** 超时类别：hard=硬截止；idle=连续无输出。 */
  timeoutKind?: 'hard' | 'idle'
  /** 调用方取消（AbortSignal）。 */
  canceled?: boolean
}

/** 可注入的执行器：生产环境走子进程，测试传假实现。 */
export type PythonCliRunner = (request: PythonCliRequest) => Promise<PythonCliOutcome>

let explicitConfig: Partial<PythonCliConfig> = {}

/** 显式配置（应用启动时可调用；与自身多次调用合并）。 */
export function configurePythonCli(overrides: Partial<PythonCliConfig>): void {
  explicitConfig = { ...explicitConfig, ...overrides }
}

/** 清除显式配置（测试与重载用）。 */
export function resetPythonCliConfig(): void {
  explicitConfig = {}
}

/** 只读显式配置：字幕服务等专用入口复用同一 root / executable，但换 entry。 */
export function getPythonCliOverrides(): Readonly<Partial<PythonCliConfig>> {
  return { ...explicitConfig }
}

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = (value || '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

/** 默认解释器：优先 Python 工程自带运行时，其次 PATH 里的 python。 */
export function defaultPythonExecutable(root: string): string {
  const bundled = path.join(
    root,
    'tools',
    'python',
    process.platform === 'win32' ? 'python.exe' : 'python3'
  )
  if (fs.existsSync(bundled)) return bundled
  return process.platform === 'win32' ? 'python' : 'python3'
}

function parseTimeout(value: string | undefined, fallback: number): number {
  const parsed = Number((value || '').trim())
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

/**
 * 解析 Python CLI 定位信息。
 * 未配置根目录时抛 `not-configured`，调用方据此返回可读错误而不是临时猜路径。
 */
export function resolvePythonCliConfig(env: NodeJS.ProcessEnv = process.env): PythonCliConfig {
  const rawRoot = firstNonEmpty([explicitConfig.root, env[PYTHON_ROOT_ENV]])
  if (!rawRoot) {
    throw new PythonCliError(
      'not-configured',
      `未配置 Python 根目录：请设置环境变量 ${PYTHON_ROOT_ENV}，或在启动时调用 configurePythonCli({ root })。`
    )
  }

  const root = path.resolve(rawRoot)
  if (!fs.existsSync(root)) {
    throw new PythonCliError(
      'missing-root',
      `Python 根目录不存在：${root}（来自 ${PYTHON_ROOT_ENV} / 显式配置）。`
    )
  }

  const executable = firstNonEmpty([
    explicitConfig.executable,
    env[PYTHON_EXE_ENV],
    defaultPythonExecutable(root)
  ])
  const entry = firstNonEmpty([
    explicitConfig.entry,
    env[PYTHON_ENTRY_ENV],
    path.join(root, 'src', 'agent_cli.py')
  ])
  if (!fs.existsSync(entry)) {
    throw new PythonCliError(
      'missing-entry',
      `Python CLI 入口不存在：${entry}（请检查 ${PYTHON_ROOT_ENV} 或 ${PYTHON_ENTRY_ENV}）。`
    )
  }

  const timeoutMs =
    explicitConfig.timeoutMs && explicitConfig.timeoutMs > 0
      ? Math.floor(explicitConfig.timeoutMs)
      : parseTimeout(env[PYTHON_TIMEOUT_ENV], DEFAULT_PYTHON_TIMEOUT_MS)

  return {
    root,
    executable,
    entry,
    timeoutMs,
    env: explicitConfig.env
  }
}

/**
 * 按 UTF-8 字节上限增量累积的缓冲：O(n) 追加，仅在读取时一次性解码。
 * 超限后只保留上限内前缀并标记 limitHit；截断末尾若落在多字节字符中间，
 * 会回退到完整字符边界，避免输出 U+FFFD 乱码。
 */
class CappedUtf8Buffer {
  private readonly chunks: Buffer[] = []
  private totalBytes = 0
  private hit = false

  constructor(private readonly limitBytes: number) {}

  get limitHit(): boolean {
    return this.hit
  }

  push(input: Buffer | string): void {
    const chunk = typeof input === 'string' ? Buffer.from(input, 'utf8') : input
    if (chunk.length === 0) return
    if (this.totalBytes >= this.limitBytes) {
      this.hit = true
      return
    }
    const remaining = this.limitBytes - this.totalBytes
    if (chunk.length <= remaining) {
      this.chunks.push(chunk)
      this.totalBytes += chunk.length
      return
    }
    this.chunks.push(chunk.subarray(0, remaining))
    this.totalBytes += remaining
    this.hit = true
  }

  toString(): string {
    if (this.chunks.length === 0) return ''
    const all = Buffer.concat(this.chunks, this.totalBytes)
    if (!this.hit) return all.toString('utf8')
    let end = all.length
    // 从末尾回退最多 3 个 continuation 字节，找到最后一个码点的起始字节。
    let start = end - 1
    let continuation = 0
    while (start >= 0 && (all[start] & 0xc0) === 0x80 && continuation < 3) {
      start -= 1
      continuation += 1
    }
    if (start >= 0) {
      const lead = all[start]
      let expected = 0
      if ((lead & 0x80) === 0) expected = 1
      else if ((lead & 0xe0) === 0xc0) expected = 2
      else if ((lead & 0xf0) === 0xe0) expected = 3
      else if ((lead & 0xf8) === 0xf0) expected = 4
      if (expected > 1 && end - start < expected) end = start
    }
    return all.subarray(0, end).toString('utf8')
  }
}

/** 数值 PID 校验：只接受正整数，杜绝任何命令拼接。 */
function validPid(pid: number | undefined): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0
}

/**
 * 终止整个进程树。
 * Windows：taskkill /PID <数值> /T /F（args 数组，绝不经过 shell）；
 * 其它平台：向独立进程组发 SIGKILL，失败再退回 child.kill。
 * 导出给常驻型子进程（播放器 daemon）复用同一套收口（ADR-0003 §10.3）。
 */
export async function killProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (process.platform === 'win32') {
    if (validPid(pid)) {
      await new Promise<void>((resolve) => {
        let settled = false
        const done = (): void => {
          if (settled) return
          settled = true
          resolve()
        }
        try {
          const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore'
          })
          killer.on('error', done)
          killer.on('close', done)
        } catch {
          done()
        }
        setTimeout(done, 3000).unref?.()
      })
    }
    // taskkill 失败时至少回收直接子进程，避免留下悬挂句柄。
    try {
      child.kill()
    } catch {
      /* 进程可能已退出 */
    }
    return
  }

  if (validPid(pid)) {
    try {
      process.kill(-pid, 'SIGKILL')
      return
    } catch {
      /* 进程组不存在：退回直接 kill */
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    /* 进程可能已退出 */
  }
}

/**
 * 真正的子进程执行：入口 + args，stdin 写 JSON，超时 / idle / 取消终止进程树。
 * 注意：函数内部不打印任何参数或 stdin，避免密钥进日志。
 */
function spawnPythonCli(
  config: PythonCliConfig,
  request: PythonCliRequest
): Promise<PythonCliOutcome> {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(config.entry)) {
      reject(new PythonCliError('missing-entry', `Python CLI 入口不存在：${config.entry}`))
      return
    }

    const separator = path.sep
    if (config.executable.includes(separator) && !fs.existsSync(config.executable)) {
      reject(
        new PythonCliError(
          'spawn-failed',
          `Python 解释器不存在：${config.executable}（请检查 ${PYTHON_EXE_ENV}）。`
        )
      )
      return
    }

    const startedAt = Date.now()
    const timeoutMs =
      request.timeoutMs !== undefined
        ? Math.max(0, Math.floor(request.timeoutMs))
        : config.timeoutMs
    const idleTimeoutMs = Math.max(0, Math.floor(request.idleTimeoutMs || 0))
    const maxStdoutBytes =
      request.maxStdoutBytes && request.maxStdoutBytes > 0
        ? Math.floor(request.maxStdoutBytes)
        : DEFAULT_MAX_STDOUT_BYTES
    const redact = request.redact ?? ((text: string) => text)

    let child: ChildProcess
    try {
      child = spawn(config.executable, [config.entry, ...request.args], {
        cwd: config.root,
        windowsHide: true,
        // 非 Windows 用独立进程组，便于整棵进程树一次性终止。
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...config.env,
          // 数据根必须由主进程显式给到引擎：Python 侧口径是 VT_DATA_ROOT >
          // data_dir.txt > 引擎根，缺了这个变量它会往只读的安装目录里 mkdir。
          VT_DATA_ROOT: (config.env?.VT_DATA_ROOT ?? process.env.VT_DATA_ROOT ?? '').trim() || programRoot(),
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1'
        }
      })
    } catch (error) {
      reject(
        new PythonCliError(
          'spawn-failed',
          `无法启动 Python 进程（${config.executable}）：${redact((error as Error).message)}`
        )
      )
      return
    }

    const stdoutBuffer = new CappedUtf8Buffer(maxStdoutBytes)
    const stderrResultBuffer = new CappedUtf8Buffer(DEFAULT_MAX_STDOUT_BYTES)
    const stdoutStreamDecoder = new StringDecoder('utf8')
    const stderrStreamDecoder = new StringDecoder('utf8')
    let stderrBuffer = ''
    let materialized: { stdout: string; stderr: string; stdoutLimitHit: boolean } | null = null
    let settled = false
    let termination: 'hard' | 'idle' | 'cancel' | null = null
    let hardTimer: NodeJS.Timeout | undefined
    let idleTimer: NodeJS.Timeout | undefined
    let graceTimer: NodeJS.Timeout | undefined

    const clearTimers = (): void => {
      if (hardTimer) clearTimeout(hardTimer)
      if (idleTimer) clearTimeout(idleTimer)
      hardTimer = undefined
      idleTimer = undefined
    }

    const materializeOutput = (): { stdout: string; stderr: string; stdoutLimitHit: boolean } => {
      if (!materialized) {
        materialized = {
          stdout: stdoutBuffer.toString(),
          stderr: stderrResultBuffer.toString(),
          stdoutLimitHit: stdoutBuffer.limitHit
        }
      }
      return materialized
    }

    const finish = (outcome: PythonCliOutcome): void => {
      if (settled) return
      settled = true
      clearTimers()
      if (graceTimer) clearTimeout(graceTimer)
      resolve(outcome)
    }

    const timeoutOutcome = (kind: 'hard' | 'idle' | 'cancel'): PythonCliOutcome => {
      const output = materializeOutput()
      return {
        code: null,
        stdout: output.stdout,
        stderr: output.stderr,
        timedOut: kind !== 'cancel',
        canceled: kind === 'cancel',
        ...(kind === 'cancel' ? {} : { timeoutKind: kind }),
        durationMs: Date.now() - startedAt,
        ...(output.stdoutLimitHit ? { stdoutLimitHit: true } : {})
      }
    }

    /** 统一终止入口：先杀整棵树，再等 close；5s 内未 close 则强制返回。 */
    const beginTermination = (kind: 'hard' | 'idle' | 'cancel'): void => {
      if (settled || termination) return
      termination = kind
      clearTimers()
      void killProcessTree(child).catch(() => {})
      graceTimer = setTimeout(() => finish(timeoutOutcome(kind)), TERMINATION_GRACE_MS)
      graceTimer.unref?.()
    }

    const armIdle = (): void => {
      if (idleTimeoutMs <= 0 || settled || termination) return
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => beginTermination('idle'), idleTimeoutMs)
      idleTimer.unref?.()
    }

    const emitStderrLine = (line: string): void => {
      if (!request.onStderrLine) return
      try {
        request.onStderrLine(line)
      } catch {
        /* 观察者异常不得中断进程管理 */
      }
    }

    const consumeStderr = (chunk: Buffer | string): void => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      stderrResultBuffer.push(bytes)
      const text = stderrStreamDecoder.write(bytes)
      if (!text) return
      stderrBuffer += text
      let newline = stderrBuffer.indexOf('\n')
      while (newline >= 0) {
        const line = stderrBuffer.slice(0, newline).replace(/\r$/, '')
        stderrBuffer = stderrBuffer.slice(newline + 1)
        emitStderrLine(line)
        newline = stderrBuffer.indexOf('\n')
      }
      // 防止单行无限增长（例如进度条回写）；只保留尾部，NDJSON 不应出现这种情况。
      if (stderrBuffer.length > DEFAULT_MAX_STDOUT_BYTES) {
        stderrBuffer = stderrBuffer.slice(stderrBuffer.length - DEFAULT_MAX_STDOUT_BYTES)
      }
    }

    const flushStderr = (): void => {
      const tail = stderrStreamDecoder.end()
      if (tail) stderrBuffer += tail
      if (!stderrBuffer) return
      const line = stderrBuffer.replace(/\r$/, '')
      stderrBuffer = ''
      emitStderrLine(line)
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      armIdle()
      const text = stdoutStreamDecoder.write(bytes)
      if (request.onStdout && text) {
        try {
          request.onStdout(text)
        } catch {
          /* 观察者异常不影响缓冲 */
        }
      }
      stdoutBuffer.push(bytes)
    })

    child.stderr?.on('data', (chunk: Buffer | string) => {
      armIdle()
      consumeStderr(chunk)
    })

    child.on('error', (error: Error) => {
      if (settled) return
      settled = true
      clearTimers()
      if (graceTimer) clearTimeout(graceTimer)
      reject(
        new PythonCliError(
          'spawn-failed',
          `无法启动 Python 进程（${config.executable}）：${redact(error.message)}`
        )
      )
    })

    child.on('close', (code: number | null) => {
      flushStderr()
      if (termination) {
        finish(timeoutOutcome(termination))
        return
      }
      const output = materializeOutput()
      finish({
        code,
        stdout: output.stdout,
        stderr: output.stderr,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        ...(output.stdoutLimitHit ? { stdoutLimitHit: true } : {})
      })
    })

    // 子进程提前退出时 stdin 写失败不应变成未捕获异常
    child.stdin?.on('error', () => {})
    try {
      if (typeof request.stdin === 'string') child.stdin?.write(request.stdin, 'utf8')
      child.stdin?.end()
    } catch {
      /* 进程已退出 / 管道已关闭：以 close 事件的结果为准 */
    }

    if (timeoutMs > 0) {
      hardTimer = setTimeout(() => beginTermination('hard'), timeoutMs)
      hardTimer.unref?.()
    }
    armIdle()

    if (request.signal) {
      if (request.signal.aborted) {
        beginTermination('cancel')
      } else {
        request.signal.addEventListener('abort', () => beginTermination('cancel'), { once: true })
      }
    }
  })
}

/** 生产执行器：绑定一份配置，后续只换 args / stdin。 */
export function createPythonCliRunner(config: PythonCliConfig): PythonCliRunner {
  return (request) => spawnPythonCli(config, request)
}

/**
 * 从 stdout 取一个 JSON 对象。
 * Python CLI 的约定是“过程日志走 stderr，stdout 只落一个 JSON”，
 * 但为兼容调试输出，仍逐行回退寻找最后一个可解析的 JSON 对象。
 */
export function parseJsonOutput(stdout: string): Record<string, unknown> | null {
  const text = stdout.replace(/^\uFEFF/, '').trim()
  if (!text) return null

  const candidates = [text, ...text.split(/\r?\n/).reverse()]
  for (const candidate of candidates) {
    const trimmed = candidate.trim()
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* 继续尝试下一候选 */
    }
  }
  return null
}
