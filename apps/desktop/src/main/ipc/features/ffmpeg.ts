// @version 4.22.5

/** 功能：外部依赖自检（ffmpeg:check）。 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { selfCheck } from '../../services/ffmpeg'
import type { FeatureIpcHandlers } from '../registry'

export const ffmpegHandlers = {
  [IPC_CHANNELS.ffmpegCheck]: () => selfCheck()
} satisfies FeatureIpcHandlers
