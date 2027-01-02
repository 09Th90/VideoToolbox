/**
 * 基于当前设置（settings-store）的主进程 LLM 调用封装。
 *
 * 单一真源：AI 连接信息只从 settings.json 读取，不读取旧版 data/ai_config.json。
 * 实际请求复用既有 `calib_mcp_server.py --llm-chat` 桥（与字幕校准同一实现），
 * 通过环境变量把当前 baseUrl / model / key 注入子进程。
 *
 * 供「字幕发布总结」和流水线发布素材（经 pipeline:call 桥）共同使用。
 */
import type { LlmChatMessage } from '@vt/shared'
import { readCalibAiRoles, type CalibAiRole } from './calib-ai-config'
import { completeLlmChat, type CalibLlmOptions } from './calib-llm'
import { resolveCalibRuntime } from './calib-runtime'
import { discoverPythonRoot } from './python-runtime'
import { readSettingsStore, type StoredSettings } from './settings-store'

export interface SettingsAiRuntimeOptions {
  isPackaged: boolean
  appPath: string
  resourcesPath?: string
  cwd?: string
  env?: NodeJS.ProcessEnv
}

export interface SettingsAiRuntime {
  pythonRoot: string | null
  pythonExe: string
  pythonArgsPrefix: readonly string[]
  serverPath: string
}

export type SettingsAiErrorCode = 'ai-disabled' | 'ai-config' | 'ai-call-failed' | 'internal'

export interface SettingsAiBuildResult {
  ok: boolean
  options?: CalibLlmOptions
  role?: CalibAiRole
  code?: SettingsAiErrorCode
  error?: string
}

export interface SettingsAiChatResult {
  ok: boolean
  content?: string
  code?: SettingsAiErrorCode
  error?: string
}

export interface PipelineAiCallOutcome {
  ok: boolean
  result?: Record<string, unknown>
  error?: { code: string; message: string }
}

export interface PipelineAiDeps {
  complete?: typeof completeSettingsLlmChat
  status?: () => { enabled: boolean }
  readSettings?: () => StoredSettings
  env?: NodeJS.ProcessEnv
}

/** 解析主进程 AI 调用所需的 Python 路径（不依赖 Electron，测试可直接传选项）。 */
export function resolveSettingsAiRuntime(options: SettingsAiRuntimeOptions): SettingsAiRuntime {
  const env = options.env ?? process.env
  const runtime = resolveCalibRuntime({
    isPackaged: options.isPackaged,
    appPath: options.appPath,
    resourcesPath: options.resourcesPath,
    cwd: options.cwd,
    env
  })
  const pythonRoot = discoverPythonRoot({ appPath: options.appPath, env })
  return {
    pythonRoot,
    pythonExe: runtime.pythonExe,
    pythonArgsPrefix: runtime.pythonArgsPrefix,
    serverPath: runtime.serverPath
  }
}

/**
 * 构造走当前设置源的 LLM 选项。
 * `envOverrides` 仅用于关闭思考等调用级选项，不覆盖连接配置本身。
 */
export function buildSettingsAiOptions(
  runtime: SettingsAiRuntime,
  envOverrides: NodeJS.ProcessEnv = {},
  checked: ReturnType<typeof readCalibAiRoles> = readCalibAiRoles()
): SettingsAiBuildResult {
  const error = checked.error
  if (error) {
    return {
      ok: false,
      code: error.includes('关闭') ? 'ai-disabled' : 'ai-config',
      error
    }
  }
  const role = checked.roles.proposer
  if (!role) {
    return { ok: false, code: 'ai-config', error: '未配置可用的 AI 文本模型' }
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VT_CALIB_LLM_BASE_URL: role.baseUrl,
    VT_CALIB_LLM_MODEL: role.model,
    VT_CALIB_LLM_API_KEY: role.apiKey,
    ...envOverrides
  }
  const options: CalibLlmOptions = {
    pythonRoot: runtime.pythonRoot,
    pythonExe: runtime.pythonExe,
    pythonArgsPrefix: runtime.pythonArgsPrefix,
    serverPath: runtime.serverPath,
    env
  }
  return { ok: true, options, role }
}

