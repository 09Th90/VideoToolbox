// @version 4.22.5

/**
 * 功能：字幕翻译（translate:run）。
 * 翻译与写盘都已切到 Python subtitle-service；本文件只做 IPC 编排与事件转发。
 * 所有请求（单文件与批量）统一进入 TranslateQueueService，避免并发起多个 Python 进程。
 * DeepL 密钥由适配层从 AppConfig.translate 读取后只放 stdin，handler 不持有明文。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { translateSubtitle } from '../../services/subtitle-python'
import { TranslateQueueService } from '../../services/translate-queue'
import type { TranslateRunOptions, TranslateRunResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const queue = new TranslateQueueService({
  runner: translateSubtitle,
  onLog: log,
  onProgress: progress
})

export const translateHandlers = {
  [IPC_CHANNELS.translateRun]: async (
    _event,
    options: TranslateRunOptions
  ): Promise<TranslateRunResult> => queue.run(options)
} satisfies FeatureIpcHandlers

/** 退出收口：清空排队、abort 运行中的翻译，最多等 5s。 */
export function cancelAllTranslations(reason = '应用退出'): Promise<void> {
  return queue.cancelAll(reason)
}
