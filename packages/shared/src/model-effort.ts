/**
 * 模型思考强度（reasoning_effort）官方文档能力表。
 *
 * 口径：
 * - 只收录官方 API 文档明确写出的档位与兼容映射；
 * - 推荐给用户的是「实际生效档位」（别名合并后不重复展示，例如 Qwen3.8 的 high/max 都落到 xhigh）；
 * - 请求层拿到旧值/越界值时按文档映射到该模型真实接受的值，绝不再把所有高档位压成 high 或静默丢掉；
 * - 文档未收录的模型不伪造档位（efforts 为空），UI 如实提示并停止下发 reasoning_effort。
 */

export const MODEL_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ModelEffortLevel = (typeof MODEL_EFFORT_LEVELS)[number]

export const MODEL_EFFORT_LABELS: Readonly<Record<ModelEffortLevel, string>> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '极致'
}

export type ModelEffortMap = Readonly<Record<ModelEffortLevel, string>>

export interface ModelEffortProfile {
  id: string
  /** 面向设置页的文档系列名。 */
  label: string
  /** 是否已按官方 API 文档核实；false 表示未收录，不下发 reasoning_effort。 */
  documented: boolean
  /** 实际可选的生效档位（已去掉仅作别名的取值，按低→高排序）。 */
  efforts: readonly ModelEffortLevel[]
  /** 文档默认值；无默认或默认关闭思考时为 undefined。 */
  defaultEffort?: ModelEffortLevel
  /** 五档 canonical 值到该模型实际 reasoning_effort 合法值的映射（含兼容别名）。 */
  effortMap?: ModelEffortMap
  /** 官方文档来源。 */
  sourceUrls: readonly string[]
  /** 文档口径说明（如别名合并、限制条件）。 */
  note: string
}

export interface ModelEffortOption {
  value: ModelEffortLevel
  label: string
  /** 实际写入请求体的 reasoning_effort 值。 */
  apiValue: string
}

export type EffortProvider =
  | 'bailian'
  | 'tokenplan'
  | 'codingplan'
  | 'volc'
  | 'tencent'
  | 'qianfan'
  | 'xiaomi'
  | 'zhipu'
  | 'kimi'
  | 'stepfun'
  | 'xfyun'
  | 'deepseek'
  | 'minimax'

interface ProfileInput {
  id: string
  label: string
  efforts: readonly ModelEffortLevel[]
  defaultEffort?: ModelEffortLevel
  /** 只写与 canonical 不同的映射；未写时：可选项原样映射，不可选项按 fallback 处理。 */
  effortMap?: Partial<ModelEffortMap>
  sourceUrls: readonly string[]
  note: string
  /** 未显式映射的 canonical 档位回落到哪个实际档位（缺省取 defaultEffort 或最高档）。 */
  fallbackEffort?: ModelEffortLevel
  provider?: EffortProvider
}

function normalizeModelId(model: string | undefined): string {
  const raw = String(model ?? '').trim().toLowerCase()
  if (!raw) return ''
  // 去掉供应方前缀（ZHIPU/GLM-5.4、MiniMax/MiniMax-M4、moonshot/kimi-k3 等）。
  const slash = raw.lastIndexOf('/')
  const bare = slash >= 0 ? raw.slice(slash + 1) : raw
  // 火山方舟/部分平台的 API 模型 ID 用连字符表示小版本（glm-5-4-261123、deepseek-v4-1-flash-261214、
  // doubao-seed-2-1-pro），与模型展示名（glm-5.4、deepseek-v4.1-flash、doubao-seed-2.1）统一成点号匹配。
  return bare.replace(/(\d)-(\d)/g, '$1.$2')
}

function makeProfile(input: ProfileInput): ModelEffortProfile {
  const available = input.efforts
  const fallback = input.fallbackEffort ?? input.defaultEffort ?? available[available.length - 1]
  const map = {} as Record<ModelEffortLevel, string>
  for (const level of MODEL_EFFORT_LEVELS) {
    const explicit = input.effortMap?.[level]
    if (explicit) {
      map[level] = explicit
      continue
    }
    if ((available as readonly string[]).includes(level)) {
      map[level] = level
      continue
    }
    map[level] = fallback ?? ''
  }
  return {
    id: input.id,
    label: input.label,
    documented: true,
    efforts: input.efforts,
    defaultEffort: input.defaultEffort,
    effortMap: map,
    sourceUrls: input.sourceUrls,
    note: input.note
  }
}

