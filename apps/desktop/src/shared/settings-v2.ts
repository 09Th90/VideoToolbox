
/**
 * 设置 v2 的新增分区（决策模型 / 下载 Cookie / 校准高级项 / 更新检查）的纯逻辑。
 *
 * 这些逻辑必须能在主进程（保存校验）与渲染层（表单联动、显示归一）共用，
 * 所以只放常量与纯函数，不引入 Electron / Node / DOM。
 * 行为口径对齐 Python：`vt_app/settings_page.py` 的 decision_collect_mode /
 * decision_enabled_of，`features/download/page.py` 的并发夹取，
 * `core/download/cookies.py` 的模式枚举。
 */

/** 决策模式：off 不在下拉里，由总闸表达。 */
export type DecisionMode = 'shadow' | 'assist' | 'auto'
export type DecisionModeValue = DecisionMode | 'off'

export const DECISION_MODES: readonly DecisionMode[] = ['shadow', 'assist', 'auto']

/** 决策区域端点白名单；空串 = 回落全局 AI 地址。 */
export const DECISION_ENDPOINTS = [
  '',
  'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
  'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1'
] as const

export type CookieMode = 'auto' | 'browser' | 'file' | 'guest'

export const COOKIE_MODES: readonly CookieMode[] = ['auto', 'browser', 'file', 'guest']

export const COOKIE_MODE_LABELS: ReadonlyArray<{ value: CookieMode; label: string }> = [
  { value: 'auto', label: '自动（自备文件 → 游客 cookie）' },
  { value: 'browser', label: '从浏览器读取登录态' },
  { value: 'file', label: '使用我导出的 cookies.txt' },
  { value: 'guest', label: '只用自动游客 cookie' }
]

export const COOKIE_BROWSERS = [
  'chrome',
  'edge',
  'firefox',
  'brave',
  'chromium',
  'opera',
  'vivaldi',
  'safari'
] as const

export type CookieBrowser = (typeof COOKIE_BROWSERS)[number]

export interface DecisionSection {
  enabled: boolean
  mode: DecisionMode
  baseUrl: string
  /** 决策模型独立凭据（留空 = 回落全局 AI 密钥）；只写不回填明文。 */
  secret?: string
  /** 第二音色影子（前瞻）：只写证据不改判定。 */
  secondVoice?: boolean
}

export interface DownloadsSection {
  /** 1–6；越界夹取，不报错（与 Python 一致）。 */
  maxConcurrent: number
  cookieMode: CookieMode
  cookieBrowser: CookieBrowser
  cookieFile: string
}

export interface CalibAdvancedSection {
  /** 输入上下文预算：32768–1048576。 */
  contextTokens: number
  /** 单次输出上限：0 = 自动（跟随文本模型最大输出）；手动覆盖 512–1048576。 */
  maxTokens: number
  mediaEnabled: boolean
  /** 0 = 不限（内部另有 32 轮兜底）。 */
  thinkRounds: number
  clusterEnabled: boolean
  /** 子模型默认配置：成员 model 为空时使用；支持 `模型$low|medium|high|xhigh|max`；留空继承全局文本模型。 */
  clusterSubModel: string
  /** 集群并发上限：0 = 自动；手动 1–8。 */
  clusterMaxConcurrency: number
  /** 每行 `角色|名称|base_url|api_key|模型`。 */
  clusterMembers: string
  /** 评审-整改协作轮数：1–5。 */
  clusterRounds: number
  /** 自定义思考强度值：非空时原样作为 reasoning_effort 下发，优先级高于下拉与文档映射。 */
  customReasoningEffort: string
}

export interface UpdateSection {
  checkAtStartup: boolean
  /** 云母特效开关（主窗口 Mica）。 */
  mica?: boolean
  /** 校准知识自动同步（启动自动更新 + 退出后台上传）。 */
  autoSync?: boolean
  /** 字幕引擎工作目录（用户手动选择后落盘；默认派生自数据根）。 */
  engineWorkdir?: string
}

/** 手动输出上限的取值区间：512–1048576（与设置页 / 桥接进程硬上限一致）；0 单独表示「自动」。 */
export const CALIB_TOKEN_RANGE = { min: 512, max: 1048576 } as const
export const CALIB_CONTEXT_MIN = 32768
export const CONCURRENCY_RANGE = { min: 1, max: 6 } as const
export const THINK_ROUNDS_RANGE = { min: 0, max: 64 } as const
export const CLUSTER_ROUNDS_RANGE = { min: 0, max: 5 } as const
/** 集群并发上限：0 = 自动，手动 1–8（与 runner 硬上限一致）。 */
export const CLUSTER_CONCURRENCY_RANGE = { min: 0, max: 8 } as const

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

