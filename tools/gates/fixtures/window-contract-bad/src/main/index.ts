// @version 4.26.0

ipcMain.on('win:minimize', () => mainWindow?.minimize())
ipcMain.on('win:toggle-maximize', () => mainWindow?.maximize())
ipcMain.on('win:close', () => mainWindow?.close())
ipcMain.on('win:rogue', () => mainWindow?.hide())
mainWindow?.webContents.send('win:maximized', true)
