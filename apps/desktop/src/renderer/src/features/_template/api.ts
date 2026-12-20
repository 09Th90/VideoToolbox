
/**
 * 积木自己的 IPC 出口。
 * 页面只依赖本文件的函数，不直接读取 window.api，更不出现 ipcRenderer 字符串。
 */
import type { SubtitleApi } from '../../../../shared/contracts/ipc-api'
import type { FfmpegSelfCheck } from '../../../../shared/contracts/subtitle'

export interface TemplateApi {
  checkFfmpeg(): Promise<FfmpegSelfCheck>
}

export function createTemplateApi(api: SubtitleApi): TemplateApi {
  return {
    checkFfmpeg: () => api.ffmpegCheck()
  }
}
