
/**
 * 模型能力共享表（ZCode 化改造 M1）：主进程发现服务 / 渲染层 / 测试共用同一张表。
 *
 * 口径：
 * - 端点 metadata 优先（/models 返回的 context_length / reasoning_efforts 等键）；
 * - 端点未给 metadata 时用本表启发兜底，并在 UI 明示 source=fallback，不假装端点识别；
 * - 思考强度档位以官方 API 文档能力表为准（见 packages/shared/src/model-effort.ts），
 *   设置页下拉按当前文本模型动态显示文档支持的档位，请求层按同一张表映射后真实下发。
 */
import { resolveModelEffortProfile } from '@vt/shared'

export {
  describeModelEffort,
  effortOptionsForModel,
  defaultEffortForModel,
  resolveEffortForModel,
  normalizeEffortForModel,
  resolveModelEffortProfile
} from '@vt/shared'

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

export const EFFORT_LABELS: Readonly<Record<EffortLevel, string>> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '极致'
}

export interface ModelCaps {
  contextTokens: number
  maxOutputTokens: number
  efforts: readonly EffortLevel[]
}

const ALL: readonly EffortLevel[] = EFFORT_LEVELS
const BASIC: readonly EffortLevel[] = ['low', 'medium', 'high']

/**
 * 启发兜底表（顺序匹配前缀，先命中先生效；端点 metadata 优先）。
 * contextTokens 取官方模型信息页公布的「上下文长度」最大值，maxOutputTokens 取「最大输出长度」，
 * 设置页自动匹配直接采用该最大输出（recommendOutputTokens 只钳到绝对上下限 [512, 1048576]）。
 * 2026-12-22 按阿里云百炼模型信息页补齐长上下文系列（deepseek-v4/v4.1 1M、glm-5.x 1M、
 * qwen3.6+/qwen4 1M）；旧版模型仍沿用原值。
 */
const FALLBACK_RULES: ReadonlyArray<{ prefix: string; caps: ModelCaps }> = [
  { prefix: 'deepseek-v4.1', caps: { contextTokens: 1_000_000, maxOutputTokens: 393_216, efforts: BASIC } },
  { prefix: 'deepseek-v4', caps: { contextTokens: 1_000_000, maxOutputTokens: 393_216, efforts: BASIC } },
  { prefix: 'deepseek', caps: { contextTokens: 128_000, maxOutputTokens: 32_768, efforts: BASIC } },
  { prefix: 'glm-5.4', caps: { contextTokens: 1_048_576, maxOutputTokens: 131_072, efforts: ALL } },
  { prefix: 'glm-5', caps: { contextTokens: 1_048_576, maxOutputTokens: 131_072, efforts: ALL } },
  { prefix: 'glm-4.7', caps: { contextTokens: 200_000, maxOutputTokens: 32_768, efforts: ALL } },
  { prefix: 'glm', caps: { contextTokens: 128_000, maxOutputTokens: 16_384, efforts: ALL } },
  { prefix: 'kimi', caps: { contextTokens: 256_000, maxOutputTokens: 32_768, efforts: BASIC } },
  { prefix: 'moonshot', caps: { contextTokens: 256_000, maxOutputTokens: 16_384, efforts: BASIC } },
  { prefix: 'minimax', caps: { contextTokens: 245_000, maxOutputTokens: 32_768, efforts: ALL } },
  { prefix: 'qwen4', caps: { contextTokens: 1_000_000, maxOutputTokens: 262_144, efforts: ALL } },
  { prefix: 'qwen3.8', caps: { contextTokens: 1_000_000, maxOutputTokens: 131_072, efforts: ALL } },
  { prefix: 'qwen3.7', caps: { contextTokens: 1_000_000, maxOutputTokens: 65_536, efforts: ALL } },
  { prefix: 'qwen3.6', caps: { contextTokens: 1_000_000, maxOutputTokens: 65_536, efforts: ALL } },
  { prefix: 'qwen', caps: { contextTokens: 128_000, maxOutputTokens: 32_768, efforts: ALL } },
  { prefix: 'hunyuan', caps: { contextTokens: 128_000, maxOutputTokens: 16_384, efforts: ALL } },
  { prefix: 'ernie', caps: { contextTokens: 128_000, maxOutputTokens: 16_384, efforts: ALL } },
  { prefix: 'doubao', caps: { contextTokens: 128_000, maxOutputTokens: 32_768, efforts: ALL } },
  { prefix: 'gpt', caps: { contextTokens: 128_000, maxOutputTokens: 16_384, efforts: ALL } },
  { prefix: 'o3', caps: { contextTokens: 200_000, maxOutputTokens: 32_768, efforts: BASIC } },
  { prefix: 'o4', caps: { contextTokens: 200_000, maxOutputTokens: 32_768, efforts: BASIC } }
]