const SOURCE = {
  deepseek:
    'https://help.aliyun.com/zh/model-studio/deepseek-api',
  deepseekDirect:
    'https://api-docs.deepseek.com/guides/thinking_mode/',
  qwenOpenAi:
    'https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions',
  glmZhipu:
    'https://docs.bigmodel.cn/cn/guide/start/concept-param',
  glmZai:
    'https://docs.z.ai/guides/capabilities/thinking.md',
  kimi:
    'https://platform.kimi.ai/docs/api/chat',
  minimax:
    'https://help.aliyun.com/zh/model-studio/minimax-api-by-minimax',
  doubaoThinking:
    'https://docs.volcengine.com/docs/ark/context-management?lang=zh',
  doubaoCaps:
    'https://ark.volcengine.com/region:cn-beijing/docs/model-parameter-support',
  openaiReasoning:
    'https://developers.openai.com/zh-Hans/api/docs/guides/reasoning?api-mode=responses',
  hunyuan:
    'https://cloud.tencent.com/document/product/1823/132252',
  tokenPlanFaq:
    'https://help.aliyun.com/zh/model-studio/token-plan-faq',
  tokenPlanCodex:
    'https://docs.bailian.console.aliyun.com/en/model-studio/codex',
  codingPlan:
    'https://help.aliyun.com/zh/model-studio/coding-plan-faq',
  volcDeepThinking:
    'https://ark.volcengine.com/region:cn-beijing/docs/deep-thinking',
  volcCodingPlan:
    'https://ark.volcengine.com/region:cn-beijing/docs/coding-plan-enterprise-ai-codex',
  tencentTokenPlan:
    'https://cloud.tencent.com/document/product/1823/132252',
  tencentTokenPlanClaudeCode:
    'https://cloud.tencent.com/document/product/1823/131208',
  tencentCodingPlan:
    'https://cloud.tencent.com/document/product/1823/130786',
  qianfanCodingPlan:
    'https://cloud.baidu.com/doc/qianfan/s/0mn2mnemj',
  zhipuCodingPlan:
    'https://docs.bigmodel.cn/cn/coding-plan/quick-start',
  kimiCodingPlan:
    'https://platform.kimi.ai/docs/guide/kimi-for-coding',
  xiaomiTokenPlan:
    'https://mimo.mi.com/docs/llm/token-plan',
  xiaomiOpenAiApi:
    'https://mimo.mi.com/docs/zh-CN/api/chat/openai-api',
  stepPlanReasoning:
    'https://platform.stepfun.com/docs/zh/step-plan/integrations/reasoning-api',
  stepPlanOverview:
    'https://platform.stepfun.com/docs/zh/step-plan/overview',
  xfyunCodingPlan:
    'https://www.xfyun.cn/doc/spark/CodingPlan.html'
} as const

const BAILIAN_HINTS = ['dashscope', 'maas.aliyuncs.com', 'aliyuncs.com']

function isBailianBaseUrl(baseUrl: string | undefined): boolean {
  const url = String(baseUrl ?? '').trim().toLowerCase()
  return Boolean(url) && BAILIAN_HINTS.some((hint) => url.includes(hint))
}

/** Token Plan 专属端点：token-plan.<region>.maas.aliyuncs.com（与百炼按量/业务空间端点区分）。 */
function isTokenPlanBaseUrl(baseUrl: string | undefined): boolean {
  const url = String(baseUrl ?? '').trim().toLowerCase()
  return Boolean(url) && /(^|[./])token-plan[./]/.test(url)
}

export interface EffortEndpointContext {
  /** 当前 baseUrl 命中的平台/套餐专属规则标识（按优先级排序）。 */
  providers: readonly EffortProvider[]
  /** 给设置页说明用的套餐/端点识别名称。 */
  planLabel?: string
}

/**
 * 识别各云平台/模型厂商的专属套餐端点（参考各家官方接入文档）：
 * - 阿里云百炼 Token Plan / Coding Plan
 * - 火山方舟 API / Coding Plan
 * - 腾讯云 TokenHub / Token Plan / Coding Plan
 * - 百度千帆 / Coding Plan
 * - 小米 MiMo Token Plan
 * - 智谱 GLM Coding Plan
 * - Kimi Coding Plan
 * - 阶跃星辰 Step Plan
 * - 讯飞星辰 Coding Plan
 * - DeepSeek 官方、MiniMax 开放平台（M Plan 与按量共用端点）
 */
export function detectEffortEndpoint(baseUrl: string | undefined): EffortEndpointContext {
  const url = String(baseUrl ?? '').trim().toLowerCase()
  if (!url) return { providers: [] }
  const providers: EffortProvider[] = []
  let planLabel: string | undefined

  if (isTokenPlanBaseUrl(url)) {
    providers.push('tokenplan', 'bailian')
    planLabel = '阿里云百炼 Token Plan'
  } else if (/coding(-intl)?\.dashscope\.aliyuncs\.com/.test(url)) {
    providers.push('codingplan', 'bailian')
    planLabel = '阿里云百炼 Coding Plan'
  } else if (isBailianBaseUrl(url)) {
    providers.push('bailian')
    planLabel = '阿里云百炼'
  }

  if (/(volces\.com|bytepluses\.com|volcengineapi\.com)/.test(url)) {
    providers.push('volc')
    planLabel = /\/api\/coding(\/|$)/.test(url) ? '火山方舟 Coding Plan' : '火山方舟'
  }
  if (/(tencentmaas\.com|tencentcloudmaas\.com|lkeap\.cloud\.tencent\.com)/.test(url)) {
    providers.push('tencent')
    if (/\/plan(\/|$)/.test(url)) {
      planLabel = '腾讯云 Token Plan'
    } else if (/\/coding(\/|$)/.test(url)) {
      planLabel = '腾讯云 Coding Plan'
    } else {
      planLabel = '腾讯云 TokenHub'
    }
  }
  if (/qianfan\.baidubce\.com/.test(url)) {
    providers.push('qianfan')
    planLabel = /\/coding(\/|$)/.test(url) ? '百度千帆 Coding Plan' : '百度千帆'
  }
  if (/xiaomimimo\.com/.test(url)) {
    providers.push('xiaomi')
    planLabel = /token-plan/.test(url) ? '小米 MiMo Token Plan' : '小米 MiMo'
  }
  if (/(bigmodel\.cn|z\.ai)/.test(url)) {
    providers.push('zhipu')
    planLabel = /\/api\/coding\//.test(url) ? '智谱 GLM Coding Plan' : '智谱开放平台'
  }
  if (/(api\.kimi\.(com|ai)|platform\.moonshot\.cn)/.test(url)) {
    providers.push('kimi')
    planLabel = /\/coding\//.test(url) ? 'Kimi Coding Plan' : 'Kimi 开放平台'
  }
  if (/(stepfun\.(com|ai))/.test(url)) {
    providers.push('stepfun')
    planLabel = /\/step_plan\//.test(url) ? '阶跃星辰 Step Plan' : '阶跃星辰'
  }
  if (/xf-yun\.com/.test(url)) {
    providers.push('xfyun')
    planLabel = /maas-coding-api/.test(url) ? '讯飞星辰 Coding Plan' : '讯飞星辰 MaaS'
  }
  if (/api\.deepseek\.com/.test(url)) {
    providers.push('deepseek')
    planLabel = 'DeepSeek 官方 API'
  }
  if (/(minimax\.(cn|io)|minimaxi\.com)/.test(url)) {
    providers.push('minimax')
    planLabel = 'MiniMax 开放平台（M Plan 同端点）'
  }
  return { providers, planLabel }
}

