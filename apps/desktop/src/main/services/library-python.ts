// @version 4.25.0

/**
 * Python library-service 主进程适配层（library.scan / library.thumbs，Round8 A-2）。
 *
 * 分工与 editor-python.ts / media-python.ts 一致：
 * - `python-cli.ts` 负责进程、stdin/stdout、stderr 流、超时与进程树终止；
 * - 本文件负责请求信封、NDJSON 日志/进度、响应校验与 wire → DTO 映射；
 * - IPC handler（ipc/features/library.ts）只做参数传递与 runtime 事件转发；
 * - 引擎单源是 A-1 落地的无 Qt `_library_service.py`，TS 不重实现扫描 / 抽帧原语。
 *
 * 边界：
 * 1. scan 硬超时默认 120s（env `VT_LIB_SCAN_TIMEOUT_MS` 可覆盖），thumbs 不设硬截止
 *    （Python 侧单项 120s 抽帧看门狗），两侧共用 180s idle 看门狗；
 * 2. stdout 单响应上限 16 MiB，超限一律 response-too-large，绝不解析截断 JSON；
 * 3. 错误码原样透传：dir-not-found / tool-missing / scan-error / invalid-request /
 *    thumb-failed / engine-error / timeout / canceled / internal，不统一吞成「失败」；
 * 4. 日志 / 进度事件固定 scope='library'，复用 subtitle:log / subtitle:progress 平面；
 * 5. 入口候选只认 `_library_cli|_library_service.py`，默认 `src/features/library/_library_cli.py`，
 *    `VT_LIBRARY_SERVICE_ENTRY` 可覆盖；deps（runner / 回调）可注入，单测用 fake runner。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import type {
  LibraryErrorCode,
  LibraryServiceError,
  LibraryScanResult,
  LibraryThumbItem,
  LibraryThumbsResult,
  LibraryVideoItem,
  LogLevel,
  LogScope
} from '../../shared/types'
import {
  PYTHON_ROOT_ENV,
  PythonCliError,
  createPythonCliRunner,
  defaultPythonExecutable,
  getPythonCliOverrides,
  type PythonCliOutcome
} from './python-cli'
import { runLibraryScan, runLibraryThumbs } from './library-native'

/**
 * library 引擎开关（Round13）：
 * - `native`（默认）：进程内直调 `library-native.ts`，不再起 Python sidecar；
 * - `python`：回到 `_library_cli.py` 旧链路，用于一键回退 / 对照。
 *   **@deprecated** 仅保留回退与差分对照，计划 v4.26.0 移除；新代码一律走 native。
 *
 * 优先级：显式 deps.engine > 注入 deps.runner（等价 Python wire 路径，保住既有单测语义）
 * > 环境变量 `VT_LIBRARY_ENGINE` > 默认 native。
 */
export const LIBRARY_ENGINE_ENV = 'VT_LIBRARY_ENGINE'
export type LibraryEngine = 'native' | 'python'
let warnedLibraryPythonFallback = false

export function resolveLibraryEngine(deps: LibraryAdapterDeps = {}): LibraryEngine {
  if (deps.engine === 'native' || deps.engine === 'python') return deps.engine
  if (deps.runner) return 'python'
  const raw = (process.env[LIBRARY_ENGINE_ENV] || '').trim().toLowerCase()
  if (raw === 'python') {
    if (!warnedLibraryPythonFallback) {
      warnedLibraryPythonFallback = true
      console.warn(
        '[library] VT_LIBRARY_ENGINE=python 已废弃（计划 v4.26.0 移除），仅保留回退/差分对照；默认走 native。'
      )
    }
    return 'python'
  }
  return 'native'
}

/** library 服务入口（默认 <Python root>/src/features/library/_library_cli.py）。 */
export const LIBRARY_SERVICE_ENTRY_ENV = 'VT_LIBRARY_SERVICE_ENTRY'
const LIBRARY_CLI_ENTRY_REL = ['src', 'features', 'library', '_library_cli.py'] as const

/** 独立 16 MiB stdout 上限（扫描条目元数据 + 缩略图结果，远小于编辑器波形上限）。 */
export const LIBRARY_MAX_STDOUT_BYTES = 16 * 1024 * 1024

