/**
 * 编辑日志抽屉：默认收起，由状态栏「日志」按钮展开/收起，展示 edit 范围日志。
 */
import { LogView } from '../../../ui/primitives'
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'

interface EditLogDrawerProps {
  open: boolean
  workspace: EditorWorkspace
  onClose: () => void
}

export function EditLogDrawer({ open, workspace, onClose }: EditLogDrawerProps) {
  if (!open) return null
  return (
    <div className="ed-log-drawer" data-testid="edit-log-drawer">
      <div className="ed-log-head">
        <span className="ps-title">编辑日志</span>
        <button type="button" className="ed-tl-btn" title="收起日志" onClick={onClose}>
          收起
        </button>
      </div>
      <LogView entries={workspace.logs.edit} height={140} />
    </div>
  )
}