interface EffortRule {
  provider?: EffortProvider
  match: (id: string) => boolean
  profile: ModelEffortProfile
}

const RULES: readonly EffortRule[] = [
  // ── DeepSeek（阿里云百炼 DeepSeek API 调用参考，2026-12-17）────────────────
  {
    provider: 'deepseek',
    match: (id) => id.startsWith('deepseek'),
    profile: makeProfile({
      id: 'deepseek-official',
      label: 'DeepSeek 官方 API',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
      sourceUrls: [SOURCE.deepseekDirect],
      note: 'DeepSeek 官方思考模式文档：Chat Completions reasoning_effort 实际档位 low/high/max，默认 high；minimal→low，medium/xhigh→high，ultra→max。'
    })
  },
  {
    match: (id) => id.startsWith('deepseek-v4.1-flash'),
    profile: makeProfile({
      id: 'deepseek-v4.1-flash',
      label: 'DeepSeek-V4.1-Flash',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
      sourceUrls: [SOURCE.deepseek, SOURCE.qwenOpenAi],
      note: '默认开启思考，默认 high；low 仅 V4.1-Flash 系列支持；medium/xhigh 兼容映射为 high。'
    })
  },
  {
    match: (id) =>
      id.startsWith('deepseek-v4-flash') ||
      id.startsWith('deepseek-v4-pro-0813') ||
      id.startsWith('deepseek-v4-pro-ga'),
    profile: makeProfile({
      id: 'deepseek-v4-flash-0731',
      label: 'DeepSeek-V4-Flash-0731 / Pro-0813',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
      sourceUrls: [SOURCE.deepseek, SOURCE.qwenOpenAi],
      note: '默认开启思考，默认 high；支持 low/high/max；medium/xhigh 兼容映射为 high。'
    })
  },
  {
    match: (id) => id.startsWith('deepseek-v4-pro'),
    profile: makeProfile({
      id: 'deepseek-v4-pro',
      label: 'DeepSeek-V4-Pro',
      efforts: ['high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'high', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.deepseek, SOURCE.qwenOpenAi],
      note: '默认开启思考，默认 high；仅支持 high/max；low/medium 兼容映射为 high，xhigh 兼容映射为 max。'
    })
  },
  {
    match: (id) => id.startsWith('deepseek-flash'),
    profile: makeProfile({
      id: 'deepseek-flash',
      label: 'DeepSeek-Flash',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
      sourceUrls: [SOURCE.deepseekDirect],
      note: 'DeepSeek 官方 Chat Completions 文档：reasoning_effort 支持 low/high/max，默认 high；medium/xhigh 按 high 下发。'
    })
  },
  // ── Token Plan 个人版/团队版（2026-12-23 官方文档 + 真实端点探测）────────────
  {
    provider: 'tokenplan',
    match: (id) => id === 'auto',
    profile: makeProfile({
      id: 'tokenplan-auto',
      label: 'Token Plan Auto',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      sourceUrls: [SOURCE.tokenPlanFaq, SOURCE.tokenPlanCodex],
      note: 'Token Plan 自动路由模型：目录标注四档 low/medium/high/xhigh、默认 medium；实测五档均可接受，max 映射为 xhigh 后下发。'
    })
  },
  {
    provider: 'tokenplan',
    match: (id) => id === 'decision-model',
    profile: {
      id: 'tokenplan-decision-model',
      label: 'Token Plan 决策模型',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.tokenPlanFaq],
      note: 'Token Plan 决策模型不接受 reasoning_effort（实测五档均返回 400 invalid_parameter_error），因此不下发该参数。'
    }
  },
  {
    provider: 'tokenplan',
    match: (id) => id.startsWith('qwen3.7-max') || id.startsWith('qwen3.7-plus'),
    profile: makeProfile({
      id: 'tokenplan-qwen3.7',
      label: 'Qwen3.7（Token Plan）',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      sourceUrls: [SOURCE.tokenPlanCodex],
      note: 'Token Plan 目录标注 Qwen3.7-Max/Plus 支持 low/medium/high/xhigh、默认 medium；实测 max 返回 400，自动映射为 xhigh。'
    })
  },
  {
    provider: 'tokenplan',
    match: (id) => id.startsWith('qwen3.6-flash') || id.startsWith('qwen3.6-plus'),
    profile: makeProfile({
      id: 'tokenplan-qwen3.6',
      label: 'Qwen3.6（Token Plan）',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      sourceUrls: [SOURCE.tokenPlanCodex],
      note: 'Token Plan 上 Qwen3.6-Flash/Plus 与百炼按量口径不同：目录标注四档 low/medium/high/xhigh、默认 medium；实测 max 返回 400，自动映射为 xhigh。'
    })
  },
  // ── 通义千问 Qwen（百炼 OpenAI 兼容 Chat 文档，2026-12-23 抓取）─────────────
  {
    match: (id) => id.startsWith('qwen3.8-omni-flash') || id.startsWith('qwen3.8') || id.startsWith('qwen3.6-flash'),
    profile: makeProfile({
      id: 'qwen3.8',
      label: 'Qwen3.8',
      efforts: ['low', 'medium', 'xhigh'],
      defaultEffort: 'xhigh',
      effortMap: { low: 'low', medium: 'medium', high: 'xhigh', xhigh: 'xhigh', max: 'xhigh' },
      sourceUrls: [SOURCE.qwenOpenAi],
      note: '默认开启思考，默认 xhigh；实际档位 low/medium/xhigh；minimal→low，high/max→xhigh，none 关闭思考；不能与 thinking_budget 同时设置。'
    })
  },
  {
    match: (id) => id.startsWith('qwen4-') || id === 'qwen4',
    profile: makeProfile({
      id: 'qwen4',
      label: 'Qwen4',
      efforts: ['low', 'high', 'xhigh'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      sourceUrls: [SOURCE.qwenOpenAi],
      note: '默认 high；实际档位 low/high/xhigh；minimal/low→low，medium/high→high，xhigh/max→xhigh，none 关闭思考。'
    })
  },
  // 旧 Qwen 混合思考系列在官方 reasoning_effort 表里未列出（官方只给 thinking_budget）。
  {
    match: (id) =>
      id.startsWith('qwen3.7') ||
      id.startsWith('qwen3.6') ||
      id.startsWith('qwen3.5') ||
      id.startsWith('qwen3-') ||
      id.startsWith('qwen-plus') ||
      id.startsWith('qwen-max') ||
      id.startsWith('qwen-flash') ||
      id.startsWith('qwen-turbo') ||
      id.startsWith('qwen'),
    profile: {
      id: 'qwen-legacy',
      label: 'Qwen 旧系列',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.qwenOpenAi],
      note: '官方文档未把该系列列入 reasoning_effort 支持表（只提供 thinking_budget/enable_thinking）；因此不发送 reasoning_effort。'
    }
  },
  // ── GLM（智谱官方参数文档；百炼上 GLM-5/5.1 另有平台兼容表）─────────────────
  {
    match: (id) => id.startsWith('glm-5.4') || id.startsWith('glm-5.3'),
    profile: makeProfile({
      id: 'glm-5.4',
      label: 'GLM-5.4 / 5.3',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'max',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.glmZhipu, SOURCE.glmZai],
      note: '默认 max；官方仅接受 max/high/low，传入其他值会报错；本工具把 medium 映射为 high、xhigh 映射为 max 后再下发。'
    })
  },
  {
    match: (id) => id.startsWith('glm-5.2'),
    profile: makeProfile({
      id: 'glm-5.2',
      label: 'GLM-5.2',
      efforts: ['high', 'max'],
      defaultEffort: 'max',
      effortMap: { low: 'high', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.glmZhipu, SOURCE.glmZai],
      note: '默认 max；实际生效档位仅 high/max（low/medium 映射为 high，xhigh 映射为 max；实测端点接受五档但按该口径合并）；none/minimal 表示停止思考。'
    })
  },
  {
    provider: 'bailian',
    match: (id) => id.startsWith('glm-5.1') || id === 'glm-5' || id.startsWith('glm-5-turbo'),
    profile: makeProfile({
      id: 'glm-5-bailian',
      label: 'GLM-5 系列（百炼）',
      efforts: ['high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'high', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.qwenOpenAi],
      note: '百炼平台口径：默认 high，可选 high/max；low/medium 映射为 high，xhigh 映射为 max。'
    })
  },
  {
    match: (id) => id.startsWith('glm'),
    profile: {
      id: 'glm-legacy',
      label: 'GLM-5.2 以前版本',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.glmZhipu],
      note: '智谱官方说明 reasoning_effort 仅 GLM-5.2 及以上支持，因此旧型号不发送 reasoning_effort。'
    }
  },
  // ── Kimi / Moonshot ───────────────────────────────────────────────────────
  {
    provider: 'bailian',
    match: (id) => id === 'kimi-k3.1-pro' || id.startsWith('kimi-k3.1-pro-'),
    profile: makeProfile({
      id: 'kimi-k3.1-pro-bailian',
      label: 'Kimi K3.1 Pro（百炼/Token Plan）',
      efforts: ['low', 'medium', 'high', 'max'],
      defaultEffort: 'max',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.qwenOpenAi, SOURCE.kimi],
      note: '百炼/Token Plan 部署口径支持 low/medium/high/max、默认 max（Kimi 直营仅 low/high/max，由通用规则兜底）。'
    })
  },
  {
    match: (id) => id.startsWith('kimi-k3') || id.startsWith('kimi-k3.1'),
    profile: makeProfile({
      id: 'kimi-k3',
      label: 'Kimi K3 系列',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'max',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.kimi],
      note: 'K3 始终开启思考，默认 max；仅支持 low/high/max；不使用 thinking 参数。'
    })
  },
  {
    match: (id) => id.startsWith('kimi-k2.6') || id.startsWith('kimi-k2.7') || id.startsWith('kimi') || id.startsWith('moonshot'),
    profile: {
      id: 'kimi-k2',
      label: 'Kimi K2 / Moonshot 旧系列',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.kimi],
      note: '官方文档仅 Kimi K3 系列提供 reasoning_effort；K2.6/K2.7 使用 thinking.type 开关，不发送 reasoning_effort。'
    }
  },
  // ── MiniMax（百炼 MiniMax 文档 + MiniMax 官方文档）───────────────────────────
  {
    match: (id) =>
      id.startsWith('minimax-m2') || (id.startsWith('minimax-m3') && !id.startsWith('minimax-m3.1')),
    profile: {
      id: 'minimax-m2-m3',
      label: 'MiniMax M2 / M3',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.minimax],
      note: '官方文档说明 MiniMax-M2（含 M2.5）/M3 不支持 reasoning_effort，仅支持 thinking 开关；不发送该参数。'
    }
  },
  {
    match: (id) => id.startsWith('minimax-m4') || id.startsWith('minimax-m3.1'),
    profile: makeProfile({
      id: 'minimax-m4',
      label: 'MiniMax M4 / M3.1',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'max',
      sourceUrls: [SOURCE.minimax],
      note: '官方文档列出的 M4 / M3.1-Flash 档位为 low/medium/high/xhigh/max，默认 max；始终开启思考，none 会返回 400。'
    })
  },
  {
    match: (id) => id.startsWith('minimax'),
    profile: {
      id: 'minimax-legacy',
      label: 'MiniMax 旧系列',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.minimax],
      note: '官方文档未把该系列列入 reasoning_effort 支持表；不发送该参数。'
    }
  },
  // ── 火山方舟 Doubao ───────────────────────────────────────────────────────
  {
    provider: 'volc',
    match: (id) => id === 'ark-code-latest' || id === 'auto' || id === 'auto-code',
    profile: {
      id: 'volc-coding-router',
      label: '火山方舟 Coding Plan 路由模型',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.volcCodingPlan],
      note: 'ark-code-latest 的底层模型由 Coding Plan 控制台动态切换，官方文档未给出固定思考档位；不自动下发 reasoning_effort，需要时可在下方手动填入自定义值。'
    }
  },
  {
    provider: 'volc',
    match: (id) => id.startsWith('kimi-k3.1-pro'),
    profile: makeProfile({
      id: 'volc-kimi-k3.1-pro',
      label: 'Kimi K3.1 Pro（火山方舟）',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'max',
      effortMap: { low: 'low', medium: 'low', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.volcDeepThinking],
      note: '火山方舟文档：默认 max；实际档位 low/high/max，medium 映射为 low，xhigh/max 映射为 max。'
    })
  },
  {
    provider: 'volc',
    match: (id) => id.startsWith('deepseek-v4-pro-ga') || id.startsWith('deepseek-v4-flash-ga'),
    profile: makeProfile({
      id: 'volc-deepseek-ga',
      label: 'DeepSeek V4 GA（火山方舟）',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'low', high: 'high', xhigh: 'high', max: 'max' },
      sourceUrls: [SOURCE.volcDeepThinking],
      note: '火山方舟文档：deepseek-v4-pro-ga-260813 / deepseek-v4-flash-ga-260731 默认 high，medium 映射为 low，xhigh 映射为 high。'
    })
  },
  {
    match: (id) => id.startsWith('doubao-seed-evolving') || id.startsWith('doubao-seed-2.2') || id.startsWith('coze-2.2'),
    profile: makeProfile({
      id: 'doubao-seed-2-2',
      label: 'Doubao Seed 2.2 / Evolving',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.volcDeepThinking, SOURCE.doubaoCaps],
      note: '默认 high；minimal 关闭思考，medium 映射为 high，xhigh/ultra 映射为模型最高档（本工具统一映射为 max）。'
    })
  },
  {
    match: (id) => id.startsWith('doubao-seed-2.1') || id.startsWith('doubao-seed-1.6'),
    profile: makeProfile({
      id: 'doubao-seed-2-1',
      label: 'Doubao Seed 2.1 / 1.6',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.doubaoCaps, SOURCE.doubaoThinking],
      note: '参数支持表列出 thinking 可开关、reasoning_effort 为 low/medium/high（默认 high）、minimal 关闭思考。'
    })
  },
  {
    match: (id) => id.startsWith('doubao-seed-2.0'),
    profile: makeProfile({
      id: 'doubao-seed-2-0',
      label: 'Doubao Seed 2.0',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.volcDeepThinking],
      note: '火山方舟深度思考文档：默认 medium，可调 low/medium/high；none 映射为 minimal 关闭思考，xhigh/max/ultra 映射为 high。'
    })
  },
  // ── OpenAI ────────────────────────────────────────────────────────────────
  {
    match: (id) => id === 'gpt-5.2-pro' || id.startsWith('gpt-5.2-pro-'),
    profile: makeProfile({
      id: 'gpt-5.2-pro',
      label: 'GPT-5.2 Pro',
      efforts: ['medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      effortMap: { low: 'medium', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      sourceUrls: [SOURCE.openaiReasoning],
      note: 'GPT-5.2 Pro 仅支持 medium/high/xhigh。'
    })
  },
  {
    match: (id) => id === 'gpt-5.2' || id.startsWith('gpt-5.2-'),
    profile: makeProfile({
      id: 'gpt-5.2',
      label: 'GPT-5.2',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      sourceUrls: [SOURCE.openaiReasoning],
      note: 'GPT-5.2 支持 none/low/medium/high/xhigh；max 不支持，映射为 xhigh。'
    })
  },
  {
    match: (id) => id === 'gpt-5.1' || id.startsWith('gpt-5.1-'),
    profile: makeProfile({
      id: 'gpt-5.1',
      label: 'GPT-5.1',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'low',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.openaiReasoning],
      note: 'GPT-5.1 支持 none/low/medium/high（默认 none）；本工具未提供 none 档，需要关闭思考时请关闭“思考模式”。'
    })
  },
  {
    match: (id) => id === 'gpt-5-pro' || id.startsWith('gpt-5-pro-'),
    profile: makeProfile({
      id: 'gpt-5-pro',
      label: 'GPT-5 Pro',
      efforts: ['high'],
      defaultEffort: 'high',
      effortMap: { low: 'high', medium: 'high', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.openaiReasoning],
      note: 'GPT-5 Pro 仅支持 high。'
    })
  },
  {
    match: (id) => id.startsWith('gpt-4') || id.startsWith('chatgpt-4'),
    profile: {
      id: 'gpt-4',
      label: 'GPT-4 系列',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.openaiReasoning],
      note: '非推理模型，不支持 reasoning_effort。'
    }
  },
  {
    match: (id) => id.startsWith('gpt-5') || id.startsWith('gpt-6') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4'),
    profile: makeProfile({
      id: 'openai-reasoning',
      label: 'OpenAI 推理模型',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.openaiReasoning],
      note: '较早推理模型支持 low/medium/high（默认 medium）；更高档位按 high 下发。'
    })
  },
  // ── 腾讯混元（TokenHub 调用指南：hy3/hy4 默认 high，深度思考文档列三档）─────
  {
    match: (id) => id.startsWith('hy3') || id.startsWith('hy4') || id.startsWith('hunyuan'),
    profile: makeProfile({
      id: 'hunyuan',
      label: '混元 Hy3 / Hy4',
      efforts: ['low', 'high'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.hunyuan],
      note: '混元 Hy3/Hy4 深度思考使用 low/high（no_think 表示不思考），默认 high。'
    })
  },
  // ── 各平台/厂商专属套餐（按官方套餐接入文档补充）──────────────────────────
  // 阿里云百炼 Coding Plan：套餐文档以 enable_thinking / thinking_budget 控制思考，
  // Qwen 系列在 Coding Plan 的 OpenAI 兼容口未提供 reasoning_effort 档位表。
  {
    provider: 'codingplan',
    match: (id) => id.startsWith('qwen'),
    profile: {
      id: 'aliyun-codingplan-qwen',
      label: 'Qwen（阿里云百炼 Coding Plan）',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.codingPlan, SOURCE.qwenOpenAi],
      note: '百炼 Coding Plan 文档使用 enable_thinking/thinking_budget 控制思考，未提供 reasoning_effort 档位表；不自动下发，如需可手动填写自定义值。'
    }
  },
  // 小米 MiMo Token Plan：专属地址 token-plan-*.xiaomimimo.com，但 Chat Completions 文档只提供 thinking.type；
  // Responses API 的 reasoning.effort 也暂不支持按档位调节（除 none 外均按开启推理处理）。
  {
    provider: 'xiaomi',
    match: (id) => id.startsWith('mimo') && id !== 'mimo-auto',
    profile: {
      id: 'xiaomi-mimo',
      label: '小米 MiMo（Token Plan）',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.xiaomiTokenPlan, SOURCE.xiaomiOpenAiApi],
      note: '小米 MiMo 文档：Chat Completions 用 thinking.type 控制思考，未提供 reasoning_effort；Responses 的 reasoning.effort 当前也不支持自定义调节档位（仅能开关思考）。需要透传时可在下方手动填写。'
    }
  },
  {
    provider: 'xiaomi',
    match: (id) => id === 'mimo-auto' || id === 'auto',
    profile: {
      id: 'xiaomi-mimo-auto',
      label: '小米 MiMo Token Plan Auto',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.xiaomiTokenPlan],
      note: 'Token Plan Auto 路由模型的底层模型由平台自动选择，无法静态映射 reasoning_effort；不自动下发。'
    }
  },
  // 腾讯云 TokenHub / Token Plan（官方文档“深度思考”模型支持表）
  {
    provider: 'tencent',
    match: (id) => id.startsWith('hy4') && !id.startsWith('hy4-preview'),
    profile: makeProfile({
      id: 'tencent-hy4',
      label: '腾讯混元 Hy4 / Hy4-Flash（Token Plan）',
      efforts: ['high'],
      defaultEffort: 'high',
      effortMap: { low: 'high', medium: 'high', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.tencentTokenPlan],
      note: 'TokenHub 深度思考文档：Hy4/Hy4-Flash 支持 high（默认 high），不支持更低档位；no_think 表示不思考。'
    })
  },
  {
    provider: 'tencent',
    match: (id) => id.startsWith('hy4-preview'),
    profile: {
      id: 'tencent-hy4-preview',
      label: '腾讯混元 Hy4-Preview（Token Plan）',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.tencentTokenPlanClaudeCode],
      note: '腾讯 Token Plan 文档未把 Hy4-Preview 列入 reasoning_effort 支持表；不自动下发。'
    }
  },
  {
    provider: 'tencent',
    match: (id) => id.startsWith('hy3'),
    profile: makeProfile({
      id: 'tencent-hy3',
      label: '腾讯混元 Hy3 / Hy3-Preview（Token Plan）',
      efforts: ['low', 'high'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.tencentTokenPlan],
      note: 'TokenHub 深度思考文档：Hy3/Hy3-Preview 支持 low/high（默认 high；文档未列更低或更高档位）；no_think 表示不思考。'
    })
  },
  {
    provider: 'tencent',
    match: (id) => id.startsWith('deepseek-v4-pro'),
    profile: makeProfile({
      id: 'tencent-deepseek-v4-pro',
      label: 'DeepSeek-V4-Pro（腾讯 Token Plan）',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
      sourceUrls: [SOURCE.tencentTokenPlan],
      note: 'TokenHub 深度思考文档：DeepSeek-V4-Pro 支持 low/high/max，默认 high；medium/xhigh 映射为 high。'
    })
  },
  {
    provider: 'tencent',
    match: (id) => id === 'tc-code-latest' || id === 'turbocode-latest',
    profile: {
      id: 'tencent-coding-router',
      label: '腾讯云 Coding Plan 路由模型',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.tencentCodingPlan],
      note: '腾讯云 Coding Plan 官方仅给出 tc-code-latest 自动路由模型，底层模型动态切换；不自动下发 reasoning_effort。'
    }
  },
  // 百度千帆 Coding Plan（专属 OpenAI 端点 /v2/coding）
  {
    provider: 'qianfan',
    match: (id) => id === 'qianfan-code-latest' || id === 'astron-code-latest' || id === 'auto',
    profile: {
      id: 'qianfan-coding-router',
      label: '百度千帆 Coding Plan 路由模型',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.qianfanCodingPlan],
      note: '千帆 Coding Plan 的 latest/auto 路由模型由控制台或平台自动切换底层模型，无法静态映射 reasoning_effort；不自动下发。'
    }
  },
  {
    provider: 'qianfan',
    match: (id) => id.startsWith('ernie'),
    profile: {
      id: 'qianfan-ernie',
      label: 'ERNIE（百度千帆 Coding Plan）',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.qianfanCodingPlan],
      note: '千帆 Coding Plan 接入文档未提供 ERNIE 的 reasoning_effort 档位表；不自动下发，需要时可在下方手动填写。'
    }
  },
  {
    provider: 'qianfan',
    match: (id) => id.startsWith('astron') || id.startsWith('qianfan'),
    profile: {
      id: 'qianfan-router',
      label: '百度千帆路由/套餐别名',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.qianfanCodingPlan],
      note: '千帆路由或套餐别名可能动态切换底层模型，无法静态确定 reasoning_effort；不自动下发。'
    }
  },
  // 阶跃星辰 Step Plan（专属 /step_plan/v1 端点）
  {
    provider: 'stepfun',
    match: (id) => id.startsWith('step-5-preview') || id.startsWith('step-3.7-flash'),
    profile: makeProfile({
      id: 'stepfun-three-level',
      label: 'Step-5-Preview / Step-3.7-Flash（Step Plan）',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.stepPlanReasoning],
      note: 'Step Plan 文档：该系列支持三档 low/medium/high；未设置时默认 max，本工具按最高支持档 high 展示并下发。'
    })
  },
  {
    provider: 'stepfun',
    match: (id) => id.startsWith('step-3.5-flash'),
    profile: makeProfile({
      id: 'stepfun-2-level',
      label: 'Step-3.5-Flash（Step Plan）',
      efforts: ['low', 'high'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'high' },
      sourceUrls: [SOURCE.stepPlanReasoning],
      note: 'Step Plan 文档：Step-3.5-Flash-2603 支持 low/high 两档；medium/xhigh/max 按最高档 high 下发。'
    })
  },
  {
    provider: 'stepfun',
    match: (id) => id === 'step-5' || id.startsWith('step-5-'),
    profile: makeProfile({
      id: 'stepfun-step-5',
      label: 'Step-5（Step Plan）',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'max',
      sourceUrls: [SOURCE.stepPlanReasoning],
      note: 'Step Plan 文档：Step-5 支持五档 low/medium/high/xhigh/max，默认 max。'
    })
  },
  {
    provider: 'stepfun',
    match: (id) => id.startsWith('step'),
    profile: {
      id: 'stepfun-legacy',
      label: 'Step Plan 旧/未列明模型',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.stepPlanOverview],
      note: 'Step Plan 文档未把该模型列入 reasoning_effort 档位表；不自动下发，需要时可在下方手动填写。'
    }
  },
  // 讯飞星辰 Coding Plan（专属 maas-coding-api 端点）
  {
    provider: 'xfyun',
    match: (id) => id === 'astron-code-latest' || id === 'auto',
    profile: {
      id: 'xfyun-coding-router',
      label: '讯飞星辰 Coding Plan 路由模型',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.xfyunCodingPlan],
      note: '讯飞 Coding Plan 的 astron-code-latest/auto 底层模型由控制台切换（1-3 分钟生效），无法静态映射 reasoning_effort；不自动下发。'
    }
  },
  {
    provider: 'xfyun',
    match: (id) => id === 'xopglm52',
    profile: makeProfile({
      id: 'xfyun-glm-5.2',
      label: 'GLM-5.2（讯飞 Coding Plan）',
      efforts: ['high', 'max'],
      defaultEffort: 'max',
      effortMap: { low: 'high', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.xfyunCodingPlan, SOURCE.glmZhipu],
      note: '讯飞 Coding Plan 模型列表含 GLM-5.2；按 GLM-5.2 官方档位映射：实际档位 high/max、默认 max，low/medium→high，xhigh→max。'
    })
  },
  {
    provider: 'xfyun',
    match: (id) => id === 'xopglm51' || id === 'xopglm5',
    profile: makeProfile({
      id: 'xfyun-glm-5',
      label: 'GLM-5.1 / GLM-5（讯飞 Coding Plan）',
      efforts: ['high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'high', medium: 'high', high: 'high', xhigh: 'max', max: 'max' },
      sourceUrls: [SOURCE.xfyunCodingPlan, SOURCE.qwenOpenAi],
      note: '讯飞 Coding Plan 模型列表含 GLM-5.1/GLM-5；按百炼平台 GLM-5 兼容表映射：高/极致两档，默认 high，low/medium→high，xhigh→max。'
    })
  },
  {
    provider: 'xfyun',
    match: (id) => id === 'xopdeepseekv4pro' || id === 'xopdeepseekv4flash',
    profile: makeProfile({
      id: 'xfyun-deepseek-v4',
      label: 'DeepSeek-V4 Pro / Flash（讯飞 Coding Plan）',
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
      effortMap: { low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'max' },
      sourceUrls: [SOURCE.xfyunCodingPlan, SOURCE.deepseekDirect],
      note: '讯飞 Coding Plan 提供 DeepSeek-V4 Pro/Flash；按 DeepSeek 官方/腾讯 Token Plan 档位映射为 low/high/max，默认 high。'
    })
  },
  {
    provider: 'xfyun',
    match: (id) =>
      id === 'xopdeepseekv32' ||
      id.startsWith('xopkimi') ||
      id === 'xminimaxm25' ||
      id === 'xopqwen35397b' ||
      id.startsWith('xsparkx2'),
    profile: {
      id: 'xfyun-no-effort',
      label: '讯飞 Coding Plan 无档位模型',
      documented: true,
      efforts: [],
      sourceUrls: [SOURCE.xfyunCodingPlan, SOURCE.kimi, SOURCE.minimax],
      note: '讯飞 Coding Plan 文档未为 Spark X2 / DeepSeek-V3.2 / Kimi K2.x / MiniMax-M2.5 / Qwen3.5 提供 reasoning_effort 档位（各模型官方文档也仅提供 thinking 开关或 thinking_budget）；不自动下发。'
    }
  }
]

