
/**
 * 积木骨架对 App.tsx 暴露的唯一入口。
 * App 只认识这里导出的注册表 / 导航 / 挂载点，不直接接触 features 目录。
 */
export {
  buildNavigation,
  findPageDefinition,
  getInitialPageId,
  getPageDefinitions,
  getPanelClaims,
  listPanels,
  listPluginIds,
  listRegisteredPages,
  removePlugin,
  resolvePageId,
  subscribe,
  upsertPlugin
} from './feature-registry'
export { FeaturePageHost, forgetLazyPage } from './feature-page'
export { createFeatureEvents } from './feature-events'
export { useFeatureConfig } from './feature-config'
export { parseFeatureManifest, parsePluginManifest } from './feature-manifest'
export {
  confirmCloseGuard,
  dismissCloseGuard,
  getCloseGuardSnapshot,
  requestCloseGuard,
  subscribeCloseGuard
} from './close-guard'
export type { CloseGuardRequest } from './close-guard'

export type {
  FeatureConfigApi,
  FeatureEventsApi,
  FeatureManifest,
  FeatureNavItem,
  FeaturePageComponent,
  FeaturePageDefinition,
  FeaturePageInfo,
  FeaturePageProps,
  FeaturePanelInfo,
  FeaturePanelManifest,
  FeaturePluginContext,
  FeatureServiceRequirement,
  FeatureShellContext,
  FeatureSource,
  PageDefinition
} from './feature-types'
