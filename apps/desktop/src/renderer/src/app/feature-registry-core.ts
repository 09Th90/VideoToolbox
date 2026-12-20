/**
 * 功能注册表核心（纯逻辑，不依赖 Vite import.meta.glob，可直接在 Node 单测）。
 *
 * 视图 = 内置静态积木（编译期发现） + 运行时插件 Store：
 * - 内置积木始终优先，插件 id 与内置冲突直接忽略；
 * - panel 装配声明每次快照重算，内置积木的 claim 优先于插件；
 * - 快照是不可变数组引用，仅在变化时替换，可直接配合 useSyncExternalStore。
 */
import { PLUGIN_ID_PATTERN } from '../../../shared/plugin-contract'
import type {
  FeatureNavItem,
  FeatureNavManifest,
  FeaturePageComponent,
  FeaturePageDefinition,
  FeaturePageInfo,
  FeaturePanelInfo,
  NavSection
} from './feature-types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toPageComponent(module: unknown, featureId: string): FeaturePageComponent {
  const candidate = isRecord(module) ? (module.default ?? module.Page) : module
  if (typeof candidate !== 'function') {
    throw new Error(`积木/插件 "${featureId}" 的入口必须默认导出 React 页面组件`)
  }
  return candidate as FeaturePageComponent
}

export function navVisible(nav: boolean | FeatureNavManifest): boolean {
  return typeof nav === 'boolean' ? nav : nav.show !== false
}

export function navSection(nav: boolean | FeatureNavManifest): NavSection {
  return typeof nav === 'object' && nav.section ? nav.section : 'top'
}

export function navLabel(nav: boolean | FeatureNavManifest, title: string): string {
  return typeof nav === 'object' && nav.label ? nav.label : title
}

export interface PanelClaims {
  panelByFeature: Map<string, FeaturePanelInfo>
  panelSlots: Map<string, string>
}

/**
 * 重算 panel 装配声明：
 * - panel.host 必须是同快照内已存在的可见页面 id，且不能等于自身；
 * - host + slot 全局唯一；冲突时跳过后注册者；
 * - 内置积木（source === 'feature'）先于插件（source === 'plugin'）处理，
 *   避免热插拔插件抢走内置槽位；同组内按 order 升序、id 字典序；
 * - panel 页面仍完整留在注册表，但不进导航（buildNavigation 过滤）。
 */
export function computePanelClaims(
  definitions: readonly FeaturePageDefinition[]
): PanelClaims {
  const panelByFeature = new Map<string, FeaturePanelInfo>()
  const panelSlots = new Map<string, string>()

  const visibleHosts = new Set(
    definitions.filter((definition) => definition.showInNav).map((definition) => definition.id)
  )
  const claims = definitions
    .filter((definition) => Boolean(definition.manifest.panel))
    .sort((a, b) => {
      const rankA = a.source === 'feature' ? 0 : 1
      const rankB = b.source === 'feature' ? 0 : 1
      if (rankA !== rankB) return rankA - rankB
      return a.order - b.order || a.id.localeCompare(b.id)
    })

  for (const definition of claims) {
    const panel = definition.manifest.panel!
    if (panel.host === definition.id) {
      console.error(`[features] "${definition.id}" 的 panel.host 不能指向自身，已跳过该 panel 声明`)
      continue
    }
    if (!visibleHosts.has(panel.host)) {
      console.error(
        `[features] "${definition.id}" 的 panel.host "${panel.host}" 不是注册表内可见页面，已跳过该 panel 声明`
      )
      continue
    }
    const slotKey = `${panel.host}:${panel.slot}`
    const occupant = panelSlots.get(slotKey)
    if (occupant) {
      console.error(
        `[features] panel 槽位 "${slotKey}" 已被 "${occupant}" 占用，跳过 "${definition.id}"`
      )
      continue
    }
    panelSlots.set(slotKey, definition.id)
    panelByFeature.set(definition.id, {
      featureId: definition.id,
      host: panel.host,
      slot: panel.slot,
      order: panel.order,
      label: panel.label
    })
  }

  return { panelByFeature, panelSlots }
}