const UNKNOWN_PROFILE: ModelEffortProfile = {
  id: 'unknown',
  label: '未收录模型',
  documented: false,
  efforts: [],
  sourceUrls: [],
  note: '尚未收录该模型的官方 API 档位文档；为避免发送不支持的参数，当前不自动下发 reasoning_effort。'
}

/** 兼容旧代码/端点 metadata：规范化到五档子集。 */
export function normalizeModelEffortValue(value: unknown): ModelEffortLevel | undefined {
  const key = String(value ?? '').trim().toLowerCase() as ModelEffortLevel
  return (MODEL_EFFORT_LEVELS as readonly string[]).includes(key) ? key : undefined
}

/** 按当前模型与端点（含各平台专属 Plan 端点）解析思考档位能力。 */
export function resolveModelEffortProfile(
  model: string | undefined,
  baseUrl?: string
): ModelEffortProfile {
  const id = normalizeModelId(model)
  if (!id) return UNKNOWN_PROFILE
  const endpoint = detectEffortEndpoint(baseUrl)
  // 平台/套餐专属规则优先级：按已识别端点的 providers 顺序，再回落到通用官方规则。
  for (const provider of endpoint.providers) {
    for (const rule of RULES) {
      if (rule.provider === provider && rule.match(id)) return rule.profile
    }
  }
  for (const rule of RULES) {
    if (!rule.provider && rule.match(id)) return rule.profile
  }
  return UNKNOWN_PROFILE
}

