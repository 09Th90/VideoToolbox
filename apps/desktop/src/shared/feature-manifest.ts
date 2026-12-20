/**
 * feature.json 的共享运行时解析与校验（纯类型 + 纯函数）。
 *
 * - 内置积木（feature）：ui.entry 固定为 ./.../page.tsx；
 * - 运行期插件（plugin）：ui.entry 固定为 ./ui/.../*.js（预编译 ESM 产物）。
 *
 * 主进程插件管理器与渲染层注册表共用同一份校验规则，node / web 两套 tsconfig 均可编译。
 */

/** 导航分区：主区（页面列表上方）与底部区（流水线 / 设置一类）。 */
export type NavSection = 'top' | 'bottom'

/** feature.json 的 nav 字段（对象形态）。 */
export interface FeatureNavManifest {
  /** 是否出现在导航，默认 true。 */
  show?: boolean
  /** 归入哪个导航分区，默认 top。 */
  section?: NavSection
  /** 导航上显示的短标题，默认取 title。 */
  label?: string
}

/** feature.json 的 ui 字段。 */
export interface FeatureUiManifest {
  /** 页面入口，相对积木目录；内置默认 ./page.tsx，插件为 ./ui/.../*.js。 */
  entry: string
  /** 建议的最小窗口宽度（供未来布局使用，当前不强制）。 */
  minWidth?: number
  /** 页面级说明。 */
  description?: string
}

/**
 * feature.json 的 panel 字段：把本积木声明为宿主页内嵌板块。
 */
export interface FeaturePanelManifest {
  /** 宿主积木 id：必须存在于同一注册表，且不能等于自身 id。 */
  host: string
  /** 宿主页内的装配槽名；同一 host + slot 只允许一块积木。 */
  slot: string
  /** 同一宿主页内的装配顺序，越小越靠前。 */
  order: number
  /** 宿主页显示的板块标题；panel 页面自身不再渲染页面级标题。 */
  label: string
  /** 板块说明，可选。 */
  description?: string
}

/**
 * 服务依赖声明（对象形态）。
 */
export interface FeatureServiceRequirement {
  /** 服务 id，形如 `status.get` / `info.probe` / `dialog.pickMedia`。 */
  id: string
  /** 宿主通道名，形如 `status:get`；仅作声明与展示。 */
  channel?: string
  /** 缺省实现时页面是否仍可降级使用；默认 true。 */
  optional?: boolean
  /** 一句话说明该服务在页面里的用途。 */
  purpose?: string
}

/** feature.json v1 的完整清单结构。 */
export interface FeatureManifest {
  $schema?: string
  /** 积木唯一标识，必须与目录名一致。 */
  id: string
  /** 页面标题。 */
  title: string
  version?: string
  description?: string
  nav: boolean | FeatureNavManifest
  /** 导航排序，越小越靠前。 */
  order: number
  /** Icon.tsx 中注册的图标名。 */
  icon: string
  /** 本积木依赖的服务（对象声明；字符串写法由解析器归一）。 */
  services: FeatureServiceRequirement[]
  /** 本积木读取 / 拥有的配置键（AppConfig 路径，如 dirs.download）。 */
  settings: string[]
  ui: FeatureUiManifest
  /** 宿主页内嵌板块声明；声明后 nav 必须隐藏，积木不进导航。 */
  panel?: FeaturePanelManifest
  /** 是否声明为注册表默认页。 */
  default?: boolean
}

export type ManifestParseResult =
  | { ok: true; manifest: FeatureManifest }
  | { ok: false; errors: string[] }

