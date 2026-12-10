// @version 4.22.5

/**
 * ASR 配置单向下发：桌面原生设置 → Python 引擎（转录真正读的那份）。
 *
 * 为什么需要这一层：
 * - W1.3 起设置页 / 字幕页的「云端 / 本地」只写 `<程序目录>/userData/settings.json`，
 *   而 Python 引擎转录时读的是它自己数据根下的 AI 配置（`apply_asr_to_engine`
 *   → `tools/ai_client.py::asr_config`）。两份真源不桥接，就会出现「界面选云端、
 *   实际跑本地」——2026-12-03 复现的 `asr.mode=service` vs `asr_mode=local`。
 * - 桥不自己拼配置文件：走引擎自己的写入口 `agent_cli.py settings patch`（
 *   `features/_settings_service.py` → `ai_save_config`），由它一并完成
 *   「写引擎 AI 配置 + 密钥进凭据文件 + 注入引擎转录配置」，
 *   桌面侧因此不需要知道引擎的凭据格式与只读属性。
 *
 * 边界：
 * - 只带 asr 段；引擎的 LLM / calib / 目录配置原样不动；
 * - 空值不下发：`localModel / localModelDir / secret` 为空表示「没改」，
 *   不会把引擎里已有的本地模型、旧密钥冲掉；
 * - 云端模式但没有密钥时整段跳过：不把一台跑本地模型的机器切成空凭据端点。
 */
import { createPythonCliRunner, resolvePythonCliConfig, type PythonCliRunner } from './python-cli'
import type { StoredAsr } from './settings-store'

export interface AsrEngineSyncOptions {
  env?: NodeJS.ProcessEnv
  /** 设置页「清除密钥」：显式删掉引擎凭据里的 asr_api_key。 */
  clearSecret?: boolean
  /** 测试注入：替换真实子进程执行器（不启动 Python）。 */
  runner?: PythonCliRunner
  /** 单次调用超时；设置补丁要惰性加载引擎，默认放到 30s。 */
  timeoutMs?: number
}

export interface AsrEngineSyncResult {
  ok: boolean
  /** 本次是否真的下发了补丁。 */
  changed: boolean
  /** 跳过原因；ok=true 但没下发时给出。 */
  skipped?: 'unconfigured-service'
  detail?: string
  /** 失败原因（已脱敏，不含密钥）。 */
  error?: string
}

const DEFAULT_TIMEOUT_MS = 30_000

/** 桌面 ASR 段 → 设置服务字段（键名对齐 `_settings_service.ASR_TO_PY`）。 */
export function buildEngineAsrPatch(asr: StoredAsr, options: { clearSecret?: boolean } = {}): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    mode: asr.mode === 'local' ? 'local' : 'service',
    baseUrl: text(asr.baseUrl),
    model: text(asr.model),
    prompt: text(asr.prompt),
    protocol: text(asr.protocol) || 'auto',
    language: text(asr.language),
    diarize: asr.diarize === true,
    separate: asr.separate === true
  }
  // 空值 = 没选，交给引擎保留自己的取值（显式传空串会清掉引擎里的本地模型/旧密钥）。
  const localModel = text(asr.localModel)
  if (localModel) patch.localModel = localModel
  const localModelDir = text(asr.localModelDir)
  if (localModelDir) patch.localModelDir = localModelDir
  const secret = text(asr.secret)
  if (secret) patch.secret = secret
  if (options.clearSecret === true) patch.clearSecret = true
  return patch
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function engineLabel(patch: Record<string, unknown>): string {
  return patch.mode === 'local'
    ? `本地 faster-whisper${patch.localModel ? `（${String(patch.localModel)}）` : ''}`
    : `自有 ASR 服务${patch.model ? `（${String(patch.model)}）` : ''}`
}

/**
 * 下发 ASR 段。失败不抛出：调用方（设置保存 / 转录启动）按返回值决定提示还是继续。
 */
export async function syncAsrToEngine(
  asr: StoredAsr,
  options: AsrEngineSyncOptions = {}
): Promise<AsrEngineSyncResult> {
  const env = options.env ?? process.env
  const patch = buildEngineAsrPatch(asr, { clearSecret: options.clearSecret })

  if (patch.mode === 'service' && !patch.baseUrl) {
    return { ok: true, changed: false, skipped: 'unconfigured-service', detail: '云端模式未填写接口地址，未下发。' }
  }
  if (patch.mode === 'service' && patch.secret === undefined && options.clearSecret !== true) {
    return {
      ok: true,
      changed: false,
      skipped: 'unconfigured-service',
      detail: '云端模式没有密钥，保留引擎原有 ASR 配置。'
    }
  }

  let runner = options.runner
  if (!runner) {
    let config
    try {
      config = resolvePythonCliConfig(env)
    } catch (error) {
      return { ok: false, changed: false, error: errorMessage(error) }
    }
    runner = createPythonCliRunner({ ...config, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS })
  }

  let outcome
  try {
    outcome = await runner({
      args: ['settings', 'patch', '--stdin', '--json'],
      stdin: JSON.stringify({ asr: patch }),
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    })
  } catch (error) {
    return { ok: false, changed: false, error: errorMessage(error) }
  }

  const envelope = parseEnvelope(outcome.stdout)
  if (!envelope) {
    const detail = outcome.stderr.trim() || `退出码 ${outcome.code ?? '未知'}`
    return { ok: false, changed: false, error: `引擎未返回可解析结果（${truncate(detail)}）` }
  }
  if (envelope.ok !== true) {
    const error = envelope.error as { message?: unknown; code?: unknown } | undefined
    return {
      ok: false,
      changed: false,
      error: `${text(error?.message) || '引擎拒绝了 ASR 补丁'}${text(error?.code) ? `（${text(error?.code)}）` : ''}`
    }
  }

  const changedFields = Array.isArray(envelope.changed) ? envelope.changed.length : 0
  return {
    ok: true,
    changed: true,
    detail: `转录模型 → ${engineLabel(patch)}${changedFields ? `；引擎字段 ${changedFields} 项` : ''}`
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
    // `--json` 只允许一行信封；万一被日志污染，取最后一个 JSON 行兜底。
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
