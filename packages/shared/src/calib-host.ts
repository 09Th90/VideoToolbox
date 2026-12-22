
/**
 * v3 W3：Main → Agent Host 的校准作业 RPC 契约。
 *
 * 密钥只出现在 Main→Host 的 params 里（Host 内存持有），绝不经过渲染层。
 * 事件形状与桌面端 CalibAgentEvent 去掉 seq 后同构（seq 由 Main 事件桥分配）。
 */

export const CALIB_HOST_EVENT = 'calib.event'

export interface CalibHostAiRole {
  baseUrl: string
  apiKey: string
  model: string
  name?: string
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  /** 2026-12-22：按角色的隐式思考开关与强度档位；不填=沿用端点默认。 */
  thinking?: boolean
  reasoningEffort?: 'low' | 'medium' | 'high'
  capabilities?: {
    tools?: boolean
    parallelToolCalls?: boolean
    jsonSchema?: boolean
    stream?: boolean
    thinking?: boolean
  }
}

export interface CalibHostProposerParams {
  kind: 'noop' | 'marker' | 'agent'
  marker?: string
  style?: 'rewrite' | 'term'
  ai?: { roles: Record<string, CalibHostAiRole> }
  /** Main 读配置失败时的可操作提示；Host 以作业失败呈现，不静默降级。 */
  configError?: string
  /** 上下文窗口（tokens）：Main 解析 手动覆盖 > 发现快照 > 启发兜底；Host 缺省 128k。 */
  contextTokens?: number
  evidenceTools?: string[]
  maxTurns?: number
  maxToolCalls?: number
  /** 单 chunk token 上限（prompt+completion）；缺省读 VT_CALIB_MAX_TOKENS_PER_CHUNK。 */
  maxTokensPerChunk?: number
  budgetMs?: number
  /** Phase 3：unresolved=0 的块走 single-shot；缺省读 VT_CALIB_SINGLE_SHOT（非 0 即开）。 */
  singleShot?: boolean
}

export interface CalibHostPythonParams {
  exe: string
  argsPrefix?: string[]
  serverPath: string
  cwd?: string
  env?: Record<string, string>
}

/** v3 W5：谱系级启动（轮次驱动器在 Host 内 loop R1→R2→SUMMARY）。 */
export interface CalibHostLineageStartParams {
  sourcePath: string
  /**
   * 校准链原始源路径（可选）。sourcePath 是流水线工作目录里的 .calib.srt 时，
   * 原始源通常在原片目录而不在产物同目录；流水线显式传入它以建立谱系身份。
   */
  rootPath?: string
  mode: string
  workRoot?: string
  /** 流水线轮次产物目录；缺省沿用 Host 默认的源文件同目录。 */
  outputDir?: string
  python: CalibHostPythonParams
  proposer?: CalibHostProposerParams
  /** 强制重校：显式新 run，留痕不占默认额度。 */
  forced?: boolean
  /** 显式目标轮（强制重校 R1 等）；缺省按待办顺序推进。 */
  round?: 'R1' | 'R2' | 'SUMMARY'
  /** 显式恢复中断轮（面板「继续上次」）。 */
  resume?: boolean
  /** 显式重试时忽略旧 chunk.skipped，把跳过块重新作为 live chunk 跑。 */
  retrySkipped?: boolean
  /** R1 新 run 的分块覆盖；缺省 40 cue / 6000 字。resume 时以 run snapshot 为准。 */
  maxCues?: number
  maxChars?: number
  /** 窗口内并发 propose 数；1 = 关闭。缺省读 VT_CALIB_CHUNK_CONCURRENCY。 */
  chunkConcurrency?: number
  /** 每个窗口的 chunk 数；缺省 chunkConcurrency * 3。 */
  prefetchWindow?: number
  /** 运行级 token 硬上限（prompt+completion 累计）；缺省读 VT_CALIB_MAX_TOTAL_TOKENS。 */
  maxTotalTokens?: number
  /** 跑到该轮（含）后停；缺省 R2（SUMMARY 由 W7 接入）。 */
  stopAfter?: 'R1' | 'R2' | 'SUMMARY'
}

export interface CalibHostLineageRound {
  round: 'R1' | 'R2' | 'SUMMARY'
  status: 'reserved' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'
  runId?: string
  outPath?: string
  blockerCode?: string
  forced: boolean
  presetVersion?: string
}

export interface CalibHostLineageStatus {
  lineageId: string
  state: string
  revision: number
  mode: string
  rounds: CalibHostLineageRound[]
  recoverable: CalibHostLineageRound[]
  activeRun?: string
  driving: boolean
  queued?: boolean
  /** v3 W7：最新语义 digest 统计（进度行「digest 体量」）。 */
  digest?: { chunksDone: number; chunksTotal: number; confirmed: number; unresolved: number }
}

export interface CalibHostStartParams {
  jobId?: string
  sourcePath: string
  mode: string
  workDir?: string
  outPath?: string
  maxCues?: number
  maxChars?: number
  /** 窗口内并发 propose 数；1 = 关闭。缺省读 VT_CALIB_CHUNK_CONCURRENCY。 */
  chunkConcurrency?: number
  /** 每个窗口的 chunk 数；缺省 chunkConcurrency * 3。 */
  prefetchWindow?: number
  /** 运行级 token 硬上限（prompt+completion 累计）；缺省读 VT_CALIB_MAX_TOTAL_TOKENS。 */
  maxTotalTokens?: number
  runId?: string
  parentRunId?: string
  lineageId?: string
  memoryPath?: string
  workRoot?: string
  python: CalibHostPythonParams
  proposer?: CalibHostProposerParams
  resume?: boolean
  /** 显式重试时忽略旧 chunk.skipped，把跳过块重新作为 live chunk 跑。 */
  retrySkipped?: boolean
  /** v3 W4：MCP 领域层委托权威引擎（缺省 legacy）。 */
  engine?: 'legacy' | 'delegate'
  /** v3 W4：证据校验口径（term 名词级 / rewrite 整句重写 / smart 自动改派）。 */
  sessionStyle?: 'term' | 'rewrite' | 'smart'
  /** v3 W4/W5：轮次号。 */
  roundNo?: number
  /** v3 W4/W5：二校起点（一校产物）。 */
  resumeFrom?: string
  /** 二校官方中文参考字幕（同目录自动发现；只读，逐句依据）。 */
  officialPath?: string
}

export type CalibHostJobState = 'queued' | 'running' | 'cancelling' | 'cancelled' | 'done' | 'failed'

export interface CalibHostJobStatus {
  jobId: string
  state: CalibHostJobState
  stage: string
  sourcePath: string
  mode: string
  runId: string
  parentRunId?: string
  lineageId?: string
  workDir: string
  outputPath?: string
  startedAt: number
  updatedAt: number
  chunks: number
  commits: number
  error?: string
  report?: unknown
}

export interface CalibHostEvent {
  jobId: string
  type:
    | 'job.started'
    | 'stage'
    | 'step'
    | 'commit'
    | 'validation'
    | 'consistency'
    | 'resumed'
    | 'job.done'
    | 'job.failed'
    | 'job.cancelled'
  at: string
  state?: string
  chunkId?: string
  data?: Record<string, unknown>
}