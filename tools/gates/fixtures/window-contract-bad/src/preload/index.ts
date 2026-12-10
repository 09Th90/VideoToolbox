// @version 4.22.5

const winControls: WinControlsApi = {
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  close: () => ipcRenderer.send('win:close'),
  minimizeAgain: () => ipcRenderer.send('win:rogue')
}
