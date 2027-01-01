
/**
 * 同步服务的生产装配（进程内单例）。
 *
 * 这里只做"把真实路径与配置接到 sync-service"，不含任何同步逻辑；
 * 需要真实通道的模块（设置页动作、校准作业、声纹、退出收口）统一从这里取。
 */
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { SyncChannel } from '../../shared/contracts/settings'
import { resolveCalibRuntime } from './calib-runtime'
import { resolvePythonDataRoot } from './calib-migration'
import { programRoot } from './portable-paths'
import { getConfig } from './config'
import { createSyncService, type SyncService } from './sync-service'

let cached: SyncService | null = null

/** 「自动上传」开关：沿用 update.autoSync（缺省开），语义在 v2 起改为只管自动上传。 */
export function autoUploadEnabled(): boolean {
  try {
    const config = getConfig()
    return config.update?.autoSync !== false
  } catch {
    return false
  }
}

export function getSyncService(): SyncService {
  if (cached) return cached
  const paths = resolveCalibRuntime({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    cwd: process.cwd()
  })
  const engineDataRoot = resolvePythonDataRoot(process.env) ?? undefined
  const newBridge = path.join(paths.baseDir, 'tools', 'python', 'sync_bridge.py')
  const legacyBridge = path.join(paths.baseDir, 'python', 'sync_bridge.py')
  cached = createSyncService({
    bridgePath: fs.existsSync(newBridge) || !fs.existsSync(legacyBridge) ? newBridge : legacyBridge,
    dataRoot: engineDataRoot,
    // 声纹模板落在程序目录（与转录页「声纹库」同一份）；远端收件箱 / 本机 client_id
    // 仍指向原来的数据根，保证已有同步副本和待传队列不断档。
    voiceprintDataRoot: programRoot(process.env),
    voiceprintRemoteRoot: engineDataRoot
      ? path.join(engineDataRoot, 'data', 'calib_sync_remote')
      : undefined,
    voiceprintStateDir: engineDataRoot ? path.join(engineDataRoot, 'data', 'vp_sync') : undefined,
    autoUpload: autoUploadEnabled
  })
  return cached
}

/** 测试/换引擎时清空单例。 */
export function resetSyncService(): void {
  cached = null
}

/** 同一通道的最小上传间隔：一轮校准会连发多个事件，避免反复拉起子进程。 */
const PUSH_MIN_INTERVAL_MS = 10_000
const inFlight = new Set<SyncChannel>()
const lastPushedAt = new Map<SyncChannel, number>()

/**
 * 后台上传（fire-and-forget）：校准收尾 / 声纹录入 / 退出收口共用。
 * 绝不抛出、绝不阻塞调用方；同一通道 10s 内只跑一次，失败只留一行主进程日志。
 */
export function pushInBackground(channel: SyncChannel, reason: string, timeoutMs?: number): void {
  if (!autoUploadEnabled()) return
  if (inFlight.has(channel)) return
  const nowMs = Date.now()
  if (nowMs - (lastPushedAt.get(channel) ?? 0) < PUSH_MIN_INTERVAL_MS) return
  inFlight.add(channel)
  lastPushedAt.set(channel, nowMs)
  try {
    const service = getSyncService()
    void service
      .push(channel, timeoutMs)
      .then((result) => {
        if (!result.ok) console.warn(`[sync] ${reason} 上传跳过：${result.message}`)
      })
      .catch((error: unknown) => {
        console.warn(`[sync] ${reason} 上传异常：`, error instanceof Error ? error.message : error)
      })
      .finally(() => inFlight.delete(channel))
  } catch (error) {
    inFlight.delete(channel)
    console.warn(`[sync] ${reason} 无法启动同步服务：`, error instanceof Error ? error.message : error)
  }
}

/** 退出收口：两条通道各给一次限时机会，返回 Promise 供 allSettled 等待。 */
export async function pushAllOnQuit(): Promise<void> {
  if (!autoUploadEnabled()) return
  try {
    await getSyncService().pushAll(3_000)
  } catch (error) {
    console.warn('[sync] 退出上传失败：', error instanceof Error ? error.message : error)
  }
}
