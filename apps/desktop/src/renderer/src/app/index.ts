// @version 4.22.5

/**
 * 积木骨架对 App.tsx 暴露的唯一入口。
 * App 只认识这里导出的注册表 / 导航 / 挂载点，不直接接触 features 目录。
 */
export {
  PAGE_DEFINITIONS,
  buildNavigation,
  findPageDefinition,
  getInitialPageId,
  listPanels,
  listRegisteredPages,
  resolvePageId
} from './feature-registry'
export { FeaturePageHost } from './feature-page'
export { createFeatureEvents } from './feature-events'
export { useFeatureConfig } from './feature-config'
export { parseFeatureManifest } from './feature-manifest'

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
  FeatureServiceRequirement,
  FeatureShellContext,
  PageDefinition
} from './feature-types'
