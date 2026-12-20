
/**
 * 功能：视频下载（download:probe / download:start / download:cancel）。
 * 探测直调 Python media-service 适配层；start / cancel 走主进程队列——
 * 排队取消由队列直接 resolve，运行中取消由队列转发到 download-cancel op
 * （ADR §5.3 / §7.1）；handler 只转发事件。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { getConfig } from '../../services/config'
import { registerDownloadConcurrencyApplier } from '../../services/download-concurrency'
import { DownloadQueueService } from '../../services/download-queue'
import { getJobManager } from '../../services/jobs'
import { downloadCancel, downloadProbe, downloadRun } from '../../services/media-python'
import { readSettingsStore } from '../../services/settings-store'
import type {
  DownloadCancelOptions,
  DownloadCancelResult,
  DownloadProbeResult,
  DownloadRunResult,
  DownloadStartOptions
} from '../../../shared/contracts/media'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

/** config.json 的并发上限；读不到时交给队列用默认 2。 */
function configuredConcurrency(): number | undefined {
  try {
    return getConfig().downloads.maxConcurrent
  } catch {
    return undefined
  }
}

/** 主进程唯一的下载队列实例：一个功能只装配一次，因此天然单例。 */
const downloadQueue = new DownloadQueueService({
  manager: getJobManager(),
  runner: downloadRun,
  canceler: downloadCancel,
  onLog: deps.onLog,
  onProgress: deps.onProgress,
  // 启动时先吃 config.json；设置页改动后由 config:set 热更新同一实例。
  configuredConcurrency: configuredConcurrency()
})

/** 把队列注册进无副作用的并发总线，供 config:set 热更新。 */
registerDownloadConcurrencyApplier((value) => downloadQueue.setMaxConcurrent(value))

/**
 * 解析本次下载的落盘目录。
 *
 * `download:start` 的 `dir: null` 语义是「用保存位置」；保存位置的真源已迁到
 * 原生 settings-store（`dirs.download`），Python 侧的 legacy `download_dir`
 * 不再同步。这里在主进程补桥：请求显式给目录就用它，否则读 settings-store。
 * 不补这一步，界面写着 `D:\原片`，引擎仍会落到 `data/downloads`。
 */
function effectiveDownloadDir(requested: string | null | undefined): string | null {
  const explicit = (requested || '').trim()
  if (explicit) return explicit
  try {
    return readSettingsStore().dirs.download.trim() || null
  } catch {
    return null
  }
}

export const downloadHandlers = {
  [IPC_CHANNELS.downloadProbe]: async (_event, url: string): Promise<DownloadProbeResult> =>
    downloadProbe(url, deps),
  [IPC_CHANNELS.downloadStart]: (_event, options: DownloadStartOptions): Promise<DownloadRunResult> =>
    downloadQueue.start({
      ...options,
      dir: effectiveDownloadDir(options?.dir)
    }),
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
