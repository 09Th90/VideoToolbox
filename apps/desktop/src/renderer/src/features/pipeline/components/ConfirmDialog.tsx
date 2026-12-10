// @version 4.22.5

/**
 * 二次确认框：清空进度前确认。文案明确说明不删除下载 / 产物文件。
 */
import { Btn, Modal } from '../../../ui/primitives'

interface ConfirmDialogProps {
  open: boolean
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({ open, busy, onCancel, onConfirm }: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      title="清空任务进度？"
      onClose={onCancel}
      footer={
        <>
          <Btn onClick={onCancel} disabled={busy}>取消</Btn>
          <Btn primary icon="trash" disabled={busy} onClick={onConfirm}>
            确认清空
          </Btn>
        </>
      }
    >
      <div className="pp-confirm-text">
        该操作只会移除流水线里的任务进度记录与排队状态，<strong>不会删除</strong>已下载的原片、字幕、封面或产物文件；
        在跑的阶段会在执行完成后自然收尾。
      </div>
    </Modal>
  )
}