/** Python decision_mode_index：把配置值映射成下拉下标，off/未知回落 0。 */
export function decisionModeIndex(value: unknown): number {
  const raw = String(value ?? '').trim().toLowerCase()
  const index = (DECISION_MODES as readonly string[]).indexOf(raw)
  return index >= 0 ? index : 0
}

/** Python decision_collect_mode：总闸关 → off；开 → 取下标对应档位（下标夹取）。 */
export function collectDecisionModeAt(enabled: boolean, modeIndex: number): DecisionModeValue {
  if (!enabled) return 'off'
  const index = Math.min(Math.max(Math.trunc(modeIndex), 0), DECISION_MODES.length - 1)
  return DECISION_MODES[index]
}

/** Python decision_collect_mode：总闸关 → off；开 → 下拉档位。 */
export function collectDecisionMode(enabled: boolean, mode: DecisionMode): DecisionModeValue {
  return enabled ? mode : 'off'
}

/**
 * Python decision_enabled_of 的回落规则：
 * 有 decision_enabled 键就按它；没有则看 decision_mode 是否不等于 off。
 */
export function decisionEnabledOf(section: {
  enabled?: boolean
  mode?: DecisionModeValue
}): boolean {
  if (typeof section.enabled === 'boolean') return section.enabled
  return (section.mode ?? 'shadow') !== 'off'
}

export function clampConcurrency(value: unknown, fallback = 2): number {
  return clampInt(value, CONCURRENCY_RANGE.min, CONCURRENCY_RANGE.max, fallback)
}

export function clampCalibTokens(section: { contextTokens?: unknown; maxTokens?: unknown }): {
  contextTokens: number
  maxTokens: number
} {
  // maxTokens：0（或缺省 / 非正数）= 自动匹配当前文本模型最大输出；显式正值夹到 [512, 1048576]。
  const rawOutput = Number(section.maxTokens)
  const maxTokens =
    Number.isFinite(rawOutput) && rawOutput <= 0
      ? 0
      : clampInt(section.maxTokens, CALIB_TOKEN_RANGE.min, CALIB_TOKEN_RANGE.max, 0)
  return {
    contextTokens: clampInt(section.contextTokens, CALIB_CONTEXT_MIN, CALIB_TOKEN_RANGE.max, 128000),
    maxTokens
  }
}

/** 模式决定界面上要显示哪几行：browser 显示浏览器，file 显示文件，guest 两者都不显示。 */
export function cookieRowsOf(mode: CookieMode): { browser: boolean; file: boolean; guest: boolean } {
  return {
    browser: mode === 'browser' || mode === 'auto',
    file: mode === 'file' || mode === 'auto',
    guest: mode === 'guest'
  }
}

