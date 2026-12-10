// @version 4.22.5

/**
 * 功能：内嵌字幕（compose:run）。
 * 视频 + 字幕 → 单容器；全部处理在 Python subtitle-service，handler 只转发事件。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { composeSubtitles } from '../../services/subtitle-python'
import type { ComposeRunOptions, ComposeRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const composeHandlers = {
  [IPC_CHANNELS.composeRun]: async (
    _event,
    options: ComposeRunOptions
  ): Promise<ComposeRunResult> => composeSubtitles(options, deps)
} satisfies FeatureIpcHandlers