/** 180s 无事件判定（看门狗，与编辑服务同档）。 */
export const LIBRARY_IDLE_TIMEOUT_MS = 180_000

/** scan 默认硬超时 120s；thumbs 交 Python 侧单项看门狗，TS 不设硬截止。 */
export const LIBRARY_SCAN_TIMEOUT_MS = 120_000

export type LibraryOp = 'library.scan' | 'library.thumbs'

/** 各 op 硬超时（0 = 不设硬截止）。 */
export const LIBRARY_OP_TIMEOUT_MS: Record<LibraryOp, number> = {
  'library.scan': LIBRARY_SCAN_TIMEOUT_MS,
  'library.thumbs': 0
}

export interface LibraryErrorPayload {
  code: LibraryErrorCode
  message: string
  detail?: string | null
  retryable: boolean
}

export interface LibraryEnvelope {
  version: '1.0.0'
  requestId: string
  op: LibraryOp
  ok: boolean
  status: 'ok' | 'failed' | 'timeout'
  error: LibraryErrorPayload | null
  result: Record<string, unknown> | null
}

export interface LibraryServiceRequest {
  version: '1.0.0'
  requestId: string
  op: LibraryOp
  params: Record<string, unknown>
}

/** 执行器入参：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export interface LibraryServiceCall {
  request: LibraryServiceRequest
  timeoutMs: number
  idleTimeoutMs: number
  maxStdoutBytes: number
  onStderrLine?: (line: string) => void
  signal?: AbortSignal
}

export type LibraryServiceRunner = (call: LibraryServiceCall) => Promise<PythonCliOutcome>

/** 解析后的 library 服务定位信息。 */
export interface LibraryServiceConfig {
  root: string
  executable: string
  entry: string
  env?: NodeJS.ProcessEnv
}

