// @version 4.22.5

// Spike 专用 preload（仅实验，非生产；不进 build/tsconfig）
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('spike', {
  send: (obj) => ipcRenderer.invoke('spike-cmd', obj),
  sendRect: (rect) => ipcRenderer.invoke('spike-rect', rect),
  quit: () => ipcRenderer.invoke('spike-quit'),
  onEvent: (cb) => ipcRenderer.on('spike-event', (_e, obj) => cb(obj)),
})
