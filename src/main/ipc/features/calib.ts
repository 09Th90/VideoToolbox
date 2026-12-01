/**
 * 功能：字幕校准（calib:modes / calib:run）。
 * 引擎已切到 Python subtitle-service；本文件只做 IPC 编排与事件转发，
 * 不再 import TS 校准引擎，也不读取 AppConfig.ai / asr。
 * calib:modes 只返回旧 UI 的展示目录（shared/calib-modes.ts），不含术语数据。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { LEGACY_CALIB_MODES } from '../../../shared/calib-modes'
import { calibrateAiSubtitle, calibrateSubtitle } from '../../services/subtitle-python'
import type { CalibRunOptions, CalibRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const calibHandlers = {
  [IPC_CHANNELS.calibModes]: () => LEGACY_CALIB_MODES.map((mode) => ({ ...mode })),

  [IPC_CHANNELS.calibRun]: async (_event, options: CalibRunOptions): Promise<CalibRunResult> =>
    options.ai
      ? calibrateAiSubtitle(options, deps)
      : calibrateSubtitle(options, deps)
} satisfies FeatureIpcHandlers
