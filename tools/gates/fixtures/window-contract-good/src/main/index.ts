// @version 4.22.5

import { WINDOW_EVENT_CHANNELS, WINDOW_SEND_CHANNELS } from '../shared/window-contract'

ipcMain.on(WINDOW_SEND_CHANNELS.minimize, () => mainWindow?.minimize())
ipcMain.on(WINDOW_SEND_CHANNELS.toggleMaximize, () => mainWindow?.maximize())
ipcMain.on(WINDOW_SEND_CHANNELS.close, () => mainWindow?.close())
mainWindow?.webContents.send(WINDOW_EVENT_CHANNELS.maximized, true)
