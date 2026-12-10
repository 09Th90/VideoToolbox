// @version 4.22.5

import { WINDOW_EVENT_CHANNELS, WINDOW_SEND_CHANNELS } from '../shared/window-contract'

const winControls: WinControlsApi = {
  minimize: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.minimize),
  toggleMaximize: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.toggleMaximize),
  close: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.close),
  startSystemMove: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.startSystemMove),
  snapTo: (zone) => ipcRenderer.send(WINDOW_SEND_CHANNELS.snapTo, zone),
  onMaximizedChange: (callback) => subscribeRaw(WINDOW_EVENT_CHANNELS.maximized, callback)
}
