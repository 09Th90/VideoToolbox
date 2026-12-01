import type { AppConfig } from './types'

/** 与原程序设置页同源的一份默认配置（主进程与渲染层共同引用）。 */
export const DEFAULT_CONFIG: AppConfig = {
  dirs: {
    download: '',
    dataRoot: ''
  },
  ai: {
    enabled: true,
    key: '',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    textModel: 'glm-4.7-flash',
    visionModel: 'glm-4.6v-flash'
  },
  asr: {
    mode: 'service',
    baseUrl: 'https://api.siliconflow.cn/v1',
    key: '',
    model: 'FunAudioLLM/SenseVoiceSmall',
    prompt: '',
    protocol: 'auto',
    language: 'auto',
    smartSplit: true,
    wordTimestamps: false,
    localModel: '',
    localModelDir: ''
  },
  translate: {
    service: 'bing',
    enabled: true,
    target: '简体中文',
    threads: 4,
    deeplxEndpoint: 'http://127.0.0.1:1188',
    deeplKey: '',
    deeplPro: false
  },
  calib: {
    blockSize: 400,
    blockChars: 60000,
    style: 'term',
    webEnabled: false,
    thinking: true,
    effort: '高'
  }
}

/** 深拷贝默认配置，避免渲染层或测试共享同一对象引用。 */
export function cloneDefaultConfig(): AppConfig {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as AppConfig
}
