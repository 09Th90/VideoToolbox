/**
 * Job 独立 IPC 平面（同 player / pipeline 口径，不进入业务通道契约计数）。
 *
 * - invoke：`job:command`（list / get / cancel / pause / resume / retry）
 * - event：`job:event`（快照更新，向所有存活窗口广播）
 *
 * 命令处理委托给纯函数 `handleJobCommand(manager, input)`，本文件只负责 Electron 挂载与广播。
 */
import { BrowserWindow, ipcMain } from 'electron'
import { JOB_COMMAND_CHANNEL, JOB_EVENT_CHANNELS } from '../../shared/job-contract'
import { sendToWindow } from '../services/window-send'
import { getJobManager } from '../services/jobs'
import { handleJobCommand } from '../services/jobs/job-manager'

export function registerJobIpc(): void {
  const manager = getJobManager()
  manager.setEmitter((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      sendToWindow(win, JOB_EVENT_CHANNELS.event, event)
    }
  })
  ipcMain.removeHandler(JOB_COMMAND_CHANNEL)
  ipcMain.handle(JOB_COMMAND_CHANNEL, (_event, input: unknown) => handleJobCommand(manager, input))
}

export function unregisterJobIpc(): void {
  ipcMain.removeHandler(JOB_COMMAND_CHANNEL)
}