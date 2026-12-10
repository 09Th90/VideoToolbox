// @version 4.22.5

import type { LibraryBlockConfig } from './types'

/** 默认标题与说明保持与 Qt 视频库页面一致。 */
const DEFAULT_TITLE = '视频库'
const DEFAULT_CAPTION = '打开软件自动加载；缩略图自动生成并缓存；单击卡片播放，右键打开所在文件夹'

/**
 * 生成页面配置。宿主（兼容层或自动发现壳）只需传入全局配置里的目录；
 * 页面只读 dirs.download 作为初始目录，不写回全局配置。
 */
export function createLibraryConfig(overrides: Partial<LibraryBlockConfig> = {}): LibraryBlockConfig {
  return {
    folder: (overrides.folder || '').trim(),
    title: overrides.title ?? DEFAULT_TITLE,
    caption: overrides.caption ?? DEFAULT_CAPTION
  }
}