export const DEFAULT_CAPS: ModelCaps = { contextTokens: 128_000, maxOutputTokens: 16_384, efforts: ALL }

export const CALIB_OUTPUT_MIN = 512
/** 单次输出上限的绝对上限（与 settings-v2 CALIB_TOKEN_RANGE.max、桥接/Python 侧 1048576 对齐）。 */
export const CALIB_OUTPUT_MAX = 1_048_576

/** 按模型能力取单次输出上限：端点 metadata 优先，其次兜底表 maxOutputTokens；只钳到绝对上下限。 */
export function recommendOutputTokens(model: string, endpointMaxOutput?: number): number {
  const raw =
    typeof endpointMaxOutput === 'number' && Number.isFinite(endpointMaxOutput) && endpointMaxOutput > 0
      ? endpointMaxOutput
      : fallbackCaps(model).maxOutputTokens
  return Math.max(CALIB_OUTPUT_MIN, Math.min(CALIB_OUTPUT_MAX, Math.round(raw)))
}

export interface OutputCapView {
  tokens: number
  source: 'endpoint' | 'fallback'
}

/** 自动输出上限（带来源）：同模型端点 metadata 优先，否则兜底表模型最大输出。 */
export function autoOutputCaps(model: string, endpointMaxOutput?: number): OutputCapView {
  const useEndpoint =
    typeof endpointMaxOutput === 'number' && Number.isFinite(endpointMaxOutput) && endpointMaxOutput > 0
  return {
    tokens: recommendOutputTokens(model, useEndpoint ? endpointMaxOutput : undefined),
    source: useEndpoint ? 'endpoint' : 'fallback'
  }
}

export interface DiscoveredCapsView {
  model: string
  source: 'endpoint' | 'fallback'
  models?: ReadonlyArray<{ id: string; maxOutputTokens?: number }>
}

/**
 * 端点发现快照里当前模型的输出上限：同模型且 source=endpoint 才信；
 * source=fallback 的旧快照只是旧兜底表的派生值，不参与解析（按当前兜底表实时取）。
 */
export function endpointOutputCapOf(
  discovered: DiscoveredCapsView | null | undefined,
  model: string
): number | undefined {
  if (!discovered || discovered.source !== 'endpoint' || discovered.model !== model) return undefined
  const matched = (discovered.models ?? []).find((item) => item.id === model)
  const value = matched?.maxOutputTokens
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export function fallbackCaps(model: string): ModelCaps {
  const id = (model || '').trim().toLowerCase()
  const efforts = resolveModelEffortProfile(id).efforts
  for (const rule of FALLBACK_RULES) {
    if (id.startsWith(rule.prefix)) return { ...rule.caps, efforts }
  }
  return { ...DEFAULT_CAPS, efforts }
}

/** 端点不可达 / 无列表时的候选模型（供下拉兜底，明示 fallback）。 */
const FALLBACK_MODEL_RULES: ReadonlyArray<{ prefix: string; ids: readonly string[] }> = [
  { prefix: 'deepseek', ids: ['deepseek-chat', 'deepseek-reasoner'] },
  { prefix: 'glm', ids: ['glm-4.7', 'glm-4.7-flash', 'glm-4.6'] },
  { prefix: 'kimi', ids: ['kimi-k2-0905-preview', 'moonshot-v1-128k'] },
  { prefix: 'moonshot', ids: ['moonshot-v1-128k', 'moonshot-v1-32k'] },
  { prefix: 'minimax', ids: ['MiniMax-M2', 'MiniMax-Text-01'] },
  { prefix: 'qwen', ids: ['qwen-plus', 'qwen-max', 'qwen-turbo'] },
  { prefix: 'hunyuan', ids: ['hunyuan-turbos-latest', 'hunyuan-standard'] },
  { prefix: 'ernie', ids: ['ernie-4.5-turbo-128k', 'ernie-x1-turbo-32k'] },
  { prefix: 'doubao', ids: ['doubao-seed-1-6-250615', 'doubao-1-5-pro-32k'] },
  { prefix: 'gpt', ids: ['gpt-4o', 'gpt-4o-mini'] }
]

export function fallbackModelIds(model: string): string[] {
  const id = (model || '').trim().toLowerCase()
  for (const rule of FALLBACK_MODEL_RULES) {
    if (id.startsWith(rule.prefix)) return [...rule.ids]
  }
  return model.trim() ? [model.trim()] : []
}

/** 把任意 metadata 数组收窄为五档子集（去重 + 规范顺序）；非法输入给空数组。 */
export function normalizeEfforts(value: unknown): EffortLevel[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<EffortLevel>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const key = item.trim().toLowerCase() as EffortLevel
    if ((EFFORT_LEVELS as readonly string[]).includes(key)) seen.add(key)
  }
  return EFFORT_LEVELS.filter((level) => seen.has(level))
}

