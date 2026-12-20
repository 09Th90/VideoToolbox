
/**
 * live 实时字幕 + 悬浮窗独立平面契约（Round9 I7，口径同 player-contract.ts / pipeline-contract.ts）。
 *
 * - `live:command` 是业务 invoke 通道（计入 35 通道契约），签名定义在 ipc-contract.ts；
 *   动作 / 结果联合定义在 contracts/live.ts；
 * - `live:state` / `live:cues` / `live:log` 为独立事件平面：同 pipeline:state / pipeline:log 口径，
 *   **不进** IpcContract / IpcEventContract，不计入业务通道计数，也不进 PRELOAD_EVENT_CHANNELS 白名单闸门；
 * - `overlay:show / hide / set-click-through / set-font-size / move-to-bottom / resize-width /
 *   content-height / move-by` 为悬浮窗单向 send，`overlay:state` 为悬浮窗状态广播事件；
 *   同 win: / player:rect 口径，属独立窗口平面；
 * - 通道字面量只允许出现在本文件，main / preload 必须引用这里的常量。
 */
import type {
  LiveCuesEvent,
  LiveLogEvent,
  LiveStateEvent,
  OverlayState
} from './contracts/live'

/** 业务 invoke 通道（计入 35 通道契约）。 */
export const LIVE_INVOKE_CHANNEL = 'live:command' as const

/** 独立事件平面（不计业务通道，不进 IpcEventContract）。 */
export const LIVE_EVENT_CHANNELS = {
  state: 'live:state',
  cues: 'live:cues',
  log: 'live:log'
} as const

/** 悬浮窗独立窗口平面（同 win: / player:rect 口径，不计业务通道）。 */
export const OVERLAY_SEND_CHANNELS = {
  show: 'overlay:show',
  hide: 'overlay:hide',
  setClickThrough: 'overlay:set-click-through',
  setFontSize: 'overlay:set-font-size',
  moveToBottom: 'overlay:move-to-bottom',
  /** 宽度增量（拖左右边缘 / 页面按钮）；anchor 决定固定边。 */
  resizeWidth: 'overlay:resize-width',
  /** 渲染层实测内容高度（自动高度，防换行裁字）。 */
  contentHeight: 'overlay:content-height',
  /** 自绘拖动位移增量。 */
  moveBy: 'overlay:move-by'
} as const

export const OVERLAY_EVENT_CHANNELS = {
  state: 'overlay:state'
} as const

export type LiveEventChannel =
  (typeof LIVE_EVENT_CHANNELS)[keyof typeof LIVE_EVENT_CHANNELS]

export type OverlaySendChannel =
  (typeof OVERLAY_SEND_CHANNELS)[keyof typeof OVERLAY_SEND_CHANNELS]

export type OverlayEventChannel =
  (typeof OVERLAY_EVENT_CHANNELS)[keyof typeof OVERLAY_EVENT_CHANNELS]

/** 独立平面事件通道键清单（供门禁 / 测试读取；不含业务 live:command）。 */
export const LIVE_EVENT_LIST: readonly LiveEventChannel[] = [
  LIVE_EVENT_CHANNELS.state,
  LIVE_EVENT_CHANNELS.cues,
  LIVE_EVENT_CHANNELS.log
]

/** 悬浮窗平面通道键清单（send 8 + event 1）。 */
export const OVERLAY_CHANNEL_LIST: readonly (OverlaySendChannel | OverlayEventChannel)[] = [
  OVERLAY_SEND_CHANNELS.show,
  OVERLAY_SEND_CHANNELS.hide,
  OVERLAY_SEND_CHANNELS.setClickThrough,
  OVERLAY_SEND_CHANNELS.setFontSize,
  OVERLAY_SEND_CHANNELS.moveToBottom,
  OVERLAY_SEND_CHANNELS.resizeWidth,
  OVERLAY_SEND_CHANNELS.contentHeight,
  OVERLAY_SEND_CHANNELS.moveBy,
  OVERLAY_EVENT_CHANNELS.state
]

/** 事件载荷类型别名（冻结形状见 contracts/live.ts，本文件不改形状）。 */
export type { LiveStateEvent, LiveCuesEvent, LiveLogEvent, OverlayState }
