// @version 4.22.5

/**
 * 视频库积木的公共入口。
 * 自动发现由 app/feature-registry.ts 扫描 feature.json + page.tsx 完成；
 * 旧登记与兼容层已在集成轮移除，本目录现在是唯一入口。
 */
export { LibraryPage } from './page'
export { createLibraryApi } from './api'
export type { LibraryApiBoundary } from './api'
export { createLibraryConfig } from './config'
export type {
  LibraryBlockConfig,
  LibraryEntry,
  LibraryNotice,
  LibraryNoticeKind,
  LibraryStatus,
  LibraryThumbState
} from './types'