/** 设置页下拉选项：只列当前模型文档支持的实际生效档位。 */
export function effortOptionsForModel(
  model: string | undefined,
  baseUrl?: string
): ModelEffortOption[] {
  const profile = resolveModelEffortProfile(model, baseUrl)
  return profile.efforts.map((level) => ({
    value: level,
    label: MODEL_EFFORT_LABELS[level],
    apiValue: profile.effortMap?.[level] ?? level
  }))
}

/** 当前模型的默认/回退档位（用于切换模型后修正不支持的旧值）。 */
export function defaultEffortForModel(
  model: string | undefined,
  baseUrl?: string
): ModelEffortLevel | undefined {
  const profile = resolveModelEffortProfile(model, baseUrl)
  if (!profile.efforts.length) return undefined
  const preferred = profile.defaultEffort
  if (preferred && (profile.efforts as readonly string[]).includes(preferred)) return preferred
  return profile.efforts.includes('high') ? 'high' : profile.efforts[0]
}

/**
 * 把 canonical/旧存储档位映射成当前模型真实接受的 reasoning_effort 值。
 * 返回 undefined 表示当前模型文档未提供档位，应停止下发该参数。
 */
export function resolveEffortForModel(
  model: string | undefined,
  effort: string | undefined,
  baseUrl?: string
): string | undefined {
  const profile = resolveModelEffortProfile(model, baseUrl)
  if (!profile.efforts.length) return undefined
  const key = normalizeModelEffortValue(effort)
  if (!key) return profile.defaultEffort ?? undefined
  const mapped = profile.effortMap?.[key]
  if (mapped && (profile.efforts as readonly string[]).includes(mapped)) return mapped
  return profile.defaultEffort
}

