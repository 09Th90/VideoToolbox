import { WINDOW_EVENT_CHANNELS, WINDOW_SEND_CHANNELS } from '../shared/window-contract'

const winControls: WinControlsApi = {
  minimize: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.minimize),
  toggleMaximize: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.toggleMaximize),
  close: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.close),
  onMaximizedChange: (callback) => subscribeRaw(WINDOW_EVENT_CHANNELS.maximized, callback)
}
