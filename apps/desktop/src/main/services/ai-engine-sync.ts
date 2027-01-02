/**
 * AI 配置单向下发：桌面原生设置 → Python 引擎（旧 AI 配置 + 字幕引擎 LLM 槽）。
 *
 * 背景：
 * - 设置页只写 `<程序目录>/userData/settings.json`（唯一真源）；
 * - Python 的 VideoCaptioner 翻译、媒体证据、语言识别等旧路径仍读引擎侧
 *   旧 AI 配置与 `engine/data/VideoCaptioner/settings.json`；
 * - 不同步就会出现界面显示阿里云、引擎仍拿旧端点 + 新密钥撞 401。
 *
 * 桥不自己拼配置文件：走引擎写入口 `agent_cli.py settings patch`，由
 * `features/_settings_service.py` → `ai_save_config` 一并完成
 * 「写引擎 AI 配置 + 写入凭据 + 注入字幕引擎 OpenAI 兼容槽」。
 */
import { createPythonCliRunner, resolvePythonCliConfig, type PythonCliRunner } from './python-cli'
import type { StoredAi } from './settings-store'

export interface AiEngineSyncOptions {
  env?: NodeJS.ProcessEnv
  /** 设置页「清除密钥」：显式删掉引擎凭据里的 api_key。 */
  clearSecret?: boolean
  /** 测试注入：替换真实子进程执行器（不启动 Python）。 */
  runner?: PythonCliRunner
  /** 单次调用超时；设置补丁要惰性加载引擎，默认放到 30s。 */
  timeoutMs?: number
}

export interface AiEngineSyncResult {
  ok: boolean
  /** 本次是否真的下发了补丁。 */
  changed: boolean
  skipped?: 'unconfigured-ai'
  detail?: string
  /** 失败原因（已脱敏，不含密钥）。 */
  error?: string
}

const DEFAULT_TIMEOUT_MS = 30_000

/** 桌面 AI 段 → 设置服务字段（键名对齐 `_settings_service.AI_TO_PY`）。 */
export function buildEngineAiPatch(
  ai: StoredAi,
  options: { clearSecret?: boolean } = {}
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    enabled: ai.enabled === true,
    baseUrl: text(ai.baseUrl),
    textModel: text(ai.textModel),
    visionModel: text(ai.visionModel)
  }
  const secret = text(ai.secret)
  if (secret) patch.secret = secret
  if (options.clearSecret === true) patch.clearSecret = true
  return patch
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function redact(value: string, secret: unknown): string {
  const raw = text(secret)
  if (!raw || raw.length < 4) return value
  return value.split(raw).join('***')
}

function engineLabel(patch: Record<string, unknown>): string {
  return `全局 AI${patch.textModel ? `（${String(patch.textModel)}）` : ''}`
}

/** 下发 AI 段；失败不抛出，由调用方决定提示还是继续。 */
export async function syncAiToEngine(
  ai: StoredAi,
  options: AiEngineSyncOptions = {}
): Promise<AiEngineSyncResult> {
  const env = options.env ?? process.env
  const patch = buildEngineAiPatch(ai, { clearSecret: options.clearSecret })

  if (!patch.baseUrl || !patch.textModel) {
    return {
      ok: true,
      changed: false,
      skipped: 'unconfigured-ai',
      detail: 'AI 接口地址或文本模型为空，未下发。'
    }
  }

  let runner = options.runner
  if (!runner) {
    let config
    try {
      config = resolvePythonCliConfig(env)
    } catch (error) {
      return { ok: false, changed: false, error: redact(errorMessage(error), patch.secret) }
    }
    runner = createPythonCliRunner({ ...config, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS })
  }

  let outcome
  try {
    outcome = await runner({
      args: ['settings', 'patch', '--stdin', '--json'],
      stdin: JSON.stringify({ ai: patch }),
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      redact: (value) => redact(value, patch.secret)
    })
  } catch (error) {
    return { ok: false, changed: false, error: redact(errorMessage(error), patch.secret) }
  }

  const envelope = parseEnvelope(outcome.stdout)
  if (!envelope) {
    const detail = outcome.stderr.trim() || `退出码 ${outcome.code ?? '未知'}`
    return {
      ok: false,
      changed: false,
      error: redact(`引擎未返回可解析结果（${truncate(detail)}）`, patch.secret)
    }
  }
  if (envelope.ok !== true) {
    const error = envelope.error as { message?: unknown; code?: unknown } | undefined
    const message = `${text(error?.message) || '引擎拒绝了 AI 补丁'}${text(error?.code) ? `（${text(error?.code)}）` : ''}`
    return { ok: false, changed: false, error: redact(message, patch.secret) }
  }

  const changedFields = Array.isArray(envelope.changed) ? envelope.changed.length : 0
  return {
    ok: true,
    changed: true,
    detail: `全局 AI → ${engineLabel(patch)}${changedFields ? `；引擎字段 ${changedFields} 项` : ''}`
  }
}

function parseEnvelope(stdout: string): Record<string, unknown> | null {
  const raw = stdout.trim()
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as unknown
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    const lines = raw.split(/\r?\n/).filter((line) => line.trim().startsWith('{'))
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const value = JSON.parse(lines[i]) as unknown
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          return value as Record<string, unknown>
        }
      } catch {
        /* 继续往前找 */
      }
    }
    return null
  }
}

function truncate(value: string, max = 200): string {
  return value.length > max ? value.slice(0, max) + '…' : value
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
