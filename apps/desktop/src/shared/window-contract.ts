// @version 4.22.5

/**
 * 窗口控制契约（独立窗口平面，不混入 20 个业务 invoke 通道）。
 *
 * - 5 个单向 send：最小化 / 最大化切换 / 关闭 / 进入系统拖动 / 贴靠到工作区；
 * - 1 个主 → 渲染事件：maximized 状态变化；
 * - 通道字面量只允许出现在本文件，main / preload 必须引用这里的常量，
 *   由门禁 `window-contract` 规则静态校验。
 */

export const WINDOW_SEND_CHANNELS = {
  minimize: 'win:minimize',
  toggleMaximize: 'win:toggle-maximize',
  close: 'win:close',
  startSystemMove: 'win:start-system-move',
  snapTo: 'win:snap-to'
} as const

export const WINDOW_EVENT_CHANNELS = {
  maximized: 'win:maximized'
} as const

export type WindowSendChannel = (typeof WINDOW_SEND_CHANNELS)[keyof typeof WINDOW_SEND_CHANNELS]
export type WindowEventChannel = (typeof WINDOW_EVENT_CHANNELS)[keyof typeof WINDOW_EVENT_CHANNELS]

/** maximized 事件载荷：窗口当前是否处于最大化。 */
export type WindowMaximizedPayload = boolean

/** 供门禁 / 测试读取的完整窗口平面（6 个通道）。 */
export const WINDOW_CONTRACT = {
  send: WINDOW_SEND_CHANNELS,
  event: WINDOW_EVENT_CHANNELS
} as const
