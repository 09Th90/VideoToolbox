/**
 * 校准域契约：校准作业、事件、谱系、总结与报告。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */

export type CalibJobState = 'queued' | 'running' | 'cancelling' | 'cancelled' | 'done' | 'failed'

export interface CalibAgentStartOptions {
  sourcePath: string
  mode: string
  workDir?: string
  /** 用户选择的成品路径；缺省写入作业工作目录。 */
  outPath?: string
  maxCues?: number
  maxChars?: number
  parentRunId?: string
  runId?: string
  /** v3：谱系身份（跨轮稳定）；由 resolve 解析或调用方显式指定。 */
  lineageId?: string
  /** v3 W4：MCP 领域层委托权威引擎（缺省 legacy，v2 行为不变）。 */
  engine?: 'legacy' | 'delegate'
  /** v3 W4：证据校验口径（term 名词级 / rewrite 整句重写 / smart 自动改派）。 */
  style?: 'term' | 'rewrite' | 'smart'
  /** v3 W4/W5：轮次号（1=一校，2=二校）。 */
  roundNo?: number
  /** v3 W4/W5：二校起点（一校产物路径）。 */
  resumeFrom?: string
}

export type CalibAgentCommand =
  | ({ action: 'start' } & CalibAgentStartOptions)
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

/** v3 W7：谱系视图（Host lineageStatus 同构，渲染层只读）。 */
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

/** v3 W7：内联总结卡视图（summary.json 侧车 + 路径）。 */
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
  /** 本轮校准轮次：1 = 一校，2 = 二校（输入是一校产物时自动判定）。 */
  roundNo?: number
  startedAt: number
  updatedAt: number
  chunks: number
  commits: number
  error?: string
  report?: CalibJobReport
}

export interface CalibAgentCommandResult {
  ok: boolean
  job?: CalibJobStatus
  jobs?: CalibJobStatus[]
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

export interface CalibAgentEvent {
  jobId: string
  seq: number
  type: CalibAgentEventType
  at: string
  state?: string
  chunkId?: string
  data?: Record<string, unknown>
}
