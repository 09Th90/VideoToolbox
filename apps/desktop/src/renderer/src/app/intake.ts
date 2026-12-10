// @version 4.22.5

/**
 * 跨页任务带入（首页 → 视频处理 / 字幕处理）。
 *
 * 首页与原版 Qt 版一样只负责「分派」：不 import 兄弟积木，也不直接调用
 * 兄弟页面的 IPC。这里用一个最小的事件信箱：
 *   - 首页 emitDownloadUrl / emitSubtitleFiles；
 *   - 目标页挂载后 consume*() 取走一次（页面可能尚未挂载，所以先存后取）。
 * 只传路径 / URL，不传任何业务状态。
 */

const URL_KEY = 'vt:intake:url'
const FILES_KEY = 'vt:intake:files'
const EVENT = 'vt:intake'

let pendingUrl = ''
let pendingFiles: string[] = []

function notify(): void {
  window.dispatchEvent(new CustomEvent(EVENT))
}

export function emitDownloadUrl(url: string): void {
  pendingUrl = url.trim()
  notify()
}

export function emitSubtitleFiles(paths: string[]): void {
  const clean = paths.map((path) => path.trim()).filter(Boolean)
  if (clean.length === 0) return
  pendingFiles = [...pendingFiles.filter((path) => !clean.includes(path)), ...clean]
  notify()
}

export function consumeDownloadUrl(): string {
  const value = pendingUrl
  pendingUrl = ''
  return value
}

export function consumeSubtitleFiles(): string[] {
  const value = pendingFiles
  pendingFiles = []
  return value
}

/** 订阅信箱变化；返回取消订阅函数。 */
export function onIntake(handler: () => void): () => void {
  const listener = (): void => handler()
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}