export interface FieldIssue {
  field: string
  code: 'invalid-type' | 'unknown-field' | 'invalid-enum' | 'unknown-section'
  message: string
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const DECLARED: Record<string, readonly string[]> = {
  decision: ['enabled', 'mode', 'baseUrl', 'secret', 'secondVoice'],
  downloads: ['maxConcurrent', 'cookieMode', 'cookieBrowser', 'cookieFile'],
  calibAdvanced: [
    'contextTokens',
    'maxTokens',
    'mediaEnabled',
    'thinkRounds',
    'clusterEnabled',
    'clusterSubModel',
    'clusterMaxConcurrency',
    'clusterMembers',
    'clusterRounds',
    'customReasoningEffort'
  ],
  update: ['checkAtStartup', 'mica', 'autoSync', 'engineWorkdir']
}

export type SettingsV2Section = keyof typeof DECLARED

export const SETTINGS_V2_SECTIONS = Object.keys(DECLARED) as SettingsV2Section[]

/**
 * 校验 v2 分区补丁：类型、枚举、未知键都要拒绝（不静默丢弃）。
 * 数值越界不在这里拒绝——夹取交给 normalizeV2Patch，与 Python 的夹取行为一致。
 */
export function validateV2Patch(patch: Record<string, unknown>): FieldIssue[] {
  const issues: FieldIssue[] = []
  for (const [section, value] of Object.entries(patch)) {
    const declared = DECLARED[section]
    if (!declared) {
      issues.push({ field: section, code: 'unknown-section', message: `未知分区：${section}` })
      continue
    }
    if (!isPlainObject(value)) {
      issues.push({ field: section, code: 'invalid-type', message: `${section} 必须是对象` })
      continue
    }
    for (const key of Object.keys(value)) {
      if (!declared.includes(key)) {
        issues.push({
          field: `${section}.${key}`,
          code: 'unknown-field',
          message: `未知字段：${section}.${key}`
        })
      }
    }
    const boolKeys = ['enabled', 'mediaEnabled', 'clusterEnabled', 'checkAtStartup', 'secondVoice', 'mica', 'autoSync']
    for (const key of boolKeys) {
      if (key in value && typeof value[key] !== 'boolean') {
        issues.push({
          field: `${section}.${key}`,
          code: 'invalid-type',
          message: `${section}.${key} 必须是布尔`
        })
      }
    }
    const stringKeys = ['baseUrl', 'cookieFile', 'clusterSubModel', 'clusterMembers', 'customReasoningEffort', 'secret', 'engineWorkdir']
    for (const key of stringKeys) {
      if (key in value && typeof value[key] !== 'string') {
        issues.push({
          field: `${section}.${key}`,
          code: 'invalid-type',
          message: `${section}.${key} 必须是字符串`
        })
      }
    }
    const numberKeys = [
      'maxConcurrent',
      'contextTokens',
      'maxTokens',
      'thinkRounds',
      'clusterMaxConcurrency',
      'clusterRounds'
    ]
    for (const key of numberKeys) {
      if (key in value && !Number.isFinite(Number(value[key]))) {
        issues.push({
          field: `${section}.${key}`,
          code: 'invalid-type',
          message: `${section}.${key} 必须是数字`
        })
      }
    }
    if ('mode' in value && !DECISION_MODES.includes(value.mode as DecisionMode)) {
      issues.push({
        field: `${section}.mode`,
        code: 'invalid-enum',
        message: `决策模式必须是 ${DECISION_MODES.join(' / ')}`
      })
    }
    if ('baseUrl' in value && !(DECISION_ENDPOINTS as readonly string[]).includes(String(value.baseUrl))) {
      issues.push({
        field: `${section}.baseUrl`,
        code: 'invalid-enum',
        message: '决策端点不在白名单内'
      })
    }
    if ('cookieMode' in value && !COOKIE_MODES.includes(value.cookieMode as CookieMode)) {
      issues.push({
        field: `${section}.cookieMode`,
        code: 'invalid-enum',
        message: `Cookie 模式必须是 ${COOKIE_MODES.join(' / ')}`
      })
    }
    if (
      'cookieBrowser' in value &&
      !(COOKIE_BROWSERS as readonly string[]).includes(String(value.cookieBrowser))
    ) {
      issues.push({
        field: `${section}.cookieBrowser`,
        code: 'invalid-enum',
        message: `浏览器必须是 ${COOKIE_BROWSERS.join(' / ')}`
      })
    }
  }
  return issues
}

/** 数值夹取 + 缺省回填；只处理已声明字段，未知键由 validateV2Patch 拒绝。 */
export function normalizeV2Patch<T extends Record<string, unknown>>(
  patch: T,
  base: {
    downloads: DownloadsSection
    calibAdvanced: CalibAdvancedSection
  }
): T {
  const out: Record<string, unknown> = { ...patch }
  const downloads = out.downloads as Partial<DownloadsSection> | undefined
  if (downloads) {
    out.downloads = {
      ...downloads,
      maxConcurrent: clampConcurrency(downloads.maxConcurrent, base.downloads.maxConcurrent)
    }
  }
  const advanced = out.calibAdvanced as Partial<CalibAdvancedSection> | undefined
  if (advanced) {
    const tokens = clampCalibTokens({
      contextTokens: advanced.contextTokens ?? base.calibAdvanced.contextTokens,
      maxTokens: advanced.maxTokens ?? base.calibAdvanced.maxTokens
    })
    out.calibAdvanced = {
      ...advanced,
      ...tokens,
      thinkRounds: clampInt(
        advanced.thinkRounds ?? base.calibAdvanced.thinkRounds,
        THINK_ROUNDS_RANGE.min,
        THINK_ROUNDS_RANGE.max,
        base.calibAdvanced.thinkRounds
      ),
      clusterRounds: clampInt(
        advanced.clusterRounds ?? base.calibAdvanced.clusterRounds,
        CLUSTER_ROUNDS_RANGE.min,
        CLUSTER_ROUNDS_RANGE.max,
        base.calibAdvanced.clusterRounds
      ),
      clusterSubModel:
        typeof advanced.clusterSubModel === 'string'
          ? advanced.clusterSubModel.trim()
          : base.calibAdvanced.clusterSubModel,
      customReasoningEffort:
        typeof advanced.customReasoningEffort === 'string'
          ? advanced.customReasoningEffort.trim()
          : base.calibAdvanced.customReasoningEffort,
      clusterMaxConcurrency: clampInt(
        advanced.clusterMaxConcurrency ?? base.calibAdvanced.clusterMaxConcurrency,
        CLUSTER_CONCURRENCY_RANGE.min,
        CLUSTER_CONCURRENCY_RANGE.max,
        base.calibAdvanced.clusterMaxConcurrency
      )
    }
  }
  return out as T
}