/** 日志/进度回调：handler 转成 runtime 事件，测试直接收集。 */
export interface LibraryAdapterDeps {
  runner?: LibraryServiceRunner
  config?: LibraryServiceConfig
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  now?: () => Date
  requestId?: () => string
  /** 引擎选择（缺省按 `resolveLibraryEngine` 解析） */
  engine?: LibraryEngine
  /** native 引擎的 ffmpeg / ffprobe / 数据根注入（测试用） */
  ffmpeg?: string | null
  ffprobe?: string | null
  dataRoot?: string
}

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = (value || '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

interface LibraryEntryCandidate {
  label: string
  path: string
}

/**
 * library 服务入口候选（按优先级）：
 * 1. `configurePythonCli({ entry })` 的显式入口（只接受 `_library_cli|_library_service.py` 文件名）；
 * 2. `VT_LIBRARY_SERVICE_ENTRY`；
 * 3. Python 工程默认壳 `src/features/library/_library_cli.py`。
 */
function libraryEntryCandidates(
  root: string,
  env: NodeJS.ProcessEnv,
  overrides: { entry?: string }
): LibraryEntryCandidate[] {
  const candidates: LibraryEntryCandidate[] = []
  const override = (overrides.entry || '').trim()
  if (override && /(?:^|[\\/])(?:_library_cli|_library_service)\.py$/.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }

  const envEntry = (env[LIBRARY_SERVICE_ENTRY_ENV] || '').trim()
  if (envEntry) {
    candidates.push({ label: LIBRARY_SERVICE_ENTRY_ENV, path: path.resolve(envEntry) })
  }

  candidates.push({
    label: '默认入口',
    path: path.join(root, ...LIBRARY_CLI_ENTRY_REL)
  })

  const seen = new Set<string>()
  return candidates.filter((candidate) => {
    const key = path.resolve(candidate.path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 解析 library 服务入口。root / executable 与 python-cli 共用同一套显式配置与环境变量。 */
export function resolveLibraryServiceConfig(
  env: NodeJS.ProcessEnv = process.env
): LibraryServiceConfig {
  const overrides = getPythonCliOverrides()
  const rawRoot = firstNonEmpty([overrides.root, env[PYTHON_ROOT_ENV]])
  if (!rawRoot) {
    throw new PythonCliError(
      'not-configured',
      `未配置 Python 根目录：请设置 ${PYTHON_ROOT_ENV}，或在启动时调用 configurePythonCli({ root })。`
    )
  }

  const root = path.resolve(rawRoot)
  if (!fs.existsSync(root)) {
    throw new PythonCliError('missing-root', `Python 根目录不存在：${root}。`)
  }

  const executable = firstNonEmpty([
    overrides.executable,
    env['VT_PYTHON_EXE'],
    defaultPythonExecutable(root)
  ])
  const candidates = libraryEntryCandidates(root, env, overrides)
  const entry = candidates.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = candidates
      .map((candidate) => `- ${candidate.label}: ${candidate.path}`)
      .join('\n')
    throw new PythonCliError(
      'missing-entry',
      `library 服务入口不存在。已检查以下候选：\n${checked}\n请检查 ${PYTHON_ROOT_ENV} 或 ${LIBRARY_SERVICE_ENTRY_ENV}。`
    )
  }

  return { root, executable, entry, env: overrides.env }
}

/** 生产执行器：请求 JSON 一律走 stdin，stderr 只按行回调。 */
export function createLibraryServiceRunner(config: LibraryServiceConfig): LibraryServiceRunner {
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
      onStderrLine: call.onStderrLine,
      signal: call.signal
    })
}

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

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** 响应信封的本地校验：requestId / version / op 回显，ok 与 status / error / result 一致性。 */
function parseEnvelope(
  stdout: string,
  requestId: string,
  op: LibraryOp
): LibraryEnvelope | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
  } catch {
    return null
  }
  const record = asRecord(parsed)
  if (!record) return null

  if (record.version !== '1.0.0' || record.requestId !== requestId || record.op !== op) return null
  if (typeof record.ok !== 'boolean') return null
  const status = asString(record.status) as LibraryEnvelope['status']
  if (!['ok', 'failed', 'timeout'].includes(status)) return null

  const result = record.result === null ? null : asRecord(record.result)
  let error: LibraryErrorPayload | null = null
  if (record.error !== null && record.error !== undefined) {
    const errorRecord = asRecord(record.error)
    if (!errorRecord || typeof errorRecord.code !== 'string' || typeof errorRecord.message !== 'string') {
      return null
    }
    error = {
      code: errorRecord.code as LibraryErrorCode,
      message: errorRecord.message,
      detail: typeof errorRecord.detail === 'string' ? errorRecord.detail : null,
      retryable: errorRecord.retryable === true
    }
  }

  if (record.ok) {
    if (status !== 'ok' || error !== null || result === null) return null
  } else {
    if (status === 'ok' || error === null) return null
  }

  return { version: '1.0.0', requestId, op, ok: record.ok, status, error, result }
}

interface StderrState {
  requestId: string
  lastSeq: number
  onLog?: LibraryAdapterDeps['onLog']
  onProgress?: LibraryAdapterDeps['onProgress']
}

const LOG_LEVELS = new Set(['dim', 'info', 'ok', 'warn', 'err'])

/** library 两个 op 的事件全部固定 scope='library'（复用 subtitle:log / progress 平面）。 */
const LIBRARY_SCOPE: LogScope = 'library'

/**
 * stderr NDJSON 单行处理。
 * 只有 `requestId` 匹配且 `seq` 严格递增的事件才会进入日志/进度；
 * 非 JSON 行或协议不合法的事件只作为诊断日志，绝不影响最终响应解析。
 */
function handleStderrLine(line: string, state: StderrState): void {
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
      event.requestId === state.requestId &&
      seq > state.lastSeq &&
      seq >= 1 &&
      (type === 'log' || type === 'progress')

    if (validProtocol && type === 'log') {
      const message = asString(event.message)
      const level = asString(event.level)
      if (message && LOG_LEVELS.has(level)) {
        state.lastSeq = seq
        state.onLog?.(LIBRARY_SCOPE, message, level as LogLevel)
        return
      }
    }

    if (validProtocol && type === 'progress') {
      const label = asString(event.label)
      const pct = Math.max(0, Math.min(100, Math.round(asNumber(event.pct))))
      if (label) {
        state.lastSeq = seq
        state.onProgress?.(LIBRARY_SCOPE, label, pct)
        return
      }
    }
  }

  state.onLog?.(LIBRARY_SCOPE, raw, 'dim')
}