const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
const FEATURE_ENTRY_PATTERN = /^\.\/(?:[A-Za-z0-9_-]+\/)*page\.tsx$/
/** 插件入口固定位于 ./ui/ 下，且必须是构建好的 .js 产物。 */
const PLUGIN_ENTRY_PATTERN = /^\.\/ui\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.js$/
/** 服务 id：点分形式，能力段允许 camelCase（如 dialog.pickMedia）。 */
const SERVICE_PATTERN = /^[a-z][a-z0-9-]*(\.[A-Za-z][A-Za-z0-9-]*)+$/
/** 声明用通道名：域:能力（如 status:get）。 */
const CHANNEL_PATTERN = /^[a-z][A-Za-z0-9-]*:[a-z][A-Za-z0-9-]*$/
const SETTING_PATTERN = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z0-9_-]+)+$/
const NAV_SECTIONS: NavSection[] = ['top', 'bottom']

export type FeatureManifestKind = 'feature' | 'plugin'

/** 内置积木清单解析：入口限定 ./.../page.tsx，签名与错误文案保持兼容。 */
export function parseFeatureManifest(raw: unknown, dirName: string): ManifestParseResult {
  return parseManifest(raw, dirName, 'feature')
}

/** 运行期插件清单解析：入口限定 ./ui/.../*.js，其余字段规范与内置一致。 */
export function parsePluginManifest(raw: unknown, dirName: string): ManifestParseResult {
  return parseManifest(raw, dirName, 'plugin')
}

function parseManifest(raw: unknown, dirName: string, kind: FeatureManifestKind): ManifestParseResult {
  if (!isRecord(raw)) return { ok: false, errors: ['feature.json 顶层必须是对象'] }

  const errors: string[] = []
  const id = readString(raw.id)?.trim()
  const title = readString(raw.title)?.trim()

  if (!id) errors.push('缺少 id')
  else if (!ID_PATTERN.test(id)) errors.push(`id "${id}" 不符合小写字母/数字/连字符规则`)
  else if (id !== dirName) errors.push(`id "${id}" 必须与目录名 "${dirName}" 一致`)

  if (!title) errors.push('缺少 title')

  const order = readOrder(raw.order)
  if (order === null) errors.push('缺少 order，或 order 不是 0–9999 之间的数字')

  const icon = readString(raw.icon)?.trim()
  if (!icon) errors.push(`缺少 icon（Icon.tsx 中的图标名）`)

  const nav = readNav(raw.nav)
  if (nav.error) errors.push(nav.error)

  const panel = readPanel(raw.panel)
  if (panel.error) errors.push(panel.error)

  const ui = readUi(raw.ui, kind)
  if (ui.error) errors.push(ui.error)

  const services = readServices(raw.services)
  if (services === null) {
    errors.push(raw.services === undefined ? '缺少 services（无依赖时写 []）' : 'services 必须是数组')
  } else {
    errors.push(...services.errors)
  }

  const settings = readStringList(raw.settings)
  if (settings === null) {
    errors.push(raw.settings === undefined ? '缺少 settings（无配置时写 []）' : 'settings 必须是字符串数组')
  } else {
    for (const key of settings) {
      if (!SETTING_PATTERN.test(key)) errors.push(`配置键 "${key}" 不符合 a.b 路径规则`)
    }
  }

  let defaultPage: boolean | undefined
  if (raw.default !== undefined) {
    if (typeof raw.default !== 'boolean') errors.push('default 必须是布尔值')
    else defaultPage = raw.default
  }

  // panel 与 nav / default 的联动：panel 积木必须隐藏导航、不得声明默认页。
  if (panel.value) {
    const navVisible = typeof nav.value === 'boolean' ? nav.value : nav.value.show !== false
    if (navVisible) errors.push('声明 panel 的积木必须 nav: false 或 { "show": false }')
    if (defaultPage === true) errors.push('声明 panel 的积木不得设 default: true')
  }

  if (errors.length > 0 || !id || !title || order === null || !icon) {
    return { ok: false, errors: errors.length > 0 ? errors : ['清单字段不完整'] }
  }

  return {
    ok: true,
    manifest: {
      $schema: readString(raw.$schema),
      id,
      title,
      version: readString(raw.version)?.trim(),
      description: readString(raw.description)?.trim(),
      nav: nav.value,
      order,
      icon,
      services: services?.value ?? [],
      settings: settings ?? [],
      ui: ui.value,
      ...(panel.value ? { panel: panel.value } : {}),
      default: defaultPage
    }
  }
}

