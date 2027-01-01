/**
 * 字幕校准页的纯路径函数（渲染层不依赖 node:path）。
 *
 * 仅做字符串推导：给定源字幕绝对路径，给出同目录的默认输出路径 `<stem>.calib.srt`，
 * 供「输出路径 → 浏览…」的另存为对话框作为默认路径（必须是绝对路径）。
 */

/** Windows 盘符 / UNC 与 POSIX 绝对路径。 */
export function isAbsoluteLocalPath(value: string): boolean {
  const path = value.trim()
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('/')
}

/**
 * 由源字幕路径派生默认输出路径：同目录、`<去扩展名>.calib.srt`。
 * 源为空、相对路径或只有目录时返回 undefined（不伪造默认路径）。
 */
export function suggestCalibOutputPath(src: string): string | undefined {
  const value = src.trim()
  if (!value || !isAbsoluteLocalPath(value)) return undefined
  const sepIndex = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  if (sepIndex < 0) return undefined
  const dir = value.slice(0, sepIndex + 1)
  const base = value.slice(sepIndex + 1)
  if (!base) return undefined
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  if (!stem) return undefined
  return `${dir}${stem}.calib.srt`
}
