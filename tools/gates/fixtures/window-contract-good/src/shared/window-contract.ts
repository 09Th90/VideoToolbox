// @version 4.26.0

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

export const WINDOW_CONTRACT = {
  send: WINDOW_SEND_CHANNELS,
  event: WINDOW_EVENT_CHANNELS
} as const
