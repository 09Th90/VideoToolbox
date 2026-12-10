// @version 4.22.5

/**
 * 资源管理器定位/打开前的「新文件缓冲」。
 *
 * 背景（2026-12-05 两次实测）：字幕产物刚写完的同一秒调用系统壳层
 * （showItemInFolder / ShellExecute），资源管理器还没收到目录变更通知，
 * Windows 会弹「指定路径不存在。请检查路径，然后再试一次。」——文件本身是好的，
 * 只是 Shell 视图慢了一拍。
 *
 * 口径：
 * - 刚写入（mtime 距今 < FRESH_FILE_WINDOW_MS）先等一小会，再交给 Shell；
 * - reveal 时若等待后文件已被移走/改名，退化为打开所在目录，不把假报错抛给用户；
 * - 目录也不存在才返回 missing，由调用方按「目标不存在」报错。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 视为「刚写入」的时间窗：覆盖引擎落盘到资源管理器刷新目录的间隔。 */
export const FRESH_FILE_WINDOW_MS = 2000

/** 交给 Shell 前的缓冲时长；一次目录变更通知通常几十毫秒内到达。 */
export const SHELL_SETTLE_MS = 400

export interface SettleDeps {
  /** 测试注入：等待实现；默认 setTimeout。 */
  readonly delay?: (ms: number) => Promise<void>
  /** 测试注入：当前时间；默认 Date.now。 */
  readonly now?: () => number
}

export interface RevealDeps extends SettleDeps {
  readonly showItemInFolder: (target: string) => void
  readonly openPath: (target: string) => Promise<string>
}

export type RevealResult = 'ok' | 'missing'

/** 文件是否刚刚写入（不存在或 stat 失败按「不新」处理）。 */
export function isFreshFile(target: string, now: number = Date.now()): boolean {
  try {
    const age = now - fs.statSync(target).mtimeMs
    // 允许小幅负值：文件时间戳精度/系统时钟取整，刚写完时可能比 now 早或晚几毫秒。
    return age < FRESH_FILE_WINDOW_MS && age > -FRESH_FILE_WINDOW_MS
  } catch {
    return false
  }
}

/** 新文件先等一拍，避免 Shell 还没看到它。 */
export async function settleFreshFile(target: string, deps: SettleDeps = {}): Promise<void> {
  const delay =
    deps.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = deps.now ?? (() => Date.now())
  if (isFreshFile(target, now())) await delay(SHELL_SETTLE_MS)
}

/** 在资源管理器里定位目标；等待后目标消失则退化为打开所在目录。 */
export async function revealPath(target: string, deps: RevealDeps): Promise<RevealResult> {
  await settleFreshFile(target, deps)
  if (fs.existsSync(target)) {
    deps.showItemInFolder(target)
    return 'ok'
  }
  const parent = path.dirname(target)
  if (parent !== target && fs.existsSync(parent)) {
    const error = await deps.openPath(parent)
    return error ? 'missing' : 'ok'
  }
  return 'missing'
}
