// @version 4.22.5

/**
 * 功能：系统壳层打开（shell:open，Round8 A-2）。
 *
 * 跨功能壳层服务，不绑定任何导航页：
 * - reveal=true：资源管理器定位并选中目标（showItemInFolder）；
 * - reveal=false：系统默认程序打开（openPath，返回空字符串表示成功，非空为错误信息）。
 * 入参必须是绝对路径；非法入参返回错误信封，不触达系统壳。
 */
import fs from 'node:fs'
import path from 'node:path'
import { shell } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import type { LibraryOpenRequest, LibraryOpenResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { revealPath, settleFreshFile } from './reveal'

/** 可注入依赖：测试用假壳层，不弹真实系统窗口。 */
export interface ShellFeatureDeps {
  readonly openPath?: (path: string) => Promise<string>
  readonly showItemInFolder?: (fullPath: string) => void
}

function validateOpenPath(request: LibraryOpenRequest | undefined): string | null {
  if (!request || typeof request.path !== 'string') return null
  const trimmed = request.path.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) return null
  return trimmed
}

function notFound(target: string): LibraryOpenResult {
  return {
    ok: false,
    error: { code: 'not-found', message: '目标不存在，无法打开：' + target }
  }
}

export function createShellHandlers(deps: ShellFeatureDeps = {}): FeatureIpcHandlers {
  const openPath = deps.openPath ?? ((target: string) => shell.openPath(target))
  const reveal = deps.showItemInFolder ?? ((target: string) => shell.showItemInFolder(target))

  return {
    [IPC_CHANNELS.shellOpen]: async (_event, request: LibraryOpenRequest): Promise<LibraryOpenResult> => {
      const target = validateOpenPath(request)
      if (!target) {
        return {
          ok: false,
          error: { code: 'invalid-request', message: '打开路径必须是非空绝对路径。' }
        }
      }
      if (!fs.existsSync(target)) {
        return notFound(target)
      }

      if (request.reveal === true) {
        // 刚写完的文件先等 Shell 刷新目录；等完仍找不到就退化为打开所在目录。
        const result = await revealPath(target, { showItemInFolder: reveal, openPath })
        if (result === 'missing') return notFound(target)
        return { ok: true, reveal: true }
      }

      // 打开文件同样要避开「产物刚落盘」的竞态（ShellExecute 也会报路径不存在）。
      await settleFreshFile(target)
      const errorMessage = await openPath(target)
      if (errorMessage && errorMessage.length > 0) {
        return { ok: false, error: { code: 'open-failed', message: errorMessage } }
      }
      return { ok: true, reveal: false }
    }
  } satisfies FeatureIpcHandlers
}

export const shellHandlers = createShellHandlers()
