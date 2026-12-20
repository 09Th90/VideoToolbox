/**
 * 功能：视频切片（split:run）。
 * Round13 起默认走进程内原生执行器（split-native.ts，照 Python split_video 口径）；
 * `VT_MEDIA_ENGINE=python` 可回退到 Python media-service。
 * 统一经 JobManager（pool=split，默认并发 1）：运行中取消走 `job:command cancel`；
 * partial 由适配层保留 result 并固定 error.code='partial'，绝不当作成功。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { getJobManager } from '../../services/jobs'
import { runSplitJob } from '../../services/job-adapters/split'
import type { SplitRunOptions, SplitRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const splitHandlers = {
  [IPC_CHANNELS.splitRun]: async (
    _event,
    options: SplitRunOptions
  ): Promise<SplitRunResult> =>
    runSplitJob(options, { manager: getJobManager(), mediaDeps: deps })
} satisfies FeatureIpcHandlers