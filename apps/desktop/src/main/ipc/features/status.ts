// @version 4.22.5

/**
 * 功能：状态自检（status:get）。
 *
 * 只读 Python `status --json`；不追加 --ping，不发起真实 AI / ASR 请求。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { getStatus } from '../../services/status'
import type { StatusGetResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

/** 可注入依赖：测试用假服务，不启动真实 Python。 */
export interface StatusFeatureDeps {
  readonly getStatus?: () => Promise<StatusGetResult>
}

export function createStatusHandlers(deps: StatusFeatureDeps = {}): FeatureIpcHandlers {
  const read = deps.getStatus ?? (() => getStatus())
  return {
    [IPC_CHANNELS.statusGet]: () => read()
  } satisfies FeatureIpcHandlers
}

export const statusHandlers = createStatusHandlers()