/** 切换模型后把当前 UI 选中值收窄到该模型文档支持的档位。 */
export function normalizeEffortForModel(
  model: string | undefined,
  effort: string | undefined,
  baseUrl?: string
): ModelEffortLevel | undefined {
  const resolved = resolveEffortForModel(model, effort, baseUrl)
  return normalizeModelEffortValue(resolved)
}

/**
 * 请求最终发送的 reasoning_effort：
 * - 设置页「思考强度」下拉底部自定义项填入的值非空时原样下发（不经过文档档位映射，适用于文档未覆盖或自建网关）；
 * - 留空时使用当前模型/Plan 端点的官方档位表映射结果。
 */
export function resolveRequestedEffort(
  model: string | undefined,
  effort: string | undefined,
  baseUrl?: string,
  customEffort?: string
): string | undefined {
  const custom = String(customEffort ?? '').trim()
  if (custom) return custom
  return resolveEffortForModel(model, effort, baseUrl)
}

/** 设置页说明：随当前模型文档/Plan 端点变化的可选档位、默认值与来源说明。 */
export function describeModelEffort(
  model: string | undefined,
  baseUrl?: string,
  customEffort?: string
): string {
  const profile = resolveModelEffortProfile(model, baseUrl)
  const endpoint = detectEffortEndpoint(baseUrl)
  const modelLabel = String(model ?? '').trim() || '当前模型'
  const planPrefix = endpoint.planLabel ? `【${endpoint.planLabel}】` : ''
  const custom = String(customEffort ?? '').trim()
  const customNote = custom
    ? `已填写自定义思考强度「${custom}」，将原样作为 reasoning_effort 下发（优先于下拉档位与文档映射）；清空下拉底部的自定义输入即恢复所选档位。`
    : '若当前模型文档提供特殊值或未收录，可在下拉底部「自定义」中直接填写并原样下发。'
  if (!profile.efforts.length) {
    if (!profile.documented && endpoint.planLabel) {
      return `${modelLabel}：${planPrefix}当前套餐/端点的模型目录未内置该模型的思考档位。${customNote}`
    }
    return `${modelLabel}：${planPrefix}${profile.note} ${customNote}`
  }
  const levels = profile.efforts
    .map((level) => `${MODEL_EFFORT_LABELS[level]}(${profile.effortMap?.[level] ?? level})`)
    .join(' / ')
  const defaultLabel = profile.defaultEffort
    ? `${MODEL_EFFORT_LABELS[profile.defaultEffort]}(${profile.defaultEffort})`
    : '未指定'
  return `${modelLabel}：${planPrefix}可选 ${levels}；文档默认 ${defaultLabel}。${profile.note} ${customNote}`
}