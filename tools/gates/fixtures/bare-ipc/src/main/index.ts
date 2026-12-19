// @version 4.24.0

import { ipcMain } from 'electron'

ipcMain.handle('rogue:channel', () => 1)
