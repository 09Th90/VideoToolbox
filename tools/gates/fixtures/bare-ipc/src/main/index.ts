
import { ipcMain } from 'electron'

ipcMain.handle('rogue:channel', () => 1)
