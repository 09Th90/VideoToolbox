
import { resolveRequestedEffort } from '@vt/shared'
import {
  CALIB_OUTPUT_MAX,
  endpointOutputCapOf,
  fallbackCaps,
  recommendOutputTokens
} from '../../shared/ai-model-caps'
import { getConfig } from './config'
import { readSettingsStore } from './settings-store'

/**
 * v3 W3/W7：Main 服务端读取 AI 配置（单源 = 原生 settings-store，不读 Python 侧配置文件）。
 *
 * 密钥只走 Main → Host 的 RPC params，Host 内存持有；
 * 渲染层与日志永远拿不到密钥（settings IPC「只写不读」口径不变）。
 * 环境变量 VT_CALIB_LLM_* 仅作 CI/门禁覆盖口，生产缺省走设置页保存值。
 */

export interface CalibAiConfigOptions {
  env?: NodeJS.ProcessEnv
  /** 仅测试注入：覆盖 config.json 里 calibAdvanced.maxTokens 的手动值（0=自动）。 */
  manualMaxTokens?: number
  /** 仅测试注入：覆盖 config.json 里 calibAdvanced.customReasoningEffort。 */
  customReasoningEffort?: string
}

/** 读取设置页「自定义思考强度值」（TS config calibAdvanced.customReasoningEffort）。 */
export function readCustomReasoningEffort(): string {
  try {
    const raw = getConfig().calibAdvanced?.customReasoningEffort
    return typeof raw === 'string' ? raw.trim() : ''
  } catch {
    return ''
  }
}

export interface CalibAiRole {
  baseUrl: string
  apiKey: string
  model: string
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  thinking?: boolean
  reasoningEffort?: string
}

export interface CalibAiRolesResult {
  roles: Record<string, CalibAiRole>
  error?: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

export function readCalibAiRoles(options: CalibAiConfigOptions = {}): CalibAiRolesResult {
  const env = options.env ?? process.env
  const ai = readSettingsStore().ai
  if (ai.enabled === false) {
    return { roles: {}, error: 'AI 已在设置中关闭，CalibAgent 需要启用 AI 才能执行' }
  }
  let baseUrl = text(env.VT_CALIB_LLM_BASE_URL) || text(ai.baseUrl)
  const model = text(env.VT_CALIB_LLM_MODEL) || text(ai.textModel)
  const apiKey = text(env.VT_CALIB_LLM_API_KEY) || text(ai.secret)
  if (!baseUrl) return { roles: {}, error: '未找到 AI 接口地址：请在设置页填写并保存 AI 配置' }
  if (!model) return { roles: {}, error: '未找到 AI 模型：请在设置页选择文本模型' }
  if (!apiKey) return { roles: {}, error: '未找到 AI API Key：请在设置页填写并保存' }
  // 网关统一拼 /chat/completions；配置里已含后缀时剥离，避免双拼。
  baseUrl = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
  const temperature = Math.max(0, Math.min(1, Number(env.VT_CALIB_LLM_TEMPERATURE ?? 0.2) || 0))
  // 2026-12-22：按角色下发隐式思考开关（VT_CALIB_THINKING=0/1；缺省不发，沿用端点默认）。
  // 兼容旧环境名 VT_CALIB_LLM_THINKING / VT_CALIB_LLM_EFFORT（此前 calibLlmEnv 写的是旧名，导致桌面设置不生效）。
  const thinkingRaw = (text(env.VT_CALIB_THINKING) || text(env.VT_CALIB_LLM_THINKING)).toLowerCase()
  const thinking = thinkingRaw === '0' || thinkingRaw === 'false' ? false : thinkingRaw === '1' || thinkingRaw === 'true' ? true : undefined
  const effortRaw = (text(env.VT_CALIB_REASONING_EFFORT) || text(env.VT_CALIB_LLM_EFFORT)).toLowerCase()
  const customReasoningEffort = options.customReasoningEffort ?? readCustomReasoningEffort()
  // 自定义值非空时原样下发；否则按当前模型与平台 Plan 端点的官方档位表映射。
  const effortForModel = (targetModel: string): string | undefined =>
    resolveRequestedEffort(targetModel, effortRaw, baseUrl, customReasoningEffort)
  const reasoningEffort = effortForModel(model)
  const role: CalibAiRole = {
    baseUrl,
    apiKey,
    model,
    temperature,
    maxTokens: resolveCalibMaxOutputTokens(options),
    // 思考模型单块输出可达 20k+、并发时排队更久：默认 300s，上限 600s（网关另有 3 次网络/超时重试）。
    timeoutMs: clampInt(env.VT_CALIB_LLM_TIMEOUT_MS, 300000, 30000, 600000),
    ...(thinking === undefined ? {} : { thinking }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort })
  }
  // Phase 3B：预检抽取 / soft 裁断可用更小模型；未配置时直接回退主角色，不复制角色配置。
  const extractorModel = text(env.VT_CALIB_EXTRACTOR_MODEL)
  const adjudicatorModel = text(env.VT_CALIB_ADJUDICATOR_MODEL)
  const roles: Record<string, CalibAiRole> = { proposer: role }
  if (extractorModel) {
    roles.extractor = {
      ...role,
      model: extractorModel,
      temperature: 0,
      maxTokens: Math.min(role.maxTokens ?? CALIB_OUTPUT_MAX, 1200),
      // 实体初筛/抽词属于纯核查比对：默认关思考（VT_CALIB_EXTRACTOR_THINKING=1 可强制开启）。
      thinking: text(env.VT_CALIB_EXTRACTOR_THINKING) === '1',
      reasoningEffort: undefined
    }
  }
  if (adjudicatorModel) {
    const adjudicatorEffort = effortForModel(adjudicatorModel)
    roles.adjudicator = {
      ...role,
      model: adjudicatorModel,
      temperature: 0,
      maxTokens: Math.min(role.maxTokens ?? CALIB_OUTPUT_MAX, 4096),
      ...(adjudicatorEffort === undefined ? { reasoningEffort: undefined } : { reasoningEffort: adjudicatorEffort })
    }
  }
  return { roles }
}