interface InvokeOutcome {
  envelope: LibraryEnvelope
  outcome: PythonCliOutcome | null
}

/** PythonCliError → 契约错误码：基础设施缺失归 tool-missing，超时归 timeout，其余归 internal。 */
function cliErrorCode(error: PythonCliError): LibraryErrorCode {
  switch (error.kind) {
    case 'not-configured':
    case 'missing-root':
    case 'missing-entry':
    case 'spawn-failed':
      return 'tool-missing'
    case 'timeout':
      return 'timeout'
    default:
      return 'internal'
  }
}

/** 统一调用：合成 canceled / timeout / response-too-large / internal 错误信封。 */
async function invokeLibraryService(
  op: LibraryOp,
  params: Record<string, unknown>,
  deps: LibraryAdapterDeps,
  options: { timeoutMs?: number } = {}
): Promise<InvokeOutcome> {
  const requestId = deps.requestId?.() || randomUUID()
  const timeoutMs =
    options.timeoutMs !== undefined
      ? Math.max(0, Math.floor(options.timeoutMs))
      : LIBRARY_OP_TIMEOUT_MS[op]
  const request: LibraryServiceRequest = { version: '1.0.0', requestId, op, params }

  const state: StderrState = {
    requestId,
    lastSeq: 0,
    onLog: deps.onLog,
    onProgress: deps.onProgress
  }

  let runner: LibraryServiceRunner
  try {
    runner =
      deps.runner ??
      createLibraryServiceRunner(deps.config ?? resolveLibraryServiceConfig())
  } catch (error) {
    return {
      envelope: failureEnvelope(op, requestId, cliErrorCode(toCliError(error)), errorMessage(error)),
      outcome: null
    }
  }

  let outcome: PythonCliOutcome
  try {
    outcome = await runner({
      request,
      timeoutMs,
      idleTimeoutMs: LIBRARY_IDLE_TIMEOUT_MS,
      maxStdoutBytes: LIBRARY_MAX_STDOUT_BYTES,
      onStderrLine: (line) => handleStderrLine(line, state)
    })
  } catch (error) {
    return {
      envelope: failureEnvelope(op, requestId, cliErrorCode(toCliError(error)), errorMessage(error)),
      outcome: null
    }
  }

  if (outcome.canceled) {
    return {
      envelope: failureEnvelope(op, requestId, 'canceled', '调用已取消。'),
      outcome
    }
  }

  if (outcome.timedOut) {
    const idle = outcome.timeoutKind === 'idle'
    const message = idle
      ? `library 服务超过 ${Math.round(LIBRARY_IDLE_TIMEOUT_MS / 1000)}s 无任何输出，已终止进程树。`
      : 'library 服务超时，已终止进程树。'
    return {
      envelope: failureEnvelope(op, requestId, 'timeout', message),
      outcome
    }
  }

  if (outcome.stdoutLimitHit) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'engine-error',
        'library 服务响应超过 16 MiB，已按契约拒绝解析截断内容。'
      ),
      outcome
    }
  }

  const stdout = outcome.stdout.replace(/^\uFEFF/, '').trim()
  if (!stdout) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'internal',
        `library 服务未返回响应（退出码 ${outcome.code ?? 'null'}）。`
      ),
      outcome
    }
  }

  const envelope = parseEnvelope(stdout, requestId, op)
  if (!envelope) {
    return {
      envelope: failureEnvelope(
        op,
        requestId,
        'internal',
        'library 服务返回的响应不符合 1.0.0 契约（JSON / requestId / status 校验失败）。'
      ),
      outcome
    }
  }

  return { envelope, outcome }
}

function toCliError(error: unknown): PythonCliError {
  if (error instanceof PythonCliError) return error
  return new PythonCliError('spawn-failed', errorMessage(error))
}

function errorMessage(error: unknown): string {
  if (error instanceof PythonCliError) return error.message
  if (error instanceof Error) return error.message
  return 'library 服务调用失败。'
}

