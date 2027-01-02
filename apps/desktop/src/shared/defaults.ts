
import type { AppConfig } from './contracts/settings'

/** 与原程序设置页同源的一份默认配置（主进程与渲染层共同引用）。 */
export const DEFAULT_CONFIG: AppConfig = {
  dirs: {
    download: '',
    dataRoot: ''
  },
  ai: {
    enabled: true,
    key: '',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    textModel: 'deepseek-v4.1-flash-1214',
    visionModel: 'qwen3.8-flash',
    contextTokens: 0
  },
  asr: {
    mode: 'service',
    baseUrl: 'https://api.siliconflow.cn/v1',
    key: '',
    model: 'FunAudioLLM/SenseVoiceSmall',
    prompt: '',
    protocol: 'auto',
    language: '自动检测',
    smartSplit: true,
    wordTimestamps: false,
    localModel: '',
    localModelDir: '',
    diarize: false,
    separate: false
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
  ui: {
    // 出厂外观与 v3.4.0 一致：深色 + 默认亮绿主题色（ui_theme.DEFAULT_ACCENT）。
    themeMode: 'dark',
    accent: '#45c877',
    scale: 'auto'
  },
  appearance: {
    bgGlobal: '',
    bgVideo: '',
    bgLibrary: '',
    bgSubtitle: '',
    bgEdit: '',
    bgPipeline: '',
    bgSettings: '',
    bgMask: 55,
    cardOpacity: 50,
    bgBlur: false
  },
  calib: {
    blockSize: 400,
    blockChars: 60000,
    style: 'term',
    webEnabled: false,
    thinking: true,
    effort: '高'
  },
  decision: {
    // 与 Python 出厂一致：总闸关闭，模式影子，端点回落全局 AI。
    enabled: false,
    mode: 'shadow',
    baseUrl: '',
    secret: '',
    secondVoice: false
  },
  downloads: {
    // Python DownloadPage._load_max_concurrent 缺省 2，范围 1–6。
    maxConcurrent: 2,
    cookieMode: 'auto',
    cookieBrowser: 'chrome',
    cookieFile: ''
  },
  calibAdvanced: {
    // maxTokens：0 = 自动匹配当前文本模型最大输出（与「上下文窗口」同口径）；旧版固定默认值
    // 32768 / 65536 在 config 加载时迁移为 0。手动覆盖允许 512–1048576。
    contextTokens: 128000,
    maxTokens: 0,
    mediaEnabled: false,
    thinkRounds: 2,
    clusterEnabled: false,
    clusterSubModel: '',
    clusterMaxConcurrency: 0,
    clusterMembers: '',
    clusterRounds: 0,
    customReasoningEffort: ''
  },
  update: {
    checkAtStartup: true,
    mica: true,
    autoSync: true,
    engineWorkdir: ''
  },
  transcribe: {
    // Python 引擎出厂值：OutputFormat = SRT；声纹筛选开关默认关。
    outputFormat: 'SRT',
    voiceprintAutoFilter: false
  },
  subtitle: {
    // Python：subtitle_layout 出厂 TRANSLATE_ON_TOP（译文在上）；自定义 Prompt 默认空。
    layout: '译文在上',
    customPrompt: ''
  }
}

/** 深拷贝默认配置，避免渲染层或测试共享同一对象引用。 */
export function cloneDefaultConfig(): AppConfig {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as AppConfig
}

