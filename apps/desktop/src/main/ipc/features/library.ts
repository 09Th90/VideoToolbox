
/**
 * 功能：视频库（library:scan / library:thumbs，Round8 A-2）。
 *
 * 仅走进程内原生执行器（library-native.ts，照 Python library-service 口径），无 Python 回退。
 * 事件复用 subtitle:log / subtitle:progress（scope=library），不新增事件通道。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { runLibraryScan, runLibraryThumbs, type LibraryNativeDeps } from '../../services/library-native'
import type {
  LibraryScanResult,
  LibraryThumbsResult
} from '../../../shared/contracts/library'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps: LibraryNativeDeps = { onLog: log, onProgress: progress }

export const libraryHandlers = {
  [IPC_CHANNELS.libraryScan]: async (_event, folder: string): Promise<LibraryScanResult> =>
    runLibraryScan(folder, deps),
  [IPC_CHANNELS.libraryThumbs]: async (_event, paths: string[]): Promise<LibraryThumbsResult> =>
    runLibraryThumbs(paths, deps)
} satisfies FeatureIpcHandlers
