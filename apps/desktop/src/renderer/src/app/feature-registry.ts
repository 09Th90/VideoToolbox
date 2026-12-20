/**
 * 页面注册表入口：发现内置积木（import.meta.glob）+ 运行时插件 Store 门面。
 *
 * - 内置积木在模块加载时静态发现；插件通过 plugin-sync.ts 调用 upsertPlugin/removePlugin 热插拔；
 * - 对外提供 subscribe / getPageDefinitions；App 用 useSyncExternalStore 订阅后实时刷新；
 * - 所有查询函数默认读取当前快照，也支持显式传入 definitions。
 */
import { parseFeatureManifest } from './feature-manifest'
import {
  buildNavigation as buildNavigationFrom,
  computePanelClaims,
  createFeatureRegistry,
  findPageDefinition as findPageDefinitionIn,
  getInitialPageId as getInitialPageIdFrom,
  listPanels as listPanelsFrom,
  listRegisteredPages as listRegisteredPagesFrom,
  navLabel,
  navSection,
  navVisible,
  resolvePageId as resolvePageIdFrom,
  type FeatureRegistry
} from './feature-registry-core'
import type {
  FeatureNavItem,
  FeaturePageComponent,
  FeaturePageDefinition,
  FeaturePageInfo,
  FeaturePanelInfo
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
    throw new Error(`积木/插件 "${featureId}" 的入口必须默认导出 React 页面组件`)
  }
  return candidate as FeaturePageComponent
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
      revision: manifest.version ?? 'builtin',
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

const registry: FeatureRegistry = createFeatureRegistry(discoverFeaturePages())

export const subscribe = registry.subscribe
export const getPageDefinitions = registry.getPageDefinitions
export const upsertPlugin = registry.upsertPlugin
export const removePlugin = registry.removePlugin
export const listPluginIds = registry.listPluginIds

/** 由当前页面快照生成顶部 / 底部导航（panel 页面不进导航）。 */
export function buildNavigation(
  definitions: readonly FeaturePageDefinition[] = getPageDefinitions()
): { top: FeatureNavItem[]; bottom: FeatureNavItem[] } {
  return buildNavigationFrom(definitions)
}

/** 默认页：显式声明 default 的页面优先，否则取导航第一项，最后取第一个注册页。 */
export function getInitialPageId(
  definitions: readonly FeaturePageDefinition[] = getPageDefinitions()
): string {
  return getInitialPageIdFrom(definitions)
}

/** 解析可用的页面 id：传入 id 仍存在则保留，否则回退到默认页 / 第一个可用页。 */
export function resolvePageId(
  preferred: string | null | undefined,
  definitions: readonly FeaturePageDefinition[] = getPageDefinitions()
): string {
  return resolvePageIdFrom(preferred, definitions)
}

/** 只读页面元数据：内置与插件统一从 manifest 取 description / panel。 */
export function listRegisteredPages(
  definitions: readonly FeaturePageDefinition[] = getPageDefinitions()
): FeaturePageInfo[] {
  return listRegisteredPagesFrom(definitions)
}

/** 宿主页可装配的 panel 元数据，按 order 升序。 */
export function listPanels(
  host: string,
  definitions: readonly FeaturePageDefinition[] = getPageDefinitions()
): FeaturePanelInfo[] {
  return listPanelsFrom(host, definitions)
}

export function findPageDefinition(
  id: string,
  definitions: readonly FeaturePageDefinition[] = getPageDefinitions()
): FeaturePageDefinition | undefined {
  return findPageDefinitionIn(id, definitions)
}

/** 供测试 / 调试：当前快照的 panel 装配结果。 */
export function getPanelClaims(
  definitions: readonly FeaturePageDefinition[] = getPageDefinitions()
): ReturnType<typeof computePanelClaims> {
  return computePanelClaims(definitions)
}