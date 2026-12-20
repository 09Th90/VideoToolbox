
/**
 * 下载积木的唯一宿主服务边界。
 *
 * 只有本文件可以碰 SubtitleApi / MediaApi（components / hooks 一律不得出现
 * window.*、Node / Electron 或兄弟积木 import）。所有调用返回服务原意信封；
 * 桥缺失、宿主未实现媒体通道或 IPC 异常时返回可读失败，绝不伪造成功。
 */
import type {
  MediaApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type {
  DownloadCancelOptions,
  DownloadCancelResult,
  DownloadProbeResult,
  DownloadRunResult,
  DownloadStartOptions
} from '../../../../shared/contracts/media'
import type {
  SettingsGetResult,
  SettingsPatchResult
} from '../../../../shared/contracts/settings'

type FullApi = SubtitleApi & MediaApi

const MEDIA_METHODS: Array<keyof MediaApi> = [
  'downloadProbe',
  'downloadStart',
  'downloadCancel',
  'mergeRun',
  'splitRun'
]

/**
 * 宿主 preload 是否已实现媒体通道（P2 起 window.api 为 SubtitleApi & MediaApi，
 * 但 FeaturePageProps.api 按 SubtitleApi 声明——直接渲染 / 旧宿主可能缺方法）。
 * 返回 null 表示可用，否则返回可读文案。
 */
export function mediaHostIssue(api: SubtitleApi): string | null {
  const candidate = api as SubtitleApi & Partial<MediaApi>
  const missing = MEDIA_METHODS.filter((method) => typeof candidate[method] !== 'function')
  if (missing.length === 0) return null
  return `宿主未提供媒体服务方法：${missing.join(' / ')}；相关功能不可用。`
}

function asFullApi(api: SubtitleApi): FullApi {
  return api as FullApi
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* ---------------- download ---------------- */

/** download-probe：URL 画质探测（≥720p，height 降序，第一档推荐）。 */
export async function probeQualities(api: SubtitleApi, url: string): Promise<DownloadProbeResult> {
  if (mediaHostIssue(api)) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'host-not-ready', message: '宿主未提供 download:probe；本次未执行。', detail: null, retryable: false }
    }
  }
  try {
    return await asFullApi(api).downloadProbe(url)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      error: { code: 'engine-error', message: '画质检测调用失败：' + errorText(error), detail: null, retryable: false }
    }
  }
}

/** download-start：Promise 只在任务终态 resolve；运行期进度走 scope=download 事件。 */
export async function startDownload(
  api: SubtitleApi,
  options: DownloadStartOptions
): Promise<DownloadRunResult> {
  if (mediaHostIssue(api)) {
    return {
      ok: false,
      status: 'failed',
      jobId: options.jobId || '',
      error: { code: 'host-not-ready', message: '宿主未提供 download:start；本次未执行。', detail: null, retryable: false }
    }
  }
  try {
    return await asFullApi(api).downloadStart(options)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      jobId: options.jobId || '',
      error: { code: 'engine-error', message: '下载任务调用失败：' + errorText(error), detail: null, retryable: false }
    }
  }
}

/** download-cancel：排队 / 运行中统一经此取消；幂等，not-running 不报错。 */
export async function cancelDownload(
  api: SubtitleApi,
  options: DownloadCancelOptions
): Promise<DownloadCancelResult> {
  if (mediaHostIssue(api)) {
    return {
      ok: false,
      status: 'failed',
      jobId: options.jobId || '',
      error: { code: 'host-not-ready', message: '宿主未提供 download:cancel；本次未执行。', detail: null, retryable: false }
    }
  }
  try {
    return await asFullApi(api).downloadCancel(options)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      jobId: options.jobId || '',
      error: { code: 'engine-error', message: '取消任务调用失败：' + errorText(error), detail: null, retryable: false }
    }
  }
}

/* ---------------- settings（保存位置） ---------------- */

/** settings:get → dirs.download 快照值；宿主缺方法或服务失败时如实返回 null。 */
export async function readDownloadDir(api: SubtitleApi): Promise<string | null> {
  if (typeof api.settingsGet !== 'function') return null
  try {
    const result: SettingsGetResult = await api.settingsGet()
    if (!result.ok || !result.snapshot) return null
    const dir = result.snapshot.dirs?.download
    return typeof dir === 'string' && dir.trim() ? dir.trim() : null
  } catch {
    return null
  }
}

/** settings:patch 写回 dirs.download；返回成功与否与错误文案（不伪造成功）。 */
export async function saveDownloadDir(
  api: SubtitleApi,
  path: string
): Promise<{ ok: boolean; error?: string }> {
  if (typeof api.settingsPatch !== 'function') {
    return { ok: false, error: '宿主未提供 settings:patch；保存位置未写回。' }
  }
  try {
    const result: SettingsPatchResult = await api.settingsPatch({ dirs: { download: path } })
    if (!result.ok) return { ok: false, error: result.error || '保存位置写入失败。' }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: '保存位置写入失败：' + errorText(error) }
  }
}

/* ---------------- 剪贴板 ----------------
 * 粘贴链接 / 复制路径的共享实现已上移 lib/clipboard.ts（供 merge / split 复用，
 * 避免跨积木 import）。此处按本积木口径再导出。
 */
export { readClipboardText, writeClipboardText } from '../../lib/clipboard'