function readOrder(value: unknown): number | null {
  if (value === undefined) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 9999) return null
  return Math.round(value)
}

function readNav(
  value: unknown
): { value: boolean | FeatureNavManifest; error?: string } {
  if (value === undefined) {
    return { value: { show: true, section: 'top' }, error: '缺少 nav（不显示写 false）' }
  }
  if (typeof value === 'boolean') return { value }

  const fallback: FeatureNavManifest = { show: true, section: 'top' }
  if (!isRecord(value)) return { value: fallback, error: 'nav 必须是布尔值或对象' }

  if (value.show !== undefined && typeof value.show !== 'boolean') {
    return { value: fallback, error: 'nav.show 必须是布尔值' }
  }
  if (value.section !== undefined && !NAV_SECTIONS.includes(value.section as NavSection)) {
    return { value: fallback, error: `nav.section 只能是 ${NAV_SECTIONS.join(' / ')}` }
  }

  const label = readString(value.label)?.trim()
  if (value.label !== undefined && (!label || label.length > 12)) {
    return { value: fallback, error: 'nav.label 必须是 1–12 个字符的字符串' }
  }

  return {
    value: {
      show: value.show as boolean | undefined,
      section: value.section as NavSection | undefined,
      label
    }
  }
}

/**
 * panel 字段：宿主页内嵌板块声明。
 * host / slot 与积木 id 同规则（小写字母开头的 1–32 位字母/数字/连字符），
 * order 0–9999，label 1–12 字，description ≤120 字可选。
 * host 与 slot 的「存在性 / 唯一性」属于注册表级校验，见 feature-registry。
 */
function readPanel(
  value: unknown
): { value: FeaturePanelManifest | undefined; error?: string } {
  if (value === undefined) return { value: undefined }
  if (!isRecord(value)) return { value: undefined, error: 'panel 必须是对象' }

  const errors: string[] = []
  const host = readString(value.host)?.trim()
  const slot = readString(value.slot)?.trim()
  const label = readString(value.label)?.trim()

  if (!host) errors.push('panel.host 缺失')
  else if (!ID_PATTERN.test(host)) {
    errors.push(`panel.host "${host}" 不符合 1–32 位小写字母/数字/连字符规则`)
  }
  if (!slot) errors.push('panel.slot 缺失')
  else if (!ID_PATTERN.test(slot)) {
    errors.push(`panel.slot "${slot}" 不符合 1–32 位小写字母/数字/连字符规则`)
  }

  const order = readOrder(value.order)
  if (order === null) errors.push('panel.order 缺失，或 order 不是 0–9999 之间的数字')

  if (!label) errors.push('panel.label 缺失')
  else if (label.length > 12) errors.push('panel.label 必须是 1–12 个字符的字符串')

  const rawDescription = readString(value.description)?.trim()
  if (value.description !== undefined && rawDescription && rawDescription.length > 120) {
    errors.push('panel.description 不能超过 120 个字符')
  }

  if (errors.length > 0 || !host || !slot || order === null || !label) {
    return { value: undefined, error: errors.length > 0 ? errors.join('；') : 'panel 字段不完整' }
  }

  return {
    value: {
      host,
      slot,
      order,
      label,
      description: rawDescription || undefined
    }
  }
}

