// @version 4.22.5

/**
 * 功能：字幕校准（calib:modes / calib:run）。
 * 引擎已切到 Python subtitle-service；本文件只做 IPC 编排与事件转发，
 * 不再 import TS 校准引擎，也不读取 AppConfig.ai / asr。
 * calib:modes 只返回展示目录（shared/calib-modes.ts，引擎 MODE_REGISTRY 的快照），
 * 不含术语数据；执行语义仍全在 Python 引擎。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { CALIB_MODES } from '../../../shared/calib-modes'
import { calibrateAiSubtitle, calibrateSubtitle } from '../../services/subtitle-python'
import { pushInBackground } from '../../services/sync-runtime'
import type { CalibRunOptions, CalibRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const calibHandlers = {
  [IPC_CHANNELS.calibModes]: () => CALIB_MODES.map((mode) => ({ ...mode })),

  [IPC_CHANNELS.calibRun]: async (_event, options: CalibRunOptions): Promise<CalibRunResult> => {
    const result = options.ai
      ? await calibrateAiSubtitle(options, deps)
      : await calibrateSubtitle(options, deps)
    // 自动上传：校准成功后把新确认的词条推给远端（不阻塞、失败只留日志）。
    if (result.ok) pushInBackground('calib', '校准收尾')
    return result
  }
} satisfies FeatureIpcHandlers
