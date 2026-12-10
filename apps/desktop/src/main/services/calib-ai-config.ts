// @version 4.22.5

import type { CalibHostAiRole } from '@vt/shared'
import { fallbackCaps } from '../../shared/ai-model-caps'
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
}

export interface CalibAiRolesResult {
  roles: Record<string, CalibHostAiRole>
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
  const role: CalibHostAiRole = {
    baseUrl,
    apiKey,
    model,
    temperature,
    maxTokens: clampInt(env.VT_CALIB_LLM_MAX_TOKENS, 32768, 512, 32768),
    timeoutMs: clampInt(env.VT_CALIB_LLM_TIMEOUT_MS, 180000, 30000, 300000)
  }
  // Phase 3B：预检抽取 / soft 裁断可用更小模型；未配置时直接回退主角色，不复制角色配置。
  const extractorModel = text(env.VT_CALIB_EXTRACTOR_MODEL)
  const adjudicatorModel = text(env.VT_CALIB_ADJUDICATOR_MODEL)
  const roles: Record<string, CalibHostAiRole> = { proposer: role }
  if (extractorModel) {
    roles.extractor = {
      ...role,
      model: extractorModel,
      temperature: 0,
      maxTokens: Math.min(role.maxTokens ?? 32768, 1200)
    }
  }
  if (adjudicatorModel) {
    roles.adjudicator = {
      ...role,
      model: adjudicatorModel,
      temperature: 0,
      maxTokens: Math.min(role.maxTokens ?? 32768, 4096)
    }
  }
  return { roles }
}

/**
 * 上下文窗口自动识别（ZCode 化 M2）：手动覆盖 > 发现快照（同模型）> 启发兜底表。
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
  if (discovered && discovered.model === model && discovered.contextTokens > 0) {
    return discovered.contextTokens
  }
  return fallbackCaps(model).contextTokens
}