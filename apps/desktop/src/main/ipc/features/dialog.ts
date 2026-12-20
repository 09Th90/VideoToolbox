
/**
 * 功能：媒体文件选择（dialog:pickMedia）与另存为路径选择（dialog:pickSaveFile）。
 *
 * 跨功能壳层服务，不绑定首页；取消只回传 canceled，不触发 probe、不写配置、不写盘。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { pickMediaFile, pickSaveFile } from '../../services/dialog'
import type {
  PickMediaOptions,
  PickMediaResult,
  PickSaveFileOptions,
  PickSaveFileResult
} from '../../../shared/contracts/media'
import type { FeatureIpcHandlers } from '../registry'

/** 可注入依赖：测试用假对话框，不弹真实窗口。 */
export interface DialogFeatureDeps {
  readonly pickMedia?: (options: PickMediaOptions) => Promise<PickMediaResult>
  readonly pickSaveFile?: (options: PickSaveFileOptions) => Promise<PickSaveFileResult>
}

export function createDialogHandlers(deps: DialogFeatureDeps = {}): FeatureIpcHandlers {
  const pick = deps.pickMedia ?? ((options: PickMediaOptions) => pickMediaFile(options))
  const pickSave = deps.pickSaveFile ?? ((options: PickSaveFileOptions) => pickSaveFile(options))
  return {
    [IPC_CHANNELS.pickMedia]: (_event, options = {}) => pick(options),
    [IPC_CHANNELS.pickSaveFile]: (_event, options = {}) => pickSave(options)
  } satisfies FeatureIpcHandlers
}

export const dialogHandlers = createDialogHandlers()
