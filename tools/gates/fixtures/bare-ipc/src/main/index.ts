// @version 4.25.0

import { ipcMain } from 'electron'

ipcMain.handle('rogue:channel', () => 1)