export async function completeSettingsLlmChat(
  runtime: SettingsAiRuntime,
  messages: LlmChatMessage[],
  overrides: {
    maxTokens?: number
    temperature?: number
    timeoutMs?: number
    signal?: AbortSignal
    env?: NodeJS.ProcessEnv
  } = {}
): Promise<SettingsAiChatResult> {
  const built = buildSettingsAiOptions(runtime, overrides.env)
  if (!built.ok || !built.options) {
    return {
      ok: false,
      code: built.code ?? 'ai-config',
      error: built.error ?? 'AI 配置不可用'
    }
  }
  try {
    const content = await completeLlmChat(built.options, messages, {
      maxTokens: overrides.maxTokens,
      temperature: overrides.temperature,
      timeoutMs: overrides.timeoutMs,
      signal: overrides.signal
    })
    return { ok: true, content }
  } catch (error) {
    return {
      ok: false,
      code: 'ai-call-failed',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function fail(code: string, message: string): PipelineAiCallOutcome {
  return { ok: false, error: { code, message } }
}

function paramText(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  return typeof value === 'string' ? value : ''
}

export function pipelineAiStatus(deps: PipelineAiDeps = {}): PipelineAiCallOutcome {
  try {
    const enabled = deps.status
      ? deps.status().enabled
      : (deps.readSettings ?? readSettingsStore)().ai.enabled !== false
    return { ok: true, result: { enabled } }
  } catch (error) {
    return fail('internal', error instanceof Error ? error.message : String(error))
  }
}

export async function handlePipelineAiChat(
  rawParams: Record<string, unknown>,
  runtime: SettingsAiRuntime,
  deps: PipelineAiDeps = {}
): Promise<PipelineAiCallOutcome> {
  const prompt = paramText(rawParams, 'prompt')
  if (!prompt.trim()) return fail('invalid-request', '缺少 AI 提示词（prompt）。')
  const system = paramText(rawParams, 'system')
  const rawMax = Number(rawParams.maxTokens)
  const maxTokens = Number.isFinite(rawMax) && rawMax > 0 ? Math.max(512, Math.min(1048576, Math.trunc(rawMax))) : 8192
  const messages: LlmChatMessage[] = []
  if (system.trim()) messages.push({ role: 'system', content: system })
  messages.push({ role: 'user', content: prompt })

  let envOverrides: NodeJS.ProcessEnv = { ...(deps.env ?? {}) }
  const readSettings = deps.readSettings ?? readSettingsStore
  try {
    const stored = readSettings()
    envOverrides = {
      VT_CALIB_LLM_THINKING: stored.calib.thinking === false ? '0' : '1',
      ...(stored.calib.reasoningEffort
        ? { VT_CALIB_LLM_EFFORT: stored.calib.reasoningEffort }
        : {}),
      ...envOverrides
    }
  } catch {
    // 读取设置失败时仍交给 buildSettingsAiOptions 返回结构化配置错误
  }

  const complete = deps.complete ?? completeSettingsLlmChat
  let answer: SettingsAiChatResult
  try {
    answer = await complete(runtime, messages, {
      maxTokens,
      temperature: 0.2,
      timeoutMs: 300000,
      env: envOverrides
    })
  } catch (error) {
    return fail('internal', error instanceof Error ? error.message : String(error))
  }
  if (!answer.ok) {
    return fail(answer.code ?? 'ai-call-failed', answer.error ?? 'AI 调用失败')
  }
  return { ok: true, result: { content: answer.content ?? '' } }
}

/** 流水线反向调用桥的 AI 方法分发；非 AI 方法返回 null 由调用方继续分发。 */
export async function handlePipelineAiCall(
  method: string,
  params: Record<string, unknown>,
  runtime: SettingsAiRuntime,
  deps: PipelineAiDeps = {}
): Promise<PipelineAiCallOutcome | null> {
  if (method === 'ai.status') return pipelineAiStatus(deps)
  if (method === 'ai.chat') return handlePipelineAiChat(params ?? {}, runtime, deps)
  return null
}
