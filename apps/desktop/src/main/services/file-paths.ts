// @version 4.22.5

/**
 * 文件名辅助（从旧 TS 引擎抽出的纯路径逻辑，避免生产代码继续 import 引擎）。
 * 规则与旧实现一致：目标存在时追加 (2)/(3)…，保留扩展名。
 */
import fs from 'node:fs'
import path from 'node:path'

export function uniquePath(target: string): string {
  if (!fs.existsSync(target)) return target
  const ext = path.extname(target)
  const stem = target.slice(0, target.length - ext.length)
  let n = 2
  while (fs.existsSync(stem + '(' + n + ')' + ext)) n++
  return stem + '(' + n + ')' + ext
}

/** 字幕文件默认输出：同目录、同名加后缀。 */
export function siblingOutput(src: string, suffix: string): string {
  const ext = path.extname(src)
  return path.join(path.dirname(src), path.basename(src, ext) + suffix + (ext || '.srt'))
}