/** 由页面定义生成顶部 / 底部导航。任何声明 panel 的页面（内置或插件）都不进导航。 */
export function buildNavigation(definitions: readonly FeaturePageDefinition[]): {
  top: FeatureNavItem[]
  bottom: FeatureNavItem[]
} {
  const items: FeatureNavItem[] = definitions
    .filter((definition) => definition.showInNav && !definition.manifest.panel)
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

/** 默认页：显式声明 default 的页面优先，否则取导航第一项，最后取第一个注册页。 */
export function getInitialPageId(definitions: readonly FeaturePageDefinition[]): string {
  const declared = definitions
    .filter((definition) => definition.defaultPage === true)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const visibleDeclared = declared.find((definition) => definition.showInNav)
  const declaredPick = visibleDeclared ?? declared[0]
  if (declaredPick) return declaredPick.id

  const navigation = buildNavigation(definitions)
  return navigation.top[0]?.id ?? navigation.bottom[0]?.id ?? definitions[0]?.id ?? ''
}

export function findPageDefinition(
  id: string,
  definitions: readonly FeaturePageDefinition[]
): FeaturePageDefinition | undefined {
  return definitions.find((definition) => definition.id === id)
}

/** 传入 id 仍存在则保留（含隐藏页），否则回退到默认页 / 第一个可用页；空注册表返回空串。 */
export function resolvePageId(
  preferred: string | null | undefined,
  definitions: readonly FeaturePageDefinition[]
): string {
  if (preferred && findPageDefinition(preferred, definitions)) return preferred
  return getInitialPageId(definitions)
}

/** 只读页面元数据：内置与插件统一从 manifest 取 description，panel 信息来自当前快照重算。 */
export function listRegisteredPages(
  definitions: readonly FeaturePageDefinition[],
  claims: PanelClaims = computePanelClaims(definitions)
): FeaturePageInfo[] {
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
    description: definition.manifest.description,
    panel: claims.panelByFeature.get(definition.id)
  }))
}

/** 宿主页可装配的 panel 元数据，按 order 升序（同 order 按页面 id 字典序）。 */
export function listPanels(
  host: string,
  definitions: readonly FeaturePageDefinition[],
  claims: PanelClaims = computePanelClaims(definitions)
): FeaturePanelInfo[] {
  return [...claims.panelByFeature.values()]
    .filter((info) => info.host === host)
    .sort((a, b) => a.order - b.order || a.featureId.localeCompare(b.featureId))
}

export interface FeatureRegistry {
  subscribe(listener: () => void): () => void
  getPageDefinitions(): readonly FeaturePageDefinition[]
  upsertPlugin(manifest: FeaturePageDefinition['manifest'], uiUrl: string, revision: string): void
  removePlugin(id: string): void
  listPluginIds(): string[]
}

function isAllowedPluginUrl(pluginId: string, uiUrl: string): boolean {
  try {
    const url = new URL(uiUrl)
    return (
      url.protocol === 'vt-plugin:' &&
      url.hostname === pluginId &&
      url.pathname.startsWith('/ui/') &&
      url.pathname.endsWith('.js') &&
      !url.pathname.includes('..') &&
      !url.pathname.includes('\\')
    )
  } catch {
    return false
  }
}

export function createFeatureRegistry(
  builtins: readonly FeaturePageDefinition[]
): FeatureRegistry {
  const builtinList = [...builtins]
  const builtinIds = new Set(builtinList.map((definition) => definition.id))
  const plugins = new Map<string, FeaturePageDefinition>()
  const pluginUrls = new Map<string, string>()
  const listeners = new Set<() => void>()

  const rebuild = (): FeaturePageDefinition[] =>
    [...builtinList, ...plugins.values()].sort(
      (a, b) => a.order - b.order || a.id.localeCompare(b.id)
    )

  let snapshot: FeaturePageDefinition[] = rebuild()

  const emit = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[features] 注册表订阅者抛错：', error)
      }
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    getPageDefinitions() {
      return snapshot
    },

    upsertPlugin(manifest, uiUrl, revision) {
      const id = manifest?.id
      if (typeof id !== 'string' || !PLUGIN_ID_PATTERN.test(id)) {
        console.warn('[plugins] 忽略 id 非法的插件清单')
        return
      }
      if (builtinIds.has(id)) {
        console.warn(`[plugins] 插件 "${id}" 与内置积木重名，已忽略（内置优先）`)
        return
      }
      if (typeof revision !== 'string' || revision.trim().length === 0) {
        console.warn(`[plugins] 插件 "${id}" 缺少 revision，已忽略`)
        return
      }
      if (!isAllowedPluginUrl(id, uiUrl)) {
        console.warn(`[plugins] 插件 "${id}" 的 UI 入口 URL 非法，已忽略：${String(uiUrl)}`)
        return
      }

      const existing = plugins.get(id)
      if (existing && existing.revision === revision && pluginUrls.get(id) === uiUrl) {
        return
      }

      const definition: FeaturePageDefinition = {
        source: 'plugin',
        revision,
        id,
        title: manifest.title,
        navLabel: navLabel(manifest.nav, manifest.title),
        icon: manifest.icon,
        order: manifest.order,
        section: navSection(manifest.nav),
        showInNav: navVisible(manifest.nav),
        defaultPage: manifest.default === true,
        manifest,
        loadPage: async () => {
          const mod = await import(/* @vite-ignore */ uiUrl)
          return toPageComponent(mod, id)
        }
      }

      plugins.set(id, definition)
      pluginUrls.set(id, uiUrl)
      snapshot = rebuild()
      emit()
    },

    removePlugin(id) {
      if (builtinIds.has(id)) return
      if (!plugins.delete(id)) return
      pluginUrls.delete(id)
      snapshot = rebuild()
      emit()
    },

    listPluginIds() {
      return [...plugins.keys()].sort((a, b) => a.localeCompare(b))
    }
  }
}