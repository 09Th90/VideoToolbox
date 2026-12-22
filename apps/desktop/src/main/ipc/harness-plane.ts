/**
 * 外部 harness 独立 IPC 平面（同 job / plugin 口径，不计入业务通道契约计数）。
 */
import { BrowserWindow, ipcMain } from 'electron'
import { HARNESS_COMMAND_CHANNEL, HARNESS_EVENT_CHANNELS } from '../../shared/harness-contract'
import { handleHarnessCommand, setHarnessEmitters } from '../harness'
import { sendToWindow } from '../services/window-send'

export function registerHarnessIpc(): void {
  setHarnessEmitters(
    (status) => {
      for (const win of BrowserWindow.getAllWindows()) {
        sendToWindow(win, HARNESS_EVENT_CHANNELS.status, status)
      }
    },
    (event) => {
      for (const win of BrowserWindow.getAllWindows()) {
        sendToWindow(win, HARNESS_EVENT_CHANNELS.log, event)
      }
    }
  )
  ipcMain.removeHandler(HARNESS_COMMAND_CHANNEL)
  ipcMain.handle(HARNESS_COMMAND_CHANNEL, (_event, input: unknown) => handleHarnessCommand(input))
}

export function unregisterHarnessIpc(): void {
  ipcMain.removeHandler(HARNESS_COMMAND_CHANNEL)
}
