
/**
 * 校准域契约：Hermes 内置内核作业、事件、状态与探测。
 *
 * CL-5 起字幕校准由主进程内置 Hermes-Agent 内核（HermesRunner）驱动；
 * 旧谱系/总结字段仅保留类型与废弃命令返回，供旧渲染层在 CL-6 替换前编译兼容。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */

export type CalibJobState = 'queued' | 'running' | 'cancelling' | 'cancelled' | 'done' | 'failed'

export interface CalibAgentStartOptions {
  /** 源字幕路径（新工作台与旧 CalibPane 共用）。 */
  sourcePath: string
  /** 成品输出路径；缺省写入作业目录。 */
  outPath?: string
  /** 片源模式 key（新契约；缺省回退 mode / 'bi'）。 */
  modeKey?: string
  /** 校准轮次：1=一校（默认），2=二校（输入为一校产物）。 */
  pass?: 1 | 2
  /** 音画证据开关（缺省沿用 settings.calib.mediaEnabled）。 */
  mediaEnabled?: boolean
  /** 集群模式开关（缺省沿用 settings.calib.clusterEnabled）。 */
  clusterEnabled?: boolean
  /** 二校沿用上一轮绑定的源媒体路径（缺省按源字幕查找同名媒体）。 */
  mediaPath?: string
  /** 保留原字幕选项。 */
  fixEn?: boolean
  report?: boolean
  statsOnly?: boolean
  /** 旧 CalibPane 参数字段（兼容到 CL-6 页面替换）。 */
  mode?: string
  workDir?: string
  maxCues?: number
  maxChars?: number
  parentRunId?: string
  runId?: string
  lineageId?: string
  engine?: 'legacy' | 'delegate'
  style?: 'term' | 'rewrite' | 'smart'
  roundNo?: number
  resumeFrom?: string
}

export type CalibAgentCommand =
  | ({ action: 'start' } & CalibAgentStartOptions)
  | { action: 'probe'; warmup?: boolean }
  | { action: 'cancel'; jobId: string }
  | { action: 'resume'; jobId: string }
  | { action: 'status'; jobId?: string }
  | { action: 'resolve'; sourcePath: string; mode: string }
  | {
      action: 'lineage'
      sourcePath: string
      mode: string
      forced?: boolean
      round?: 'R1' | 'R2' | 'SUMMARY'
      resume?: boolean
      stopAfter?: 'R1' | 'R2' | 'SUMMARY'
    }
  | { action: 'lineageStatus'; lineageId: string }
  | { action: 'lineageResume'; lineageId: string }
  | { action: 'lineageCancel'; lineageId: string }
  | { action: 'summary'; lineageId: string }
  | { action: 'forceRerun'; sourcePath: string; mode: string; round: 'R1' | 'R2' | 'SUMMARY' }

/** 旧谱系视图（废弃命令仍返回类型，CL-6 移除旧页面后不再使用）。 */
export interface CalibLineageRoundView {
  round: 'R1' | 'R2' | 'SUMMARY'
  status: string
  runId?: string
  outPath?: string
  blockerCode?: string
  forced?: boolean
  presetVersion?: string
}

export interface CalibLineageView {
  lineageId: string
  state: string
  revision: number
  mode: string
  rounds: CalibLineageRoundView[]
  recoverable: CalibLineageRoundView[]
  activeRun?: string
  driving: boolean
  digest?: { chunksDone: number; chunksTotal: number; confirmed: number; unresolved: number }
}

/** 旧内联总结卡视图（兼容旧组件编译）。 */
export interface CalibSummaryView {
  schemaVersion: 1
  title: string
  tags: string[]
  synopsis: string
  chapters: Array<{
    chapter_title: string
    chapter_digest: string
    key_terms: string[]
    boundary_confidence: number
    degraded?: boolean
  }>
  segments10: Array<{ startCue: number; endCue: number; label: string }>
  termSuggestions: Array<{ wrong: string; canonical: string; tier: string }>
  blockers: string[]
  path: string
}

