
/**
 * 功能：音画合并（merge:run）。
 * 固定走进程内原生执行器（merge-native.ts），无 Python 回退。
 * partial 保留 result 并固定 error.code='partial'，绝不当作成功。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import {
  previewMergeNative,
  runMergeNative,
  type MergeNativeDeps
} from '../../services/merge-native'
import type {
  MergePreviewResult,
  MergeRunOptions,
  MergeRunResult
} from '../../../shared/contracts/media'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps: MergeNativeDeps = { onLog: log, onProgress: progress }

async function mergeRun(options: MergeRunOptions): Promise<MergeRunResult> {
  try {
    return await runMergeNative(options, deps)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: 'internal',
        message: `合并原生执行器异常：${error instanceof Error ? error.message : String(error)}`,
        detail: null,
        retryable: false
      }
    }
  }
}

export const mergeHandlers = {
  [IPC_CHANNELS.mergeRun]: async (
    _event,
    options: MergeRunOptions
  ): Promise<MergeRunResult> => mergeRun(options),
  /** 只读配对预览：ffprobe 有界并发，不建目录、不写文件、不跑 ffmpeg。 */
  [IPC_CHANNELS.mergePreview]: async (
    _event,
    options: MergeRunOptions
  ): Promise<MergePreviewResult> => previewMergeNative(options, { ffprobe: undefined })
} satisfies FeatureIpcHandlers
