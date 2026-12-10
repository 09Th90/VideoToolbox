// @version 4.22.5

/**
 * 功能：媒体文件选择（dialog:pickMedia）。
 *
 * 跨功能壳层服务，不绑定首页；取消只回传 canceled，不触发 probe、不写配置。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { pickMediaFile } from '../../services/dialog'
import type { PickMediaOptions, PickMediaResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

/** 可注入依赖：测试用假对话框，不弹真实窗口。 */
export interface DialogFeatureDeps {
  readonly pickMedia?: (options: PickMediaOptions) => Promise<PickMediaResult>
}

export function createDialogHandlers(deps: DialogFeatureDeps = {}): FeatureIpcHandlers {
  const pick = deps.pickMedia ?? ((options: PickMediaOptions) => pickMediaFile(options))
  return {
    [IPC_CHANNELS.pickMedia]: (_event, options = {}) => pick(options)
  } satisfies FeatureIpcHandlers
}

export const dialogHandlers = createDialogHandlers()
