// @version 4.22.5

/**
 * 功能：配置读写（config:get / config:set）。
 * 安全边界：config:get / config:set 只回脱敏 AppConfig（ai.key / asr.key /
 * translate.deeplKey 固定空串）；calib 分区已迁 Python，config:set 一律拒绝。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { getRedactedConfig, updateConfig } from '../../services/config'
import { applyDownloadConcurrency } from '../../services/download-concurrency'
import type { FeatureIpcHandlers } from '../registry'

export const configHandlers = {
  [IPC_CHANNELS.configGet]: () => getRedactedConfig(),
  [IPC_CHANNELS.configSet]: (_event, patch) => {
    // updateConfig 内部做分区归属校验、DeepL secret 拦截并落盘；
    // 响应再走一次脱敏，确保写回路径也不含明文。
    const next = updateConfig(patch)
    // downloads 分区是主进程下载队列的唯一运行态来源：写盘后必须同步
    // 到已装配的队列实例，否则设置页显示新值、实际仍按旧并发跑。
    if (patch && typeof patch === 'object' && 'downloads' in patch) {
      applyDownloadConcurrency(next.downloads.maxConcurrent)
    }
    return getRedactedConfig()
  }
} satisfies FeatureIpcHandlers