export interface CalibJobReport {
  runId?: string
  runDigest?: string
  subtitleId?: string
  sourcePath?: string
  outputPath?: string
  outputSha256?: string
  changedCues?: number
  cueCount?: number
  chunkCount?: number
  committedChunks?: number
  invariants?: unknown
  reviews?: unknown
  resumed?: boolean
  replayedCommits?: number
  durationMs?: number
  consistency?: unknown
  evidence?: unknown
  usage?: unknown
  coverage?: { checkedChunks?: number; checkedCues?: number; totalChunks?: number; totalCues?: number }
  official?: { path?: string; total?: number; matched?: number; warning?: string }
  audit?: {
    termsFindings?: number
    omissionFindings?: number
    repairedChunks?: number
    repairedCues?: number
    unresolved?: number
    skipped?: string
  }
  scriptSync?: {
    ok?: boolean
    added?: number
    skipped?: number
    conflicts?: number
    backup?: string
    error?: string
  }
  sediment?: {
    candidates?: Array<{ term: string; official: string; confidence: 'high' | 'medium'; cue?: number; evidence?: string }>
  }
  verify?: { ok?: boolean; errors?: string[] }
}

export interface CalibJobStatus {
  jobId: string
  state: CalibJobState
  stage: string
  sourcePath: string
  mode: string
  runId: string
  parentRunId?: string
  workDir: string
  outputPath?: string
  /** 本轮校准轮次：1 = 一校，2 = 二校。 */
  roundNo?: number
  pass?: 1 | 2
  modeKey?: string
  mediaPath?: string
  startedAt: number
  updatedAt: number
  chunks: number
  commits: number
  /** 作业来源：校准页（缺省 ui）或流水线自动校准（pipeline）；流水线作业不进入校准页事件面。 */
  origin?: 'ui' | 'pipeline'
  error?: string
  report?: CalibJobReport
}

export type CalibLogTone = 'dim' | 'info' | 'ok' | 'err' | 'warn' | 'think'

export interface CalibTokenUsage {
  input?: number
  output?: number
  total?: number
  cacheRead?: number
  cacheWrite?: number
}

export interface CalibJobDoneInfo {
  status: 'running' | 'done' | 'failed' | 'cancelled'
  message?: string
  outPath?: string
  reportPath?: string
  tokens?: CalibTokenUsage
  durationMs?: number
  summary?: string
  totalCues?: number
  changedCues?: number
  verified?: boolean
  statsOnly?: boolean
  mediaPath?: string
}

/** 内置 Hermes 内核探测结果（与主进程 HermesProbeResult 同构）。 */
export interface CalibProbeResult {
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

export interface CalibAgentCommandResult {
  ok: boolean
  job?: CalibJobStatus
  jobs?: CalibJobStatus[]
  /** start 返回（新工作台直接读取）。 */
  jobId?: string
  outPath?: string
  /** cancel 返回：是否确有运行中作业被取消。 */
  cancelled?: boolean
  /** probe 返回。 */
  probe?: CalibProbeResult
  error?: string
  lineage?: CalibLineageView
  summary?: CalibSummaryView
}

export type CalibAgentEventType =
  | 'job.started'
  | 'stage'
  | 'step'
  | 'propose'
  | 'reasoning'
  | 'commit'
  | 'validation'
  | 'consistency'
  | 'media.status'
  | 'media.tool.called'
  | 'resumed'
  | 'job.done'
  | 'job.failed'
  | 'job.cancelled'

export type CalibEventKind = 'log' | 'stage' | 'text' | 'done'

/**
 * 校准事件 DTO：同时携带新 Hermes 事件字段（kind/time/text/tone/stage/progress/info）
 * 与旧渲染层兼容字段（seq/type/at/state/data）。CL-6 新页面优先读 kind。
 */
export interface CalibAgentEvent {
  jobId: string
  seq: number
  type: CalibAgentEventType
  at: string
  state?: string
  chunkId?: string
  data?: Record<string, unknown>
  /** 新 DTO：事件类别。 */
  kind?: CalibEventKind
  time?: string
  text?: string
  tone?: CalibLogTone
  meta?: string
  key?: string
  stage?: string
  progress?: number
  info?: CalibJobDoneInfo
}
