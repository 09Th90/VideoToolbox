// @version 4.22.5

/**
 * feature.json 的运行时解析与校验。
 *
 * 构建期由 Vite 把 JSON 直接内联成对象，所以这里不再做文件 IO，
 * 只把 unknown 收敛成 FeatureManifest；非法积木会被跳过并打印原因，
 * 不会因为一块坏积木导致整个应用起不来。
 */
import type {
  FeatureManifest,
  FeatureNavManifest,
  FeaturePanelManifest,
  FeatureServiceRequirement,
  FeatureUiManifest,
  NavSection
} from './feature-types'

const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
const ENTRY_PATTERN = /^\.\/(?:[A-Za-z0-9_-]+\/)*page\.tsx$/
/** 服务 id：点分形式，能力段允许 camelCase（如 dialog.pickMedia）。 */
const SERVICE_PATTERN = /^[a-z][a-z0-9-]*(\.[A-Za-z][A-Za-z0-9-]*)+$/
/** 声明用通道名：域:能力（如 status:get）。 */
const CHANNEL_PATTERN = /^[a-z][A-Za-z0-9-]*:[a-z][A-Za-z0-9-]*$/
const SETTING_PATTERN = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z0-9_-]+)+$/
const NAV_SECTIONS: NavSection[] = ['top', 'bottom']

export type ManifestParseResult =
  | { ok: true; manifest: FeatureManifest }
  | { ok: false; errors: string[] }

export function parseFeatureManifest(raw: unknown, dirName: string): ManifestParseResult {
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
  if (!icon) errors.push('缺少 icon（Icon.tsx 中的图标名）')

  const nav = readNav(raw.nav)
  if (nav.error) errors.push(nav.error)

  const panel = readPanel(raw.panel)
  if (panel.error) errors.push(panel.error)

  const ui = readUi(raw.ui)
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
 * host 与 slot 的「存在性 / 唯一性」属于注册表级校验，见 feature-registry.ts。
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

function readUi(value: unknown): { value: FeatureUiManifest; error?: string } {
  const fallback: FeatureUiManifest = { entry: './page.tsx' }
  if (value === undefined) {
    return { value: fallback, error: '缺少 ui（至少写 { "entry": "./page.tsx" }）' }
  }
  if (!isRecord(value)) return { value: fallback, error: 'ui 必须是对象' }

  const rawEntry = readString(value.entry)?.trim()
  if (!rawEntry) {
    return { value: fallback, error: '缺少 ui.entry（固定写 "./page.tsx"）' }
  }
  const entry = rawEntry
  if (!ENTRY_PATTERN.test(entry) || entry.includes('..') || entry.includes('\\')) {
    return {
      value: fallback,
      error: `ui.entry "${entry}" 必须是以 ./ 开头、以 page.tsx 结尾的相对路径`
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
