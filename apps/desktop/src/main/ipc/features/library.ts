// @version 4.22.5

/**
 * 功能：视频库（library:scan / library:thumbs，Round8 A-2）。
 *
 * Round13 起默认走进程内原生执行器（library-native.ts，照 Python library-service 口径）；
 * `VT_LIBRARY_ENGINE=python` 可回退到无 Qt Python library-service。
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
