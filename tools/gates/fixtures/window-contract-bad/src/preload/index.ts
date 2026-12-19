// @version 4.26.1

const winControls: WinControlsApi = {
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  close: () => ipcRenderer.send('win:close'),
  minimizeAgain: () => ipcRenderer.send('win:rogue')
}
