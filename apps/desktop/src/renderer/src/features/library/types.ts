// @version 4.22.5

/**
 * 视频库积木的本地类型。
 *
 * 页面组件签名统一使用 app/feature-types 的 FeaturePageProps（active/api/config/events）；
 * 本文件只描述积木内部的数据形状，不复制壳层类型。
 */
import type { LibraryVideoItem } from '../../../../shared/types'

/** 页面内提示级别。 */
export type LibraryNoticeKind = 'info' | 'success' | 'warning' | 'error'

export interface LibraryNotice {
  title: string
  message?: string
  kind?: LibraryNoticeKind
}

/**
 * 页面状态机（实测五态 + 初始空闲态）：
 * - idle      尚未触发扫描；
 * - scanning  扫描 / 缩略图请求进行中；
 * - invalid   目录无效（dir-not-found）；
 * - empty     扫描成功但没有视频文件；
 * - failed    扫描失败（scan-error / tool-missing / invalid-request / internal 等）；
 * - success   扫描成功且有视频条目。
 */
export type LibraryStatus = 'idle' | 'scanning' | 'invalid' | 'empty' | 'failed' | 'success'

/** 单张卡片的缩略图加载状态。 */
export type LibraryThumbState = 'pending' | 'loading' | 'loaded' | 'error'

/** 渲染层条目：扫描 DTO + 缩略图本地加载状态。 */
export interface LibraryEntry extends LibraryVideoItem {
  thumbState: LibraryThumbState
  /** 主进程读取缓存图后回传的 data URL；空时走渐变占位。 */
  thumbUrl: string | null
}

/** 由 config 口子（FeatureConfigApi.values）派生出的页面配置。 */
export interface LibraryBlockConfig {
  /** 视频库目录；空串表示尚未选择。 */
  folder: string
  title: string
  caption: string
}
