// @version 4.22.5

/**
 * 功能：媒体信息探测（info:probe）。
 *
 * 路径校验（本地文件 / 拒绝 URL / 必须存在）在 services/info.ts 里完成，
 * 校验失败时不会启动 Python。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { probeMedia } from '../../services/info'
import type { MediaProbeResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

/** 可注入依赖：测试用假服务，不启动真实 Python / ffprobe。 */
export interface InfoFeatureDeps {
  readonly probeMedia?: (path: string) => Promise<MediaProbeResult>
}

export function createInfoHandlers(deps: InfoFeatureDeps = {}): FeatureIpcHandlers {
  const probe = deps.probeMedia ?? ((path: string) => probeMedia(path))
  return {
    [IPC_CHANNELS.infoProbe]: (_event, path) => probe(path)
  } satisfies FeatureIpcHandlers
}

export const infoHandlers = createInfoHandlers()
