// @version 4.26.0

import { ipcMain } from 'electron'

ipcMain.handle('rogue:channel', () => 1)
