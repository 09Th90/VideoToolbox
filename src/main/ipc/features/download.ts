/**
 * 功能：视频下载（download:probe / download:start / download:cancel）。
 * 探测直调 Python media-service 适配层；start / cancel 走主进程队列——
 * 排队取消由队列直接 resolve，运行中取消由队列转发到 download-cancel op
 * （ADR §5.3 / §7.1）；handler 只转发事件。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { DownloadQueueService } from '../../services/download-queue'
import { downloadCancel, downloadProbe, downloadRun } from '../../services/media-python'
import type {
  DownloadCancelOptions,
  DownloadCancelResult,
  DownloadProbeResult,
  DownloadRunResult,
  DownloadStartOptions
} from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

/** 主进程唯一的下载队列实例：一个功能只装配一次，因此天然单例。 */
const downloadQueue = new DownloadQueueService({
  runner: downloadRun,
  canceler: downloadCancel,
  onLog: deps.onLog,
  onProgress: deps.onProgress
})

export const downloadHandlers = {
  [IPC_CHANNELS.downloadProbe]: async (_event, url: string): Promise<DownloadProbeResult> =>
    downloadProbe(url, deps),
  [IPC_CHANNELS.downloadStart]: (_event, options: DownloadStartOptions): Promise<DownloadRunResult> =>
    downloadQueue.start(options),
  [IPC_CHANNELS.downloadCancel]: (_event, options: DownloadCancelOptions): Promise<DownloadCancelResult> =>
    downloadQueue.cancel(options)
} satisfies FeatureIpcHandlers

/** 应用退出钩子：先取消全部任务（最多等 5s），再由外部杀进程树。 */
export function cancelAllDownloads(reason = '应用退出'): Promise<void> {
  return downloadQueue.cancelAll(reason)
}

/** 启动钩子：清理 24h 前的媒体任务目录。 */
export function cleanupMediaJobDirs(maxAgeMs?: number): Promise<number> {
  return downloadQueue.cleanupExpiredJobs(maxAgeMs)
}
