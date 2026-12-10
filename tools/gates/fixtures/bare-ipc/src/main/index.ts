// @version 4.22.5

import { ipcMain } from 'electron'

ipcMain.handle('rogue:channel', () => 1)