export interface ParsedModelEntry {
  id: string
  contextWindow?: number
  maxOutputTokens?: number
  efforts?: EffortLevel[]
}

const CONTEXT_KEYS = [
  'context_length',
  'context_window',
  'max_context_length',
  'max_context_tokens',
  'input_token_limit'
] as const
const OUTPUT_KEYS = [
  'max_output_tokens',
  'max_completion_tokens',
  'max_tokens',
  'output_token_limit',
  'max_out_tokens'
] as const
const EFFORT_KEYS = [
  'reasoning_efforts',
  'supported_efforts',
  'thinking_levels',
  'reasoning_effort_levels'
] as const

/** 解析 /models 单条目：id 必需；context / output / efforts 缺省表示端点未反馈该维度。 */
export function parseModelEntry(raw: unknown): ParsedModelEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const entry = raw as Record<string, unknown>
  const id =
    typeof entry.id === 'string' && entry.id.trim()
      ? entry.id.trim()
      : typeof entry.model === 'string' && entry.model.trim()
        ? entry.model.trim()
        : typeof entry.name === 'string' && entry.name.trim()
          ? entry.name.trim()
          : ''
  if (!id) return null
  const parsed: ParsedModelEntry = { id }
  for (const key of CONTEXT_KEYS) {
    const value = entry[key]
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
      parsed.contextWindow = value
      break
    }
  }
  for (const key of OUTPUT_KEYS) {
    const value = entry[key]
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
      parsed.maxOutputTokens = value
      break
    }
  }
  for (const key of EFFORT_KEYS) {
    const efforts = normalizeEfforts(entry[key])
    if (efforts.length) {
      parsed.efforts = efforts
      break
    }
  }
  return parsed
}

export interface ProviderPreset {
  id: string
  label: string
  endpoints: readonly string[]
}

/** 提供商默认模型：当前文本模型为空时给下拉兜底候选（不自动写回）。 */
export const PROVIDER_DEFAULT_MODEL: Readonly<Record<string, string>> = {
  deepseek: 'deepseek-chat',
  bigmodel: 'glm-4.7-flash',
  kimi: 'kimi-k2-0905-preview',
  volcano: 'doubao-seed-1-6-250615',
  bailian: 'qwen-plus',
  minimax: 'MiniMax-M2',
  hunyuan: 'hunyuan-turbos-latest',
  qianfan: 'ernie-4.5-turbo-128k',
  xiaomi: 'mimo-v2.6-pro',
  stepfun: 'step-5',
  xfyun: 'astron-code-latest',
  openai: 'gpt-4o',
  custom: ''
}

