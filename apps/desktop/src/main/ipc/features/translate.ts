/**
 * 功能：字幕翻译（translate:run）。
 * 翻译与写盘都已切到 Python subtitle-service；本文件只做 IPC 编排与事件转发。
 * DeepL 密钥由适配层从 AppConfig.translate 读取后只放 stdin，handler 不持有明文。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { translateSubtitle } from '../../services/subtitle-python'
import type { TranslateRunOptions, TranslateRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const translateHandlers = {
  [IPC_CHANNELS.translateRun]: async (
    _event,
    options: TranslateRunOptions
  ): Promise<TranslateRunResult> => translateSubtitle(options, deps)
} satisfies FeatureIpcHandlers
