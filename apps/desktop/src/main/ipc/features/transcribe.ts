// @version 4.22.5

/**
 * 功能：语音转录（transcribe:run）。
 * 转录、落盘、activity cue 解析都已切到 Python subtitle-service；
 * handler 不再读取 AppConfig.asr，也不再 import TS 转录引擎。
 * 旧 ASR 的非 language 覆盖由适配层记录 override-ignored 日志，不透传。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { transcribeSubtitles } from '../../services/subtitle-python'
import type { TranscribeRunOptions, TranscribeRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const transcribeHandlers = {
  [IPC_CHANNELS.transcribeRun]: async (
    _event,
    options: TranscribeRunOptions
  ): Promise<TranscribeRunResult> => transcribeSubtitles(options, deps)
} satisfies FeatureIpcHandlers