function failureEnvelope(
  op: LibraryOp,
  requestId: string,
  code: LibraryErrorCode,
  message: string
): LibraryEnvelope {
  return {
    version: '1.0.0',
    requestId,
    op,
    ok: false,
    status: code === 'timeout' ? 'timeout' : 'failed',
    error: {
      code,
      message,
      detail: null,
      retryable: code === 'timeout'
    },
    result: null
  }
}

/** wire error → DTO LibraryServiceError；缺省错误按 internal 兜底，绝不静默丢失败。 */
function libraryErrorFromEnvelope(error: LibraryErrorPayload | null): LibraryServiceError {
  if (!error) {
    return {
      code: 'internal',
      message: 'library 服务返回失败，但未提供错误信息。',
      detail: null,
      retryable: false
    }
  }
  return {
    code: error.code,
    message: error.message,
    detail: typeof error.detail === 'string' ? error.detail : null,
    retryable: error.retryable === true
  }
}

/** 失败统一落日志：detail 走 dim，摘要走 err（scope 固定 library）。 */
function reportLibraryFailure(envelope: LibraryEnvelope, deps: LibraryAdapterDeps): void {
  const message = envelope.error?.message || 'library 服务返回失败。'
  if (envelope.error?.detail) deps.onLog?.(LIBRARY_SCOPE, envelope.error.detail, 'dim')
  deps.onLog?.(LIBRARY_SCOPE, `[失败] ${message}`, 'err')
}

/**
 * 读取缩略图缓存为 data URL（主进程 fs，渲染层 <img> 直接解码）。
 * 文件缺失 / 读取失败返回 null，卡片走渐变占位，不抛错。
 */
