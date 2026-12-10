// @version 4.22.5

/**
 * 首页积木的公共入口。
 * 自动发现由 app/feature-registry.ts 扫描 feature.json + page.tsx 完成；
 * 其他积木不需要、也不应该 import 本目录内部模块。
 */
export { HomeFeaturePage as HomePage } from './page'
export { createHomeApi, isHomeBridgeComplete, readHomeServiceAvailability, HOME_SERVICE_ROUTES } from './api'
export type {
  HomeApi,
  HomeCheckState,
  HomePickResult,
  HomePickedFile,
  HomeProbeResult,
  HomeServiceAvailability,
  HomeServiceKey,
  HomeServiceRoute,
  HomeServiceState,
  HomeStatusCheck,
  HomeStatusFeatures,
  HomeStatusLevel,
  HomeStatusReport
} from './types'
