/**
 * 插件独立 IPC 平面（口径同 job-plane.ts，不进入核心业务通道契约计数）。
 *
 * - invoke：plugin:command（list / invoke）
 * - event：plugin:event（added / updated / removed，向所有存活窗口广播）
 */
import { BrowserWindow, ipcMain } from 'electron'
import {
  PLUGIN_COMMAND_CHANNEL,
  PLUGIN_EVENT_CHANNELS
} from '../../shared/plugin-contract'
import { sendToWindow } from '../services/window-send'
import type { PluginManager } from '../services/plugin-manager'
import { handlePluginCommand } from './plugin-command'

export { handlePluginCommand } from './plugin-command'

export function registerPluginIpc(manager: PluginManager): void {
  manager.setChangeListener((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      sendToWindow(win, PLUGIN_EVENT_CHANNELS.changed, event)
    }
  })
  ipcMain.removeHandler(PLUGIN_COMMAND_CHANNEL)
  ipcMain.handle(PLUGIN_COMMAND_CHANNEL, (_event, input: unknown) =>
    handlePluginCommand(manager, input)
  )
}

export function unregisterPluginIpc(manager?: PluginManager): void {
  ipcMain.removeHandler(PLUGIN_COMMAND_CHANNEL)
  manager?.setChangeListener(null)
}