function readThumbDataUrl(thumbPath: string): string | null {
  try {
    if (!fs.existsSync(thumbPath)) return null
    const bytes = fs.readFileSync(thumbPath)
    return `data:image/jpeg;base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ *
 * wire → DTO 严格解析（result 字段缺失 / 类型不符 → internal，
 * 绝不静默补默认值：坏 result 必须显式失败）
 * ------------------------------------------------------------------ */

function parseVideoItem(value: unknown): LibraryVideoItem | null {
  const rec = asRecord(value)
  if (!rec) return null
  if (typeof rec.path !== 'string' || rec.path.length === 0) return null
  if (typeof rec.name !== 'string' || rec.name.length === 0) return null
  if (!isNonNegativeInt(rec.size)) return null
  if (typeof rec.durationSec !== 'number' || !Number.isFinite(rec.durationSec) || rec.durationSec < 0) return null
  if (typeof rec.thumbPath !== 'string' || rec.thumbPath.length === 0) return null
  if (typeof rec.thumbExists !== 'boolean') return null
  return {
    path: rec.path,
    name: rec.name,
    size: rec.size,
    durationSec: rec.durationSec,
    thumbPath: rec.thumbPath,
    thumbExists: rec.thumbExists
  }
}

/* ------------------------------------------------------------------ *
 * library.scan
 * ------------------------------------------------------------------ */

export async function libraryScan(
  folder: string,
  deps: LibraryAdapterDeps = {}
): Promise<LibraryScanResult> {
  const trimmed = (folder || '').trim()
  if (!trimmed) {
    return {
      ok: false,
      status: 'failed',
      error: {
        code: 'invalid-request',
        message: '请先选择一个视频文件夹。',
        detail: null,
        retryable: false
      }
    }
  }

  // 原生引擎：进程内直调，不再起 Python sidecar（Round13）。
  if (resolveLibraryEngine(deps) === 'native') {
    return runLibraryScan(trimmed, {
      onLog: deps.onLog,
      onProgress: deps.onProgress,
      ffmpeg: deps.ffmpeg,
      ffprobe: deps.ffprobe,
      dataRoot: deps.dataRoot
    })
  }

  deps.onLog?.(LIBRARY_SCOPE, `[扫描] ${trimmed}`, 'dim')

  const { envelope } = await invokeLibraryService('library.scan', { folder: trimmed }, deps)

  if (!envelope.ok || !envelope.result) {
    reportLibraryFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      error: libraryErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  const videos: LibraryVideoItem[] = []
  for (const item of asArray(data.videos)) {
    const video = parseVideoItem(item)
    if (!video) {
      return failureNoDto(envelope, deps, 'library 服务返回的 videos 不符合契约（path/name/size/durationSec/thumbPath/thumbExists）。')
    }
    videos.push(video)
  }
  if (!isNonNegativeInt(data.count) || typeof data.totalBytes !== 'number' || !Number.isFinite(data.totalBytes)) {
    return failureNoDto(envelope, deps, 'library 服务返回的 count / totalBytes 不符合契约。')
  }

  deps.onLog?.(LIBRARY_SCOPE, `[完成] 扫描到 ${videos.length} 个视频`, 'ok')
  return {
    ok: true,
    status: 'ok',
    error: null,
    result: { videos, count: videos.length, totalBytes: data.totalBytes }
  }
}

/* ------------------------------------------------------------------ *
 * library.thumbs
 * ------------------------------------------------------------------ */

export async function libraryThumbs(
  paths: string[],
  deps: LibraryAdapterDeps = {}
): Promise<LibraryThumbsResult> {
  const clean = Array.isArray(paths) ? paths.map((p) => (p || '').trim()).filter(Boolean) : []
  if (clean.length === 0) {
    return {
      ok: false,
      status: 'failed',
      error: {
        code: 'invalid-request',
        message: '缩略图请求缺少视频路径。',
        detail: null,
        retryable: false
      }
    }
  }

  // 原生引擎：进程内直调（Round13）。
  if (resolveLibraryEngine(deps) === 'native') {
    return runLibraryThumbs(clean, {
      onLog: deps.onLog,
      onProgress: deps.onProgress,
      ffmpeg: deps.ffmpeg,
      ffprobe: deps.ffprobe,
      dataRoot: deps.dataRoot
    })
  }

  deps.onLog?.(LIBRARY_SCOPE, `[缩略图] ${clean.length} 个条目`, 'dim')

  const { envelope } = await invokeLibraryService('library.thumbs', { paths: clean }, deps)

  if (!envelope.ok || !envelope.result) {
    reportLibraryFailure(envelope, deps)
    return {
      ok: false,
      status: envelope.status === 'timeout' ? 'timeout' : 'failed',
      error: libraryErrorFromEnvelope(envelope.error)
    }
  }

  const data = envelope.result
  const items: LibraryThumbItem[] = []
  for (const item of asArray(data.items)) {
    const rec = asRecord(item)
    if (!rec || typeof rec.path !== 'string' || typeof rec.thumbPath !== 'string') {
      return failureNoDto(envelope, deps, 'library 服务返回的 items 不符合契约（path / thumbPath）。')
    }
    if (typeof rec.ok !== 'boolean') {
      return failureNoDto(envelope, deps, 'library 服务返回的 items 不符合契约（ok 布尔）。')
    }
    const ok = rec.ok === true
    items.push({
      path: rec.path,
      thumbPath: rec.thumbPath,
      ok,
      error: typeof rec.error === 'string' ? rec.error : null,
      dataUrl: ok ? readThumbDataUrl(rec.thumbPath) : null
    })
  }

  deps.onLog?.(LIBRARY_SCOPE, `[完成] 缩略图 ${items.filter((i) => i.ok).length}/${items.length}`, 'ok')
  return {
    ok: true,
    status: 'ok',
    error: null,
    result: { items }
  }
}

/** 坏 result 的统一出口：不返回 DTO，只报 internal 失败。 */
function failureNoDto(
  envelope: LibraryEnvelope,
  deps: LibraryAdapterDeps,
  message: string
): { ok: false; status: 'failed' | 'timeout'; error: LibraryServiceError } {
  reportLibraryFailure(
    { ...envelope, error: { code: 'internal', message, detail: null, retryable: false } },
    deps
  )
  return {
    ok: false,
    status: envelope.status === 'timeout' ? 'timeout' : 'failed',
    error: { code: 'internal', message, detail: null, retryable: false }
  }
}

/** 供日志与诊断使用：当前 scope 常量。 */
export const LIBRARY_LOG_SCOPE: LogScope = LIBRARY_SCOPE
