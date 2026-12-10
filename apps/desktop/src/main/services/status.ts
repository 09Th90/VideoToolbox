// @version 4.22.5

/**
 * 状态服务：Python `status --json` → IPC 类型化快照（status:get）。
 *
 * 设计约束：
 * 1. 只读：不写配置文件、不发真实 AI 请求（绝不追加 --ping）；
 * 2. 复用 python-cli 的统一调用器与根目录自动发现，不新建 Python 调用器；
 * 3. 功能可用性探针口径固定为 `find_spec`——Python registry.probe 只查
 *    模块在位性，不 import、不联网，DTO 里显式标注 `probe: 'find_spec'`；
 * 4. runner 可注入：单元测试用假 runner，不启动真实 Python / AI / ASR。
 */
import {
  DEFAULT_PYTHON_TIMEOUT_MS,
  PythonCliError,
  createPythonCliRunner,
  parseJsonOutput,
  resolvePythonCliConfig,
  type PythonCliConfig,
  type PythonCliErrorKind,
  type PythonCliRunner
} from './python-cli'
import type {
  PythonServiceErrorCode,
  StatusAiInfo,
  StatusAsrInfo,
  StatusFeatureInfo,
  StatusGetResult,
  StatusSnapshot,
  StatusToolInfo
} from '../../shared/types'

/** 功能可用性探针口径：Python registry.probe 默认 find_spec（零副作用）。 */
export const STATUS_PROBE = 'find_spec' as const

const MAX_ERROR_CHARS = 400

/** 只读 Python 服务的可注入依赖：测试传 fake runner / fake config。 */
export interface PythonReadDeps {
  readonly runner?: PythonCliRunner
  readonly config?: PythonCliConfig
  readonly timeoutMs?: number
}

export interface PythonFailure {
  ok: false
  code: PythonServiceErrorCode
  error: string
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function truncateError(text: string): string {
  const value = String(text || '').trim()
  return value.length > MAX_ERROR_CHARS ? value.slice(0, MAX_ERROR_CHARS) + '…' : value
}

/** Python 失败信封的 error 可能是对象 {code,message,field?}，也可能是旧字符串。 */
export function payloadMessage(payload: Record<string, unknown>, fallback: string): string {
  const error = payload.error
  if (isRecord(error)) {
    const message = typeof error.message === 'string' ? error.message.trim() : ''
    if (message) return truncateError(message)
    const code = typeof error.code === 'string' ? error.code.trim() : ''
    if (code) return truncateError(`Python 服务失败（${code}），未提供可读原因。`)
  } else if (typeof error === 'string' && error.trim()) {
    return truncateError(error)
  }

  for (const key of ['message', 'detail']) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim()) return truncateError(value)
  }
  return fallback
}

function stringField(source: Record<string, unknown>, key: string, fallback = ''): string {
  const value = source[key]
  return typeof value === 'string' ? value : fallback
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function toolInfo(value: unknown): StatusToolInfo {
  const detail = typeof value === 'string' ? value.trim() : ''
  // Python 用「缺失…」表示工具不在位；空串同样视为不可用。
  const available = detail.length > 0 && !detail.startsWith('缺失')
  return { detail, available }
}

function normalizeFeatures(raw: unknown): StatusFeatureInfo[] {
  if (!Array.isArray(raw)) return []
  const out: StatusFeatureInfo[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) continue
    out.push({
      id,
      title: typeof item.title === 'string' ? item.title : '',
      available: item.available === true,
      detail: typeof item.detail === 'string' ? item.detail : ''
    })
  }
  return out
}

function featuresError(raw: unknown): string | undefined {
  if (isRecord(raw) && typeof raw.error === 'string' && raw.error.trim()) {
    return truncateError(raw.error)
  }
  return undefined
}

