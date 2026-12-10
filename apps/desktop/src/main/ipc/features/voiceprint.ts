// @version 4.22.5

/**
 * 功能：主播声纹（voiceprint:call），归属 transcribe 功能。
 * 文件层（模板名单 / 筛选开关）原生读写；录入复用 Python 声纹引擎。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { voiceprintCall } from '../../services/voiceprint'
import { pushInBackground } from '../../services/sync-runtime'
import type { VoiceprintAction, VoiceprintCallResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

export const voiceprintHandlers = {
  [IPC_CHANNELS.voiceprintCall]: async (
    _event,
    request: VoiceprintAction
  ): Promise<VoiceprintCallResult> => {
    const result = await voiceprintCall(request)
    // 自动上传：录入 / 删除成功后把待传队列推给远端（限流在 sync-runtime 内）。
    if (result.ok && (request.action === 'enroll' || request.action === 'delete')) {
      pushInBackground('voiceprint', request.action === 'enroll' ? '声纹录入' : '声纹删除')
    }
    return result
  }
} satisfies FeatureIpcHandlers
