// @version 4.24.0

/**
 * 功能：live 实时字幕（live:command，Round9 I7）。
 *
 * 8 个 op 经单条 invoke 通道下发（op 名点分）；handler 只转调 daemon 门面
 * `liveCommand(action)`，不在此文件做参数重校验之外的业务判断——
 * op 合法性由 LiveCommandAction 类型 + daemon 的 invalid-request 兜底。
 *
 * live:state / live:cues / live:log 为独立事件平面（见 shared/live-contract.ts），
 * 由 daemon 经主进程转发，不在本处理器表注册、不计业务通道。
 *
 * overlay:show / hide / set-click-through / set-font-size / move-to-bottom 为悬浮窗
 * 单向 send 平面（同 win: / player:rect 口径），overlay:state 为状态广播；
 * 同样不计入 35 个业务通道。
 */
import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { OVERLAY_SEND_CHANNELS } from '../../../shared/live-contract'
import { liveCommand } from '../../services/live-daemon'
import { getLiveOverlay } from '../../services/live-overlay'
import type { LiveCommandAction, LiveCommandResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

export const liveHandlers = {
  [IPC_CHANNELS.liveCommand]: (
    _event,
    action: LiveCommandAction
  ): Promise<LiveCommandResult> => liveCommand(action)
} satisfies FeatureIpcHandlers

/**
 * 悬浮窗独立平面监听：8 个单向 send 转 overlay 门面。
 * 穿透 / 字号 / 尺寸 / 位置的状态由 overlay 记账并经 overlay:state 广播。
 */
export function registerOverlayIpc(): void {
  // 每个回调内懒解析当前单例：ensureLiveOverlay() 可能在 IPC 注册之后才注入带日志
  // 依赖的单例；闭包不得提前捕获旧实例，否则命令与全窗广播订阅会落在两个实例上。
  ipcMain.on(OVERLAY_SEND_CHANNELS.show, () => getLiveOverlay().show())
  ipcMain.on(OVERLAY_SEND_CHANNELS.hide, () => getLiveOverlay().hide())
  ipcMain.on(OVERLAY_SEND_CHANNELS.setClickThrough, (_event, enabled: unknown) => {
    getLiveOverlay().setClickThrough(enabled === true)
  })
  ipcMain.on(OVERLAY_SEND_CHANNELS.setFontSize, (_event, delta: unknown) => {
    getLiveOverlay().setFontSize(typeof delta === 'number' ? delta : 0)
  })
  ipcMain.on(OVERLAY_SEND_CHANNELS.moveToBottom, () => getLiveOverlay().moveToBottom())
  ipcMain.on(OVERLAY_SEND_CHANNELS.resizeWidth, (_event, payload: unknown) => {
    const record =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
    const delta = Number(record?.delta)
    if (!Number.isFinite(delta)) return
    const anchor = record?.anchor
    getLiveOverlay().resizeWidth(
      delta,
      anchor === 'left' || anchor === 'right' ? anchor : 'center'
    )
  })
  ipcMain.on(OVERLAY_SEND_CHANNELS.contentHeight, (_event, height: unknown) => {
    const measured = Number(height)
    if (Number.isFinite(measured)) getLiveOverlay().setContentHeight(measured)
  })
  ipcMain.on(OVERLAY_SEND_CHANNELS.moveBy, (_event, payload: unknown) => {
    const record =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
    const dx = Number(record?.dx)
    const dy = Number(record?.dy)
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
    getLiveOverlay().moveBy(dx, dy)
  })
}
