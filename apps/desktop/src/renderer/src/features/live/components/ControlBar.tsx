// @version 4.22.5

/**
 * 控制条：开始 / 停止 / 悬浮窗显隐 / 打开输出目录。
 * 启停互斥，音源与设备控件在运行中由选择器层禁用。
 */
import { Btn } from '../../../ui/primitives'

interface ControlBarProps {
  running: boolean
  busy: boolean
  overlayVisible: boolean
  overlayAvailable: boolean
  outDirAvailable: boolean
  outDirReason: string
  onStart: () => void
  onStop: () => void
  onToggleOverlay: () => void
  onOpenDir: () => void
}

export function ControlBar({
  running,
  busy,
  overlayVisible,
  overlayAvailable,
  outDirAvailable,
  outDirReason,
  onStart,
  onStop,
  onToggleOverlay,
  onOpenDir
}: ControlBarProps) {
  return (
    <div className="lv-row lv-actions">
      <Btn primary icon="play" disabled={running || busy} onClick={onStart}>
        开始
      </Btn>
      <Btn icon="pause" disabled={!running || busy} onClick={onStop}>
        停止
      </Btn>
      <Btn
        icon="eye"
        disabled={!overlayAvailable}
        title={overlayAvailable ? undefined : '悬浮窗平面不可用'}
        onClick={onToggleOverlay}
      >
        {overlayVisible ? '隐藏悬浮窗' : '显示悬浮窗'}
      </Btn>
      <Btn
        icon="folder"
        disabled={!outDirAvailable}
        title={outDirAvailable ? undefined : outDirReason}
        onClick={onOpenDir}
      >
        打开输出目录
      </Btn>
    </div>
  )
}
