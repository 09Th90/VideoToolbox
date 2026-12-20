/**
 * Python 服务适配层公共客户端：入口解析、请求信封、stderr NDJSON、响应校验与脱敏。
 *
 * 仅承载协议级能力；各 `*-python.ts` 只保留 op 参数归一化与业务 DTO 映射。
 * 进程管理、超时终止与 stdout 上限仍由 `python-cli.ts` 负责。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import {
  PYTHON_ROOT_ENV,
  PythonCliError,
  createPythonCliRunner,
  defaultPythonExecutable,
  getPythonCliOverrides,
  type PythonCliOutcome
} from './python-cli'

export interface PythonServiceConfig {
  root: string
  executable: string
  entry: string
  env?: NodeJS.ProcessEnv
}

export interface ResolvePythonServiceConfigOptions {
  envKey: string
  entryPattern: RegExp
  defaultRel: readonly string[]
  label: string
  env?: NodeJS.ProcessEnv
}

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = (value || '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

/** 解析某个 Python 服务入口；root / executable 与 python-cli 共用显式配置和环境变量。 */
export function resolvePythonServiceConfig(options: ResolvePythonServiceConfigOptions): PythonServiceConfig {
  const env = options.env ?? process.env
  const overrides = getPythonCliOverrides()
  const rawRoot = firstNonEmpty([overrides.root, env[PYTHON_ROOT_ENV]])
  if (!rawRoot) {
    throw new PythonCliError(
      'not-configured',
      `未配置 Python 根目录：请设置环境变量 ${PYTHON_ROOT_ENV}，或在启动时调用 configurePythonCli({ root })。`
    )
  }
  const root = path.resolve(rawRoot)
  if (!fs.existsSync(root)) {
    throw new PythonCliError('missing-root', `Python 根目录不存在：${root}。`)
  }

  const executable = firstNonEmpty([
    overrides.executable,
    env.VT_PYTHON_EXE,
    defaultPythonExecutable(root)
  ])

  const candidates: Array<{ label: string; path: string }> = []
  const override = (overrides.entry || '').trim()
  options.entryPattern.lastIndex = 0
  if (override && options.entryPattern.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }
  const envEntry = (env[options.envKey] || '').trim()
  if (envEntry) {
    candidates.push({ label: options.envKey, path: path.resolve(envEntry) })
  }
  candidates.push({ label: '默认入口', path: path.join(root, ...options.defaultRel) })

  const seen = new Set<string>()
  const deduped = candidates.filter((candidate) => {
    const key = path.resolve(candidate.path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const entry = deduped.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = deduped.map((candidate) => `- ${candidate.label}: ${candidate.path}`).join('\n')
    throw new PythonCliError(
      'missing-entry',
      `${options.label}入口不存在。已检查以下候选：\n${checked}\n请检查 ${PYTHON_ROOT_ENV} 或 ${options.envKey}。`
    )
  }

  return { root, executable, entry, env: overrides.env }
}

export type PythonServiceStatus = 'ok' | 'partial' | 'failed' | 'timeout' | 'canceled'

export interface PythonServiceError<Code extends string = string> {
  code: Code
  message: string
  detail?: string | null
  retryable: boolean
  partialOutput?: boolean
}

export interface PythonServiceEnvelope<
  Op extends string,
  Code extends string,
  Status extends PythonServiceStatus = PythonServiceStatus
> {
  version: '1.0.0'
  requestId: string
  op: Op
  ok: boolean
  status: Status
  error: PythonServiceError<Code> | null
  result: Record<string, unknown> | null
}

export interface PythonServiceRequest<Op extends string> {
  version: '1.0.0'
  requestId: string
  op: Op
  params: Record<string, unknown>
}

export interface PythonServiceCall<Op extends string> {
  request: PythonServiceRequest<Op>
  timeoutMs: number
  idleTimeoutMs: number
  maxStdoutBytes: number
  secrets: readonly string[]
  onStderrLine?: (line: string) => void
  signal?: AbortSignal
}

export type PythonServiceRunner<Op extends string> = (
  call: PythonServiceCall<Op>
) => Promise<PythonCliOutcome>

export type PythonServiceSecretRedactor = (text: string, secrets: readonly string[]) => string

/** 密钥脱敏：最长优先替换，避免短串先替换破坏长串匹配。 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let result = text
  const unique = Array.from(
    new Set(secrets.filter((secret) => typeof secret === 'string' && secret.length > 0))
  ).sort((a, b) => b.length - a.length)
  for (const secret of unique) result = result.split(secret).join('***')
  return result
}

/** 生产执行器：请求 JSON 走 stdin，stderr 只按行回调，CLI 异常文本也走脱敏。 */
export function createPythonServiceRunner<Op extends string>(
  config: PythonServiceConfig,
  redactor: PythonServiceSecretRedactor = redactSecrets
): PythonServiceRunner<Op> {
  const cli = createPythonCliRunner({
    root: config.root,
    executable: config.executable,
    entry: config.entry,
    timeoutMs: 0,
    env: config.env
  })
  return (call) =>
    cli({
      args: [],
      stdin: JSON.stringify(call.request),
      timeoutMs: call.timeoutMs,
      idleTimeoutMs: call.idleTimeoutMs,
      maxStdoutBytes: call.maxStdoutBytes,
      redact: (text) => redactor(text, call.secrets),
      onStderrLine: call.onStderrLine,
      signal: call.signal
    })
}

export interface PythonServiceInvokerOptions<
  Op extends string,
  Status extends PythonServiceStatus = PythonServiceStatus,
  Meta = undefined
> {
  serviceName: string
  opTimeouts: Record<Op, number>
  idleTimeoutMs: number
  maxStdoutBytes: number
  resolveConfig: () => PythonServiceConfig
  scopeForOp: LogScope | ((op: Op) => LogScope)
  redactSecrets?: PythonServiceSecretRedactor
  statuses?: readonly Status[]
  logLevels?: readonly string[]
  allowPartialOutput?: boolean
  canceledAs?: 'canceled' | 'internal'
  timeoutRetryable?: boolean
  progressMeta?: (event: Record<string, unknown>) => Meta | undefined
}

export interface PythonServiceInvokeDeps<Op extends string, Meta = undefined> {
  runner?: PythonServiceRunner<Op>
  config?: PythonServiceConfig
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number, meta?: Meta) => void
  requestId?: () => string
  signal?: AbortSignal
}

export interface PythonServiceInvokeOptions {
  timeoutMs?: number
  requestId?: string
  secrets?: readonly string[]
  signal?: AbortSignal
  hasPartialOutput?: () => boolean
}

const ALL_STATUSES: readonly PythonServiceStatus[] = ['ok', 'partial', 'failed', 'timeout', 'canceled']
const DEFAULT_LOG_LEVELS = ['dim', 'info', 'ok', 'warn', 'err']

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : 0
}