/**
 * 单次输出上限解析（与「上下文窗口」同口径的自动匹配）：
 * 环境变量门禁覆盖（VT_CALIB_LLM_MAX_TOKENS）> 手动覆盖（calibAdvanced.maxTokens > 0）
 * > 自动 = 当前文本模型最大输出（同模型端点 metadata 优先，其次兜底表 maxOutputTokens）。
 */
export function resolveCalibMaxOutputTokens(options: CalibAiConfigOptions = {}): number {
  const env = options.env ?? process.env
  const envRaw = Number.parseInt(String(env.VT_CALIB_LLM_MAX_TOKENS ?? ''), 10)
  if (Number.isFinite(envRaw) && envRaw > 0) {
    return Math.max(512, Math.min(CALIB_OUTPUT_MAX, envRaw))
  }
  let manualRaw = options.manualMaxTokens
  if (manualRaw === undefined) {
    try {
      manualRaw = Number(getConfig().calibAdvanced?.maxTokens ?? 0)
    } catch {
      manualRaw = 0
    }
  }
  if (Number.isFinite(manualRaw) && (manualRaw as number) > 0) {
    return Math.max(512, Math.min(CALIB_OUTPUT_MAX, Math.round(manualRaw as number)))
  }
  const ai = readSettingsStore().ai
  const model = text(env.VT_CALIB_LLM_MODEL) || text(ai.textModel)
  return recommendOutputTokens(model, endpointOutputCapOf(ai.discovered, model))
}

/**
 * 上下文窗口自动识别（ZCode 化 M2）：手动覆盖 > 端点发现快照（同模型，source=endpoint）> 启发兜底表。
 * source=fallback 的旧快照只是兜底表的派生值，不参与解析（按当前兜底表实时取，避免旧值钉死）。
 * 只供 v3/Host 链路消费；v2 Python 引擎不读该值（flag 关逐字节不变铁律）。
 * env VT_CALIB_CONTEXT_TOKENS 仅作 CI/门禁覆盖口。
 */
export function readCalibContextTokens(options: CalibAiConfigOptions = {}): number {
  const env = options.env ?? process.env
  const override = clampInt(env.VT_CALIB_CONTEXT_TOKENS, 0, 0, 2_000_000)
  if (override > 0) return override
  const ai = readSettingsStore().ai
  if (ai.contextTokens > 0) return ai.contextTokens
  const model = text(env.VT_CALIB_LLM_MODEL) || text(ai.textModel)
  const discovered = ai.discovered
  if (
    discovered &&
    discovered.model === model &&
    discovered.source === 'endpoint' &&
    discovered.contextTokens > 0
  ) {
    return discovered.contextTokens
  }
  return fallbackCaps(model).contextTokens
}