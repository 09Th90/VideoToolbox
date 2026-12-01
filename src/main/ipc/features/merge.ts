/**
 * 功能：音画合并（merge:run）。
 * 全部处理在 Python media-service（merge_pair 引擎），handler 只转发事件；
 * partial 由适配层保留 result 并固定 error.code='partial'，绝不当作成功。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { mergeRun } from '../../services/media-python'
import type { MergeRunOptions, MergeRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const mergeHandlers = {
  [IPC_CHANNELS.mergeRun]: async (
    _event,
    options: MergeRunOptions
  ): Promise<MergeRunResult> => mergeRun(options, deps)
} satisfies FeatureIpcHandlers
