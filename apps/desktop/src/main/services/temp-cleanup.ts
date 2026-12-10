// @version 4.22.5

/**
 * 临时目录残渣清理：只删本应用前缀（默认 `vt-` / `vt_`）且超过保留期的条目。
 *
 * 背景：任务中断（取消 / 崩溃 / 测试失败）会在临时目录留下工作目录，
 * 单个目录可能包含整段视频或声纹模型。启动后异步扫一遍，避免长期占用磁盘；
 * 仅按名前缀与修改时间判断，不碰其他程序的临时文件。
 */
import fs from 'node:fs'
import path from 'node:path'

export interface TempCleanupOptions {
  /** 待扫描目录，按顺序处理；不存在的目录直接跳过。 */
  dirs: string[]
  /** 归本应用所有的文件名前缀（大小写不敏感）。 */
  prefixes?: string[]
  /** 保留期：修改时间在此时长内的条目视为可能仍在用，跳过。默认 24h。 */
  minAgeMs?: number
  /** 单次最多删除的条目数，防止启动时长时间扫盘。默认 200。 */
  maxEntries?: number
  /** 测试注入的当前时间。 */
  now?: number
}

export interface TempCleanupResult {
  /** 命中前缀的条目数。 */
  scanned: number
  deleted: number
  failed: number
  /** 命中前缀但仍在保留期内，主动跳过。 */
  skippedTooNew: number
}

export const DEFAULT_TEMP_PREFIXES = ['vt-', 'vt_']

export function isTempResidue(name: string, prefixes: string[] = DEFAULT_TEMP_PREFIXES): boolean {
  const lower = name.toLowerCase()
  return prefixes.some((prefix) => lower.startsWith(prefix.toLowerCase()))
}

export async function cleanupTempResidue(options: TempCleanupOptions): Promise<TempCleanupResult> {
  const prefixes = options.prefixes ?? DEFAULT_TEMP_PREFIXES
  const minAgeMs = options.minAgeMs ?? 24 * 60 * 60 * 1000
  const maxEntries = options.maxEntries ?? 200
  const now = options.now ?? Date.now()
  const result: TempCleanupResult = { scanned: 0, deleted: 0, failed: 0, skippedTooNew: 0 }

  for (const dir of options.dirs) {
    if (!dir) continue
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (result.deleted >= maxEntries) return result
      if (!isTempResidue(entry.name, prefixes)) continue
      result.scanned += 1
      const target = path.join(dir, entry.name)
      try {
        const stat = await fs.promises.stat(target)
        if (now - stat.mtimeMs < minAgeMs) {
          result.skippedTooNew += 1
          continue
        }
        await fs.promises.rm(target, { recursive: true, force: true })
        result.deleted += 1
      } catch {
        result.failed += 1
      }
    }
  }
  return result
}