/** 提供商预设（对齐 ZCode 模型设置列表）；custom 无预设端点。 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', endpoints: ['https://api.deepseek.com', 'https://api.deepseek.com/v1'] },
  {
    id: 'bigmodel',
    label: 'Z.ai · BigModel',
    endpoints: [
      'https://open.bigmodel.cn/api/paas/v4',
      'https://open.bigmodel.cn/api/coding/paas/v4',
      'https://api.z.ai/api/coding/paas/v4'
    ]
  },
  {
    id: 'kimi',
    label: 'Kimi · Moonshot',
    endpoints: ['https://api.moonshot.cn/v1', 'https://api.kimi.com/coding/v1']
  },
  {
    id: 'volcano',
    label: '火山引擎 · 方舟',
    endpoints: ['https://ark.cn-beijing.volces.com/api/v3', 'https://ark.cn-beijing.volces.com/api/coding/v3']
  },
  {
    id: 'bailian',
    label: '阿里云百炼',
    endpoints: [
      'https://dashscope.aliyuncs.com/compatible-mode/v1',
      'https://coding.dashscope.aliyuncs.com/v1',
      'https://coding-intl.dashscope.aliyuncs.com/v1',
      'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
    ]
  },
  { id: 'minimax', label: 'MiniMax', endpoints: ['https://api.minimaxi.com/v1', 'https://api.minimax.cn/v1'] },
  {
    id: 'hunyuan',
    label: '腾讯云 TokenHub',
    endpoints: [
      'https://api.hunyuan.cloud.tencent.com/v1',
      'https://tokenhub.tencentmaas.com/plan/v3',
      'https://tokenhub-intl.tencentcloudmaas.com/plan/v3',
      'https://api.lkeap.cloud.tencent.com/plan/v3',
      'https://api.lkeap.cloud.tencent.com/coding/v3'
    ]
  },
  {
    id: 'qianfan',
    label: '百度千帆',
    endpoints: ['https://qianfan.baidubce.com/v2', 'https://qianfan.baidubce.com/v2/coding']
  },
  {
    id: 'xiaomi',
    label: '小米 MiMo Token Plan',
    endpoints: [
      'https://api.xiaomimimo.com/v1',
      'https://token-plan-cn.xiaomimimo.com/v1',
      'https://token-plan-sgp.xiaomimimo.com/v1',
      'https://token-plan-ams.xiaomimimo.com/v1'
    ]
  },
  {
    id: 'stepfun',
    label: '阶跃星辰 Step Plan',
    endpoints: [
      'https://api.stepfun.com/v1',
      'https://api.stepfun.com/step_plan/v1',
      'https://api.stepfun.ai/step_plan/v1'
    ]
  },
  {
    id: 'xfyun',
    label: '讯飞星辰 Coding Plan',
    endpoints: ['https://maas-coding-api.cn-huabei-1.xf-yun.com/v2']
  },
  { id: 'openai', label: 'OpenAI', endpoints: ['https://api.openai.com/v1'] },
  { id: 'custom', label: '自定义', endpoints: [] }
]

/** 由 baseUrl 反推提供商（端点精确匹配优先，其次主机名启发）；未知归 custom。 */
export function providerForBaseUrl(baseUrl: string): string {
  const url = (baseUrl || '').trim().replace(/\/+$/, '')
  if (!url) return 'custom'
  for (const preset of PROVIDER_PRESETS) {
    if (preset.endpoints.some((endpoint) => endpoint.replace(/\/+$/, '') === url)) return preset.id
  }
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return 'custom'
  }
  if (host.includes('deepseek')) return 'deepseek'
  if (host.includes('bigmodel') || host.includes('z.ai')) return 'bigmodel'
  if (host.includes('moonshot') || host.includes('kimi')) return 'kimi'
  if (host.includes('volces') || host.includes('bytepluses')) return 'volcano'
  if (host.includes('dashscope') || host.includes('aliyuncs')) return 'bailian'
  if (host.includes('minimax')) return 'minimax'
  if (host.includes('hunyuan') || host.includes('tencentmaas') || host.includes('tencentcloudmaas') || host.includes('lkeap')) return 'hunyuan'
  if (host.includes('baidubce')) return 'qianfan'
  if (host.includes('xiaomimimo')) return 'xiaomi'
  if (host.includes('stepfun')) return 'stepfun'
  if (host.includes('xf-yun')) return 'xfyun'
  if (host.includes('openai')) return 'openai'
  return 'custom'
}