// @version 4.22.5

import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import type { CalibAgentCommand, CalibAgentCommandResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

/** 字幕校准作业命令。动态导入 Main 服务，避免纯 Node 契约测试拉起 Electron。 */
export const calibAgentHandlers = {
  [IPC_CHANNELS.calibAgentCommand]: async (
    _event,
    command: CalibAgentCommand
  ): Promise<CalibAgentCommandResult> => {
    const { handleCalibAgentCommand } = await import('../../services/calib-job-ipc')
    return handleCalibAgentCommand(command)
  }
} satisfies FeatureIpcHandlers
