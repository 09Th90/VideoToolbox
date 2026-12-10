// @version 4.22.5

/**
 * 功能：视频切片（split:run）。
 * Round13 起默认走进程内原生执行器（split-native.ts，照 Python split_video 口径）；
 * `VT_MEDIA_ENGINE=python` 可回退到 Python media-service。
 * partial 由适配层保留 result 并固定 error.code='partial'，绝不当作成功。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { splitRun } from '../../services/media-python'
import type { SplitRunOptions, SplitRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const splitHandlers = {
  [IPC_CHANNELS.splitRun]: async (
    _event,
    options: SplitRunOptions
  ): Promise<SplitRunResult> => splitRun(options, deps)
} satisfies FeatureIpcHandlers