function normalizeStatus(payload: Record<string, unknown>): StatusSnapshot {
  const aiRaw = isRecord(payload.ai) ? payload.ai : {}
  const asrRaw = isRecord(aiRaw.asr) ? aiRaw.asr : {}

  const asr: StatusAsrInfo = {
    mode: stringField(asrRaw, 'mode', ''),
    baseUrl: stringField(asrRaw, 'base_url', ''),
    model: stringField(asrRaw, 'model', ''),
    ready: asrRaw.ready === true
  }

  const ai: StatusAiInfo = {
    configured: aiRaw.configured === true,
    baseUrl: stringField(aiRaw, 'base_url', ''),
    model: stringField(aiRaw, 'model', ''),
    visionModel: stringField(aiRaw, 'vision_model', ''),
    asr
  }

  const snapshot: StatusSnapshot = {
    version: stringField(payload, 'version', ''),
    appRoot: stringField(payload, 'app_root', ''),
    dataRoot: stringField(payload, 'data_root', ''),
    dataDir: stringField(payload, 'data_dir', ''),
    python: stringField(payload, 'python', ''),
    toolsDir: stringField(payload, 'tools_dir', ''),
    toolsFiles: stringArray(payload.tools_files),
    ffmpeg: toolInfo(payload.ffmpeg),
    ffprobe: toolInfo(payload.ffprobe),
    ytDlp: toolInfo(payload.yt_dlp),
    deno: toolInfo(payload.deno),
    ai,
    features: normalizeFeatures(payload.features),
    probe: STATUS_PROBE
  }

  const featureError = featuresError(payload.features)
  if (featureError) snapshot.featuresError = featureError
  return snapshot
}

export function pythonFailureCode(kind: PythonCliErrorKind): PythonServiceErrorCode {
  switch (kind) {
    case 'not-configured':
    case 'missing-root':
      return 'python-not-configured'
    case 'missing-entry':
      return 'python-missing-entry'
    case 'spawn-failed':
      return 'python-spawn-failed'
    case 'timeout':
      return 'python-timeout'
    case 'non-zero-exit':
      return 'python-exit'
    case 'invalid-json':
      return 'python-bad-json'
    default:
      return 'unknown'
  }
}

/** 把 Python 调用异常收窄成可读失败信封；绝不伪报成功。 */
export function pythonFailureOf(error: unknown, label = 'Python 服务'): PythonFailure {
  if (error instanceof PythonCliError) {
    const detail = error.detail ? ' 详情：' + error.detail : ''
    return {
      ok: false,
      code: pythonFailureCode(error.kind),
      error: truncateError(error.message + detail)
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, code: 'unknown', error: truncateError(`${label}失败：${message}`) }
}

/**
 * 只读 Python CLI 的统一调用（status / info 共用）：
 * 固定 argv 数组、无 shell、无 stdin；只解析 stdout 的单个 JSON 对象。
 */
export async function callPythonJson(
  args: readonly string[],
  deps: PythonReadDeps = {},
  label = 'Python 服务'
): Promise<Record<string, unknown>> {
  const config = deps.config ?? (deps.runner ? undefined : resolvePythonCliConfig())
  const runner = deps.runner ?? (config ? createPythonCliRunner(config) : null)
  if (!runner) {
    throw new PythonCliError('not-configured', `未配置 ${label}：缺少 runner 或 Python 根目录。`)
  }

  const timeoutMs = deps.timeoutMs ?? config?.timeoutMs ?? DEFAULT_PYTHON_TIMEOUT_MS
  const outcome = await runner({ args, timeoutMs })

  if (outcome.timedOut) {
    throw new PythonCliError('timeout', `${label}超时（${timeoutMs} ms）。`, {
      detail: outcome.stderr
    })
  }

  const payload = parseJsonOutput(outcome.stdout)
  if (payload) {
    if (payload.ok === true && outcome.code !== 0) {
      throw new PythonCliError(
        'non-zero-exit',
        `${label}退出码 ${outcome.code}，与 ok=true 信封矛盾。`,
        { exitCode: outcome.code, detail: outcome.stderr }
      )
    }
    return payload
  }

  if (outcome.code !== 0) {
    throw new PythonCliError(
      'non-zero-exit',
      `${label}退出码 ${outcome.code === null ? '未知（进程被终止）' : outcome.code}。`,
      { exitCode: outcome.code, detail: outcome.stderr }
    )
  }
  throw new PythonCliError('invalid-json', `${label}未返回 JSON 对象（stdout 无法解析）。`)
}

/** 读取 Python 环境 / AI 配置自检（不追加 --ping，不发起任何真实请求）。 */
export async function getStatus(deps: PythonReadDeps = {}): Promise<StatusGetResult> {
  try {
    const payload = await callPythonJson(['status', '--json'], deps, 'Python 状态服务')
    if (payload.ok !== true) {
      return {
        ok: false,
        code: 'python-rejected',
        error: payloadMessage(payload, 'Python 状态服务返回 ok=false，未说明原因。')
      }
    }
    return { ok: true, status: normalizeStatus(payload) }
  } catch (error) {
    return pythonFailureOf(error, '状态服务')
  }
}
