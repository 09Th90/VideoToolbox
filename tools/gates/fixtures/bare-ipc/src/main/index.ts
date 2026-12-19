// @version 4.26.1

import { ipcMain } from 'electron'

ipcMain.handle('rogue:channel', () => 1)
