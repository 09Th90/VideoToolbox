// @version 4.26.1

/**
 * 主进程 → 渲染层的统一出口。
 *
 * `webContents.send` 在「渲染帧已经销毁」时会抛
 * `Render frame was disposed before WebFrameMain could be accessed`：
 * 渲染进程崩溃 / GPU 掉设备 / 页面重载 / 窗口关闭竞态都会命中。
 * 这类错误对上层没有意义，却会把真正的异常刷出控制台；这里统一兜底：
 * - 窗口或 webContents 已销毁：静默跳过
 * - 帧已销毁的竞态：丢弃这一帧（状态由各自的 status 全量接口兜底）
 * - 其他异常：保留一条 warn，不掩盖真实问题
 */
import type { BrowserWindow } from 'electron'

const FRAME_GONE = /Render frame was disposed|WebFrameMain|Object has been destroyed/i

export function sendToWindow(
  win: BrowserWindow | null | undefined,
  channel: string,
  payload: unknown
): void {
  if (!win || win.isDestroyed()) return
  const contents = win.webContents
  if (!contents || contents.isDestroyed()) return
  // 渲染进程崩溃后到整页重载前的窗口期：Electron 内部 send 会持续打印
  // `Error sending from webContents: Render frame was disposed...`，直接静默丢弃。
  if (contents.isCrashed()) return
  try {
    contents.send(channel, payload)
  } catch (error) {
    const message = (error as Error)?.message ?? String(error)
    if (FRAME_GONE.test(message)) return
    console.warn('[ipc] 发送渲染层事件失败：', message)
  }
}
