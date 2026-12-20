
/**
 * 功能：音画合并（merge:run）。
 * Round13 起默认走进程内原生执行器（merge-native.ts，照 Python merge_pair 口径）；
 * `VT_MEDIA_ENGINE=python` 可回退到 Python media-service。
 * partial 由适配层保留 result 并固定 error.code='partial'，绝不当作成功。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { mergeRun } from '../../services/media-python'
import { previewMergeNative } from '../../services/merge-native'
import type { MergePreviewResult, MergeRunOptions, MergeRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const mergeHandlers = {
  [IPC_CHANNELS.mergeRun]: async (
    _event,
    options: MergeRunOptions
  ): Promise<MergeRunResult> => mergeRun(options, deps),
  /** 只读配对预览：ffprobe 有界并发，不建目录、不写文件、不跑 ffmpeg。 */
  [IPC_CHANNELS.mergePreview]: async (
    _event,
    options: MergeRunOptions
  ): Promise<MergePreviewResult> => previewMergeNative(options, { ffprobe: undefined })
} satisfies FeatureIpcHandlers