function errorMessage(error: unknown, serviceName: string): string {
  if (error instanceof PythonCliError) return error.message
  if (error instanceof Error) return error.message
  return `${serviceName}调用失败。`
}

/** 创建统一 invoker：封装请求信封、异常映射、stderr NDJSON、信封校验与脱敏。 */
export function createPythonServiceInvoker<
  Op extends string,
  Code extends string,
  Status extends PythonServiceStatus = PythonServiceStatus,
  Meta = undefined
>(options: PythonServiceInvokerOptions<Op, Status, Meta>) {
  const statuses = new Set<string>(options.statuses ?? ALL_STATUSES)
  const logLevels = new Set<string>(options.logLevels ?? DEFAULT_LOG_LEVELS)
  const redactor = options.redactSecrets ?? redactSecrets
  const allowPartial = options.allowPartialOutput !== false
  const canceledAs = options.canceledAs ?? 'canceled'
  const timeoutRetryable = options.timeoutRetryable === true
  const scopeFor = (op: Op): LogScope =>
    typeof options.scopeForOp === 'function' ? options.scopeForOp(op) : options.scopeForOp

  return async (
    op: Op,
    params: Record<string, unknown>,
    deps: PythonServiceInvokeDeps<Op, Meta> = {},
    invokeOptions: PythonServiceInvokeOptions = {}
  ): Promise<{
    envelope: PythonServiceEnvelope<Op, Code, Status>
    outcome: PythonCliOutcome | null
  }> => {
    const requestId = invokeOptions.requestId || deps.requestId?.() || randomUUID()
    const timeoutMs =
      invokeOptions.timeoutMs !== undefined
        ? Math.max(0, Math.floor(invokeOptions.timeoutMs))
        : options.opTimeouts[op]
    const secrets = invokeOptions.secrets ?? []
    const redact = (text: string): string => redactor(text, secrets)
    const request: PythonServiceRequest<Op> = { version: '1.0.0', requestId, op, params }

    const partial = (): boolean => {
      if (!invokeOptions.hasPartialOutput) return false
      try {
        return invokeOptions.hasPartialOutput() === true
      } catch {
        return false
      }
    }

    const failure = (code: string, message: string, withPartial = false): PythonServiceEnvelope<Op, Code, Status> => {
      const status = code === 'timeout' ? 'timeout' : code === 'canceled' ? 'canceled' : 'failed'
      return {
        version: '1.0.0',
        requestId,
        op,
        ok: false,
        status: status as Status,
        error: {
          code: code as Code,
          message: redact(message),
          detail: null,
          retryable: code === 'timeout' ? timeoutRetryable : false,
          ...(withPartial && allowPartial && partial() ? { partialOutput: true } : {})
        },
        result: null
      }
    }

    let lastSeq = 0
    const scope = scopeFor(op)
    const handleStderrLine = (line: string): void => {
      const raw = line.trimEnd()
      if (!raw.trim()) return
      let event: Record<string, unknown> | null = null
      try {
        event = asRecord(JSON.parse(raw))
      } catch {
        event = null
      }
      if (event) {
        const seq = typeof event.seq === 'number' && Number.isInteger(event.seq) ? event.seq : -1
        const type = asString(event.type)
        const validProtocol =
          event.requestId === requestId &&
          seq > lastSeq &&
          seq >= 1 &&
          (type === 'log' || type === 'progress')

        if (validProtocol && type === 'log') {
          const message = asString(event.message)
          const level = asString(event.level)
          if (message && logLevels.has(level)) {
            lastSeq = seq
            deps.onLog?.(scope, redact(message), level as LogLevel)
            return
          }
        }
        if (validProtocol && type === 'progress') {
          const label = asString(event.label)
          const pct = Math.max(0, Math.min(100, Math.round(asNumber(event.pct))))
          if (label) {
            lastSeq = seq
            const meta = options.progressMeta?.(event)
            if (meta !== undefined) deps.onProgress?.(scope, redact(label), pct, meta)
            else deps.onProgress?.(scope, redact(label), pct)
            return
          }
        }
      }
      deps.onLog?.(scope, redact(raw), 'dim')
    }

    let runner: PythonServiceRunner<Op>
    try {
      runner =
        deps.runner ??
        createPythonServiceRunner<Op>(deps.config ?? options.resolveConfig(), redactor)
    } catch (error) {
      return { envelope: failure('internal', errorMessage(error, options.serviceName)), outcome: null }
    }

    let outcome: PythonCliOutcome
    try {
      outcome = await runner({
        request,
        timeoutMs,
        idleTimeoutMs: options.idleTimeoutMs,
        maxStdoutBytes: options.maxStdoutBytes,
        secrets,
        onStderrLine: handleStderrLine,
        signal: invokeOptions.signal ?? deps.signal
      })
    } catch (error) {
      return { envelope: failure('internal', errorMessage(error, options.serviceName)), outcome: null }
    }

    if (outcome.canceled) {
      if (canceledAs === 'internal') {
        return { envelope: failure('internal', '调用已取消。'), outcome }
      }
      return { envelope: failure('canceled', '调用已取消。', true), outcome }
    }

    if (outcome.timedOut) {
      const idle = outcome.timeoutKind === 'idle'
      const message = idle
        ? `${options.serviceName}超过 ${Math.round(options.idleTimeoutMs / 1000)}s 无任何输出，已终止进程树。`
        : `${options.serviceName}超时，已终止进程树。`
      return { envelope: failure('timeout', message, true), outcome }
    }

    if (outcome.stdoutLimitHit) {
      const mb = Math.round(options.maxStdoutBytes / (1024 * 1024))
      return {
        envelope: failure(
          'response-too-large',
          `${options.serviceName}响应超过 ${mb} MiB，已按契约拒绝解析截断内容。`,
          true
        ),
        outcome
      }
    }

    const stdout = outcome.stdout.replace(/^\uFEFF/, '').trim()
    if (!stdout) {
      return {
        envelope: failure(
          'internal',
          `${options.serviceName}未返回响应（退出码 ${outcome.code ?? 'null'}）。`
        ),
        outcome
      }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(stdout)
    } catch {
      parsed = null
    }
    const record = asRecord(parsed)
    let envelope: PythonServiceEnvelope<Op, Code, Status> | null = null
    if (
      record &&
      record.version === '1.0.0' &&
      record.requestId === requestId &&
      record.op === op &&
      typeof record.ok === 'boolean'
    ) {
      const status = asString(record.status)
      const result = record.result === null ? null : asRecord(record.result)
      let error: PythonServiceError<Code> | null = null
      let errorValid = true
      if (record.error !== null && record.error !== undefined) {
        const errorRecord = asRecord(record.error)
        if (!errorRecord || typeof errorRecord.code !== 'string' || typeof errorRecord.message !== 'string') {
          errorValid = false
        } else {
          error = {
            code: errorRecord.code as Code,
            message: redact(errorRecord.message),
            detail: typeof errorRecord.detail === 'string' ? redact(errorRecord.detail) : null,
            retryable: errorRecord.retryable === true,
            ...(allowPartial && errorRecord.partialOutput === true ? { partialOutput: true } : {})
          }
        }
      }
      if (
        errorValid &&
        statuses.has(status) &&
        (record.ok
          ? status === 'ok' && error === null && result !== null
          : status !== 'ok' && error !== null)
      ) {
        envelope = {
          version: '1.0.0',
          requestId,
          op,
          ok: record.ok,
          status: status as Status,
          error,
          result
        }
      }
    }

    if (!envelope) {
      return {
        envelope: failure(
          'internal',
          `${options.serviceName}返回的响应不符合 1.0.0 契约（JSON / requestId / status 校验失败）。`
        ),
        outcome
      }
    }

    if (
      !envelope.ok &&
      envelope.error &&
      allowPartial &&
      !envelope.error.partialOutput &&
      invokeOptions.hasPartialOutput
    ) {
      // 与旧字幕适配层一致：服务未声明时显式写入探测结果（含 false）。
      envelope.error.partialOutput = partial()
    }

    return { envelope, outcome }
  }
}