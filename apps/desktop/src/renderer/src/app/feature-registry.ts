// @version 4.22.5

/**
 * 页面自动发现与导航生成。
 *
 * 发现源：features/<id>/feature.json + ui.entry 指向的页面组件（import.meta.glob）。
 * 目录名以 _ 或 . 开头的积木不参与注册（模板、备份、停用目录都靠这个约定）。
 */
import { parseFeatureManifest } from './feature-manifest'
import type {
  FeaturePageComponent,
  FeatureNavItem,
  FeaturePageDefinition,
  FeaturePageInfo,
  FeaturePanelInfo,
  NavSection,
  FeatureNavManifest
} from './feature-types'

const manifestModules = import.meta.glob<Record<string, unknown>>('../features/*/feature.json', {
  eager: true,
  import: 'default'
})

const pageModules = import.meta.glob('../features/*/page.tsx')
const nestedPageModules = import.meta.glob('../features/*/**/page.tsx')
const pageLoaders: Record<string, () => Promise<unknown>> = {
  ...pageModules,
  ...nestedPageModules
}

function featureDirFromManifestPath(path: string): string | null {
  const match = /^.*features\/([^/]+)\/feature\.json$/.exec(path)
  return match ? match[1] : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toPageComponent(module: unknown, featureId: string): FeaturePageComponent {
  const candidate = isRecord(module) ? (module.default ?? module.Page) : module
  if (typeof candidate !== 'function') {
    throw new Error(`积木 "${featureId}" 的入口必须默认导出 React 页面组件`)
  }
  return candidate as FeaturePageComponent
}

function navVisible(nav: boolean | FeatureNavManifest): boolean {
  return typeof nav === 'boolean' ? nav : nav.show !== false
}

function navSection(nav: boolean | FeatureNavManifest): NavSection {
  return typeof nav === 'object' && nav.section ? nav.section : 'top'
}

function navLabel(nav: boolean | FeatureNavManifest, title: string): string {
  return typeof nav === 'object' && nav.label ? nav.label : title
}

function discoverFeaturePages(): FeaturePageDefinition[] {
  const definitions: FeaturePageDefinition[] = []

  for (const [manifestPath, raw] of Object.entries(manifestModules)) {
    const dir = featureDirFromManifestPath(manifestPath)
    if (!dir) {
      console.warn(`[features] 无法从路径识别积木目录：${manifestPath}`)
      continue
    }
    if (dir.startsWith('_') || dir.startsWith('.')) continue

    const parsed = parseFeatureManifest(raw, dir)
    if (!parsed.ok) {
      console.warn(`[features] 跳过积木 "${dir}"：${parsed.errors.join('；')}`)
      continue
    }

    const manifest = parsed.manifest
    const entryKey = `${manifestPath.replace(/feature\.json$/, '')}${manifest.ui.entry.replace(/^\.\//, '')}`
    const loader = pageLoaders[entryKey]
    if (!loader) {
      console.warn(`[features] 跳过积木 "${dir}"：找不到入口 ${entryKey}`)
      continue
    }

    definitions.push({
      source: 'feature',
      id: manifest.id,
      title: manifest.title,
      navLabel: navLabel(manifest.nav, manifest.title),
      icon: manifest.icon,
      order: manifest.order,
      section: navSection(manifest.nav),
      showInNav: navVisible(manifest.nav),
      defaultPage: manifest.default === true,
      manifest,
      loadPage: async () => toPageComponent(await loader(), manifest.id)
    })
  }

  return definitions
}

const FEATURE_PAGES = discoverFeaturePages()

/**
 * panel 装配注册表（ADR §8.1）：
 * - panel.host 必须是同注册表内已存在的可见积木 id，且不能等于自身；
 * - host + slot 全局唯一，冲突时报错并跳过后注册者；
 * - panel 积木仍完整注册进页面注册表，但不进 buildNavigation。
 *
 * claim 处理顺序与导航一致（order 升序、id 字典序），保证「后注册者」判定是确定性的。
 */
const PANEL_BY_FEATURE = new Map<string, FeaturePanelInfo>()
const PANEL_SLOTS = new Map<string, string>()

function registerPanelClaims(definitions: FeaturePageDefinition[]): void {
  const visibleHosts = new Set(
    definitions.filter((definition) => definition.showInNav).map((definition) => definition.id)
  )
  const claims = [...definitions]
    .filter((definition) => Boolean(definition.manifest.panel))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))

  for (const definition of claims) {
    const panel = definition.manifest.panel!
    if (panel.host === definition.id) {
      console.error(`[features] 积木 "${definition.id}" 的 panel.host 不能指向自身，已跳过该 panel 声明`)
      continue
    }
    if (!visibleHosts.has(panel.host)) {
      console.error(
        `[features] 积木 "${definition.id}" 的 panel.host "${panel.host}" 不是注册表内已存在的可见积木，已跳过该 panel 声明`
      )
      continue
    }
    const slotKey = `${panel.host}:${panel.slot}`
    const occupant = PANEL_SLOTS.get(slotKey)
    if (occupant) {
      console.error(
        `[features] panel 槽位 "${slotKey}" 已被积木 "${occupant}" 占用，跳过后注册者 "${definition.id}"`
      )
      continue
    }
    PANEL_SLOTS.set(slotKey, definition.id)
    PANEL_BY_FEATURE.set(definition.id, {
      featureId: definition.id,
      host: panel.host,
      slot: panel.slot,
      order: panel.order,
      label: panel.label
    })
  }
}