function readUi(
  value: unknown,
  kind: FeatureManifestKind
): { value: FeatureUiManifest; error?: string } {
  const plugin = kind === 'plugin'
  const fallback: FeatureUiManifest = { entry: plugin ? './ui/entry.js' : './page.tsx' }
  if (value === undefined) {
    return {
      value: fallback,
      error: plugin ? '缺少 ui（至少写 { "entry": "./ui/entry.js" }）' : '缺少 ui（至少写 { "entry": "./page.tsx" }）'
    }
  }
  if (!isRecord(value)) return { value: fallback, error: 'ui 必须是对象' }

  const rawEntry = readString(value.entry)?.trim()
  if (!rawEntry) {
    return {
      value: fallback,
      error: plugin ? '缺少 ui.entry（固定写 "./ui/entry.js"）' : '缺少 ui.entry（固定写 "./page.tsx"）'
    }
  }
  const entry = rawEntry
  const pattern = plugin ? PLUGIN_ENTRY_PATTERN : FEATURE_ENTRY_PATTERN
  if (!pattern.test(entry) || entry.includes('..') || entry.includes('\\')) {
    return {
      value: fallback,
      error: plugin
        ? `ui.entry "${entry}" 必须是以 ./ui/ 开头、以 .js 结尾的相对路径`
        : `ui.entry "${entry}" 必须是以 ./ 开头、以 page.tsx 结尾的相对路径`
    }
  }

  if (value.minWidth !== undefined) {
    if (typeof value.minWidth !== 'number' || !Number.isFinite(value.minWidth) || value.minWidth < 320) {
      return { value: fallback, error: 'ui.minWidth 必须是 >= 320 的数字' }
    }
  }

  return {
    value: {
      entry,
      minWidth: typeof value.minWidth === 'number' ? Math.round(value.minWidth) : undefined,
      description: readString(value.description)?.trim()
    }
  }
}

/**
 * 服务依赖既接受字符串（兼容旧清单），也接受对象声明：
 *   { "id": "status.get", "channel": "status:get", "optional": true, "purpose": "…" }
 * 两种写法都会归一成对象数组，积木只需处理对象形态。
 */
function readServices(
  value: unknown
): { value: FeatureServiceRequirement[]; errors: string[] } | null {
  if (value === undefined) return null
  if (!Array.isArray(value)) return { value: [], errors: ['services 必须是数组（无依赖时写 []）'] }

  const services: FeatureServiceRequirement[] = []
  const errors: string[] = []
  const seen = new Set<string>()

  value.forEach((item, index) => {
    const parsed = readService(item)
    if (!parsed) {
      errors.push(`services[${index}] 必须是服务 id 字符串或 { id, channel?, optional?, purpose? } 对象`)
      return
    }
    if (!SERVICE_PATTERN.test(parsed.id)) {
      errors.push(`服务 id "${parsed.id}" 不符合 <域>.<能力> 规则`)
      return
    }
    if (parsed.channel && !CHANNEL_PATTERN.test(parsed.channel)) {
      errors.push(`服务通道 "${parsed.channel}" 不符合 <域>:<能力> 规则`)
      return
    }
    if (seen.has(parsed.id)) {
      errors.push(`服务 id "${parsed.id}" 重复声明`)
      return
    }
    seen.add(parsed.id)
    services.push(parsed)
  })

  return { value: services, errors }
}

function readService(value: unknown): FeatureServiceRequirement | null {
  if (typeof value === 'string') {
    const id = value.trim()
    return id ? { id } : null
  }
  if (!isRecord(value)) return null

  const id = readString(value.id)?.trim()
  if (!id) return null

  if (value.optional !== undefined && typeof value.optional !== 'boolean') return null
  const channel = readString(value.channel)?.trim()
  if (value.channel !== undefined && !channel) return null
  const purpose = readString(value.purpose)?.trim()
  if (value.purpose !== undefined && (!purpose || purpose.length > 120)) return null

  return {
    id,
    channel: channel || undefined,
    optional: value.optional as boolean | undefined,
    purpose: purpose || undefined
  }
}

function readStringList(value: unknown): string[] | null {
  if (value === undefined) return null
  if (!Array.isArray(value)) return null
  if (!value.every((item) => typeof item === 'string' && item.trim().length > 0)) return null
  return value.map((item) => item.trim())
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}