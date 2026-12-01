/**
 * 功能：视频库（library:scan / library:thumbs，Round8 A-2）。
 *
 * 扫描 / 抽帧全部在无 Qt Python library-service（A-1 落地），handler 只转发参数与事件；
 * 事件复用 subtitle:log / subtitle:progress（scope=library），不新增事件通道。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { libraryScan, libraryThumbs } from '../../services/library-python'
import type { LibraryScanResult, LibraryThumbsResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const libraryHandlers = {
  [IPC_CHANNELS.libraryScan]: async (_event, folder: string): Promise<LibraryScanResult> =>
    libraryScan(folder, deps),
  [IPC_CHANNELS.libraryThumbs]: async (_event, paths: string[]): Promise<LibraryThumbsResult> =>
    libraryThumbs(paths, deps)
} satisfies FeatureIpcHandlers
