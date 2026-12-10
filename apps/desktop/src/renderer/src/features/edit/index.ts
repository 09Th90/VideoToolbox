// @version 4.22.5

/**
 * 编辑积木公共出口：页面组件与工作区类型。
 * 不暴露宿主通道名。
 */
export { default as EditFeaturePage, default } from './page'
export type { EditorWorkspace } from './hooks/useEditorWorkspace'
export type {
  AssStyle,
  ComposeInputs,
  ComposeStatus,
  DragCommit,
  EditLogScope,
  EditorAction,
  EditorApi,
  EditorCue,
  EditorMeta,
  EditorStats,
  EditorTransformResult,
  EditorUndoEntry,
  WaveformState
} from './types'
