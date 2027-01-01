
/**
 * CL-4 主仓 Hermes 内核桥接/作业服务内部类型。
 *
 * 与主仓 renderer/shared 契约解耦：CL-5 负责把 CalibAgentCommand/Event 映射到
 * 这些内部类型；此处只保证 HermesRunner / probe 可独立编译和测试。
 */

export interface HermesTokenUsage {
  input?: number
  output?: number
  total?: number
  cacheRead?: number
  cacheWrite?: number
}

export type HermesJobStatus = 'running' | 'done' | 'failed' | 'cancelled'

export type HermesLogTone = 'dim' | 'info' | 'ok' | 'err' | 'warn' | 'think'

export interface HermesJobDoneInfo {
  status: HermesJobStatus
  message?: string
  outPath?: string
  reportPath?: string
  tokens?: HermesTokenUsage
  durationMs?: number
  summary?: string
  totalCues?: number
  changedCues?: number
  verified?: boolean
  statsOnly?: boolean
  mediaPath?: string
}

export type HermesCalibEvent =
  | { kind: 'log'; jobId: string; time: string; text: string; tone?: HermesLogTone; meta?: string; key?: string }
  | { kind: 'stage'; jobId: string; stage: string; progress: number }
  | { kind: 'text'; jobId: string; text: string }
  | { kind: 'done'; jobId: string; info: HermesJobDoneInfo }

export interface HermesAiSettings {
  enabled: boolean
  baseUrl: string
  /** 仅主进程内存持有；不进日志/渲染层。 */
  key: string
  textModel: string
}

export interface HermesCalibSettings {
  chunkCues: number
  maxChars: number
  /** 主仓 canonical 值：'' | 'term-locked' | 'rewrite'（调用 Hermes 前经边界映射）。 */
  style: string
  webEnabled: boolean
  reasoningEffort: string
  modeKey: string
  mediaEnabled: boolean
  clusterEnabled: boolean
  clusterModels: string[]
  /** 运行选项（持久化在 settings.json 的 calib 分区）。 */
  fixEn: boolean
  report: boolean
  statsOnly: boolean
}

export interface HermesKernelSettings {
  enabled: boolean
  backgroundReview: boolean
}

export interface HermesSettingsSnapshot {
  ai: HermesAiSettings
  calib: HermesCalibSettings
  hermes: HermesKernelSettings
}

export interface HermesStartOptions {
  src: string
  out?: string
  modeKey: string
  fixEn: boolean
  report: boolean
  statsOnly: boolean
  pass?: 1 | 2
  mediaEnabled?: boolean
  clusterEnabled?: boolean
  mediaPath?: string
}

export interface HermesProbeResult {
  ok: boolean
  source?: string
  version?: string
  reason?: string
  hermesHome?: string
  vendorDir?: string
  workerRunning?: boolean
  initialized?: boolean
  vtCalibTools?: number
  backgroundReviewEffective?: boolean
  wikiPages?: number
  wikiChars?: number
  kbCandidates?: number
  kbConfirmed?: number
  skillFileCount?: number
}
