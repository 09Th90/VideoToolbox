
/**
 * 视频库积木的唯一宿主服务边界（Round8 A-2）。
 *
 * 壳层通过 FeaturePageProps.api 注入 preload 白名单，页面再把它交给本文件；
 * 页面本身不接触任何通道名。这里也不引用 Electron、Node 文件系统或渲染层 IPC 原语。
 *
 * 封装的真实通道：library:scan / library:thumbs / shell:open；
 * 目录浏览复用既有 settings:pickDirectory（只回填输入框，不写配置）。
 */
import type {
  LibraryApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type {
  LibraryOpenResult,
  LibraryScanResult,
  LibraryThumbsResult
} from '../../../../shared/contracts/library'
import type { PickDirectoryResult } from '../../../../shared/contracts/settings'

type FullApi = SubtitleApi & Partial<LibraryApi>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 扫描失败信封（宿主缺方法 / IPC 异常时如实返回，不伪造成功）。 */
function scanUnavailable(message: string): LibraryScanResult {
  return {
    ok: false,
    status: 'failed',
    error: { code: 'internal', message, detail: null, retryable: false }
  }
}

/** 缩略图失败信封。 */
function thumbsUnavailable(message: string): LibraryThumbsResult {
  return {
    ok: false,
    status: 'failed',
    error: { code: 'internal', message, detail: null, retryable: false }
  }
}

/** 打开动作失败信封。 */
function openUnavailable(message: string): LibraryOpenResult {
  return { ok: false, error: { code: 'internal', message } }
}

/** 积木对外暴露的服务方法（页面只依赖这一层）。 */
export interface LibraryApiBoundary {
  scan(folder: string): Promise<LibraryScanResult>
  thumbs(paths: string[]): Promise<LibraryThumbsResult>
  /** 系统默认播放器打开文件。 */
  openFile(path: string): Promise<LibraryOpenResult>
  /** 资源管理器定位并选中文件 / 文件夹。 */
  revealPath(path: string): Promise<LibraryOpenResult>
  /** 浏览选择目录；选中只回填输入框，不写回全局配置。 */
  browse(current: string): Promise<PickDirectoryResult>
}

export function createLibraryApi(bridge?: SubtitleApi): LibraryApiBoundary {
  const candidate = bridge as FullApi | undefined

  return {
    async scan(folder) {
      if (typeof candidate?.libraryScan !== 'function') {
        return scanUnavailable('宿主未提供 library:scan 通道；扫描不可用。')
      }
      try {
        return await candidate.libraryScan(folder)
      } catch (error) {
        return scanUnavailable('扫描调用失败：' + errorText(error))
      }
    },

    async thumbs(paths) {
      if (typeof candidate?.libraryThumbs !== 'function') {
        return thumbsUnavailable('宿主未提供 library:thumbs 通道；缩略图不可用。')
      }
      try {
        return await candidate.libraryThumbs(paths)
      } catch (error) {
        return thumbsUnavailable('缩略图调用失败：' + errorText(error))
      }
    },

    async openFile(path) {
      if (typeof candidate?.shellOpen !== 'function') {
        return openUnavailable('宿主未提供 shell:open 通道；无法打开文件。')
      }
      try {
        return await candidate.shellOpen({ path, reveal: false })
      } catch (error) {
        return openUnavailable('打开文件失败：' + errorText(error))
      }
    },

    async revealPath(path) {
      if (typeof candidate?.shellOpen !== 'function') {
        return openUnavailable('宿主未提供 shell:open 通道；无法定位目录。')
      }
      try {
        return await candidate.shellOpen({ path, reveal: true })
      } catch (error) {
        return openUnavailable('定位目录失败：' + errorText(error))
      }
    },

    async browse(current) {
      if (typeof candidate?.pickDirectory !== 'function') {
        return { ok: false, error: '宿主未提供目录选择通道。' }
      }
      try {
        return await candidate.pickDirectory({ title: '选择视频库文件夹', defaultPath: current.trim() || undefined })
      } catch (error) {
        return { ok: false, error: '目录选择失败：' + errorText(error) }
      }
    }
  }
}