registerPanelClaims(FEATURE_PAGES)

/** 全量页面定义（全部为注册积木），按 order 排序。 */
export const PAGE_DEFINITIONS: FeaturePageDefinition[] = [...FEATURE_PAGES].sort(
  (a, b) => a.order - b.order || a.id.localeCompare(b.id)
)

/** 由页面定义生成顶部 / 底部导航，不再手写 NAV_TOP。panel 积木不进导航。 */
export function buildNavigation(definitions: FeaturePageDefinition[] = PAGE_DEFINITIONS): {
  top: FeatureNavItem[]
  bottom: FeatureNavItem[]
} {
  const items: FeatureNavItem[] = definitions
    .filter(
      (definition) =>
        definition.showInNav &&
        !(definition.source === 'feature' && Boolean(definition.manifest.panel))
    )
    .map((definition) => ({
      id: definition.id,
      label: definition.navLabel,
      icon: definition.icon,
      order: definition.order,
      section: definition.section
    }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))

  return {
    top: items.filter((item) => item.section === 'top'),
    bottom: items.filter((item) => item.section === 'bottom')
  }
}

/** 默认页：显式声明 default 的积木优先，否则取导航第一项，最后取第一个注册页。 */
export function getInitialPageId(definitions: FeaturePageDefinition[] = PAGE_DEFINITIONS): string {
  const declared = definitions
    .filter((definition) => definition.defaultPage === true)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const visibleDeclared = declared.find((definition) => definition.showInNav)
  const declaredPick = visibleDeclared ?? declared[0]
  if (declaredPick) return declaredPick.id

  const navigation = buildNavigation(definitions)
  return navigation.top[0]?.id ?? navigation.bottom[0]?.id ?? definitions[0]?.id ?? ''
}

/**
 * 解析一个可用的页面 id：
 * - 传入 id 仍在注册表里 → 保留（含隐藏页）；
 * - 否则回退到注册表默认页 / 第一个可用页；
 * - 注册表为空时返回空串，由壳层显示空态。
 *
 * 这里不出现 'home'、'download' 等硬编码页面名，页面增删只由注册表决定。
 */
export function resolvePageId(
  preferred: string | null | undefined,
  definitions: FeaturePageDefinition[] = PAGE_DEFINITIONS
): string {
  if (preferred && findPageDefinition(preferred, definitions)) return preferred
  return getInitialPageId(definitions)
}

/** 只读页面元数据：供积木做快捷入口，不暴露渲染实现。panel 积木带已注册的装配信息。 */
export function listRegisteredPages(definitions: FeaturePageDefinition[] = PAGE_DEFINITIONS): FeaturePageInfo[] {
  return definitions.map((definition) => ({
    id: definition.id,
    title: definition.title,
    navLabel: definition.navLabel,
    icon: definition.icon,
    order: definition.order,
    section: definition.section,
    source: definition.source,
    showInNav: definition.showInNav,
    defaultPage: definition.defaultPage === true,
    description: definition.source === 'feature' ? definition.manifest.description : undefined,
    panel: definition.source === 'feature' ? PANEL_BY_FEATURE.get(definition.id) : undefined
  }))
}

/**
 * 宿主页可装配的 panel 元数据，按 order 升序（同 order 时按积木 id 字典序兜底）。
 * host 不存在或没有可用 panel 时返回 []；槽位冲突被跳过的积木不会出现在结果里。
 */
export function listPanels(host: string): FeaturePanelInfo[] {
  return [...PANEL_BY_FEATURE.values()]
    .filter((info) => info.host === host)
    .sort((a, b) => a.order - b.order || a.featureId.localeCompare(b.featureId))
}

export function findPageDefinition(
  id: string,
  definitions: FeaturePageDefinition[] = PAGE_DEFINITIONS
): FeaturePageDefinition | undefined {
  return definitions.find((definition) => definition.id === id)
}
