// @version 4.22.5

/**
 * 字幕积木公共出口：页面组件与工作区类型。
 * 不导出旧 pages/subtitle 的任何实现，也不暴露宿主通道名。
 */
export { default as SubtitleFeaturePage, default } from './page'
export type { SubtitleWorkspace } from './hooks/useSubtitleWorkspace'
export type { ComposeInputs, ComposeMode, ComposeStatus, SubtitlePaneId } from './types'
