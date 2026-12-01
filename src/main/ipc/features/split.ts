/**
 * 功能：视频切片（split:run）。
 * 全部处理在 Python media-service（split_video 引擎），handler 只转发事件；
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
