
/**
 * v3 W3：Main → Agent Host 的校准作业 RPC 契约。
 *
 * 密钥只出现在 Main→Host 的 params 里（Host 内存持有），绝不经过渲染层。
 * 事件形状与桌面端 CalibAgentEvent 去掉 seq 后同构（seq 由 Main 事件桥分配）。
 */

import type { ModelEffortLevel } from './model-effort.js'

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
  /** Main 已按模型官方文档映射后的实际 reasoning_effort（五档）。 */
  reasoningEffort?: string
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
  /**
   * 提议器后端（默认 'agent'）：
   * - 'agent'：宿主内 LlmGateway + AgentProposer（原链路）；
   * - 'hermes'：常驻 Hermes-Agent 网关 + 预置包（HermesProposer），可随时切回 'agent'。
   * 环境变量 VT_CALIB_PROPOSER_BACKEND 优先于该字段。
   */
  backend?: 'agent' | 'hermes'
  /** Hermes 后端运行参数（仅 backend='hermes' 时使用；缺省按仓库相对路径与环境变量解析）。 */
  hermes?: CalibHostHermesParams
  style?: 'rewrite' | 'term'
  ai?: { roles: Record<string, CalibHostAiRole> }
  /** Main 读配置失败时的可操作提示；Host 以作业失败呈现，不静默降级。 */
  configError?: string
  /** 上下文窗口（tokens）：Main 解析 手动覆盖 > 发现快照 > 启发兜底；Host 缺省 128k。 */
  contextTokens?: number
  /** 设置页「自定义思考强度值」：非空时原样作为 reasoning_effort 下发（集群成员显式 $档位优先）。 */
  customReasoningEffort?: string
  evidenceTools?: string[]
  maxTurns?: number
  maxToolCalls?: number
  /** 单 chunk token 上限（prompt+completion）；缺省读 VT_CALIB_MAX_TOKENS_PER_CHUNK。 */
  maxTokensPerChunk?: number
  budgetMs?: number
  /** Phase 3：unresolved=0 的块走 single-shot；缺省读 VT_CALIB_SINGLE_SHOT（非 0 即开）。 */
  singleShot?: boolean
}

/** Hermes 提议器后端运行参数（密钥仍只走 proposer.ai.roles，不在 argv / 日志里出现）。 */
export interface CalibHostHermesParams {
  /** hermes 可执行文件（venv Scripts/hermes.exe）；缺省环境变量 VT_CALIB_HERMES_EXE / VT_HERMES_EXE 或 PATH 中的 hermes。 */
  hermesExe?: string
  /** vt-calib 预置包目录；缺省 <MCP server 仓库根>/hermes-preset/vt-calib。 */
  presetDir?: string
  /** 网关监听端口（127.0.0.1）；缺省自动挑选空闲端口。 */
  port?: number
  /** 网关启动等待上限（毫秒，默认 60000）。 */
  startupTimeoutMs?: number
  /** 单次 propose/裁断响应超时（毫秒，默认 240000）。 */
  turnTimeoutMs?: number
  /** 思考强度（low/medium/high/xhigh/max）；缺省取 proposer 角色的 reasoningEffort。 */
  reasoningEffort?: string
  /** 临时 profile 父目录；缺省系统临时目录/vt-calib-hermes。 */
  profileRoot?: string
}

export interface CalibHostPythonParams {
  exe: string
  argsPrefix?: string[]
  serverPath: string
  cwd?: string
  env?: Record<string, string>
}

/** 子模型可带的思考档位（对齐模型官方文档可落地的五档 canonical 值）。 */
export const CALIB_CLUSTER_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type CalibClusterReasoningEffort = (typeof CALIB_CLUSTER_REASONING_EFFORTS)[number]

/** 子模型规格：`模型` 或 `模型$思考档位`（如 deepseek-v4.1-flash-1214$max）。 */
export interface CalibClusterModelSpec {
  model: string
  reasoningEffort?: CalibClusterReasoningEffort
}

/** 解析子模型规格；只识别末尾 `$low|$medium|$high|$xhigh|$max`，未知后缀按模型名原样保留。 */
export function parseCalibClusterModelSpec(raw: string | undefined): CalibClusterModelSpec {
  const text = String(raw ?? '').trim()
  if (!text) return { model: '' }
  const sep = text.lastIndexOf('$')
  if (sep > 0) {
    const model = text.slice(0, sep).trim()
    const level = text.slice(sep + 1).trim().toLowerCase()
    if (model && (CALIB_CLUSTER_REASONING_EFFORTS as readonly string[]).includes(level)) {
      return { model, reasoningEffort: level as CalibClusterReasoningEffort }
    }
  }
  return { model: text }
}

/** 集群并发上限：0 = 自动（沿用集群默认并行度），手动允许 1–8（与 runner 硬上限一致）。 */
export const CALIB_CLUSTER_CONCURRENCY_RANGE = { min: 0, max: 8 } as const

/** 解析单个 worker 的模型来源：成员行模型 > 全局子模型配置 > 全局文本模型。 */
export function resolveCalibClusterModel(
  memberModel: string | undefined,
  subModel: string | undefined,
  globalModel: string
): CalibClusterModelSpec & { source: 'member' | 'subModel' | 'global' } {
  const member = parseCalibClusterModelSpec(memberModel)
  if (member.model) return { ...member, source: 'member' }
  const sub = parseCalibClusterModelSpec(subModel)
  if (sub.model) return { ...sub, source: 'subModel' }
  return { model: globalModel, source: 'global' }
}

export function clampCalibClusterConcurrency(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(
    CALIB_CLUSTER_CONCURRENCY_RANGE.min,
    Math.min(CALIB_CLUSTER_CONCURRENCY_RANGE.max, Math.trunc(n))
  )
}

/** 集群成员：空字段由 Host 继承全局 proposer 角色配置；role 缺省/calibrate 参与校准 worker。 */
export interface CalibHostClusterMember {
  role?: string
  name?: string
  baseUrl?: string
  apiKey?: string
  model?: string
}

export interface CalibHostClusterParams {
  enabled?: boolean
  /** 协作轮数：0/缺省 = 自决（按评审与修补需要自动决定）；1–5 为固定上限。 */
  rounds?: number
  /** 子模型默认配置：成员 model 为空时使用；再空则继承全局文本模型。支持 `模型$思考档位`。 */
  subModel?: string
  /** 并发上限：0/缺省 = 自动（当前成员数×2，至少4，最多8）；1–8 显式覆盖。 */
  maxConcurrency?: number
  members?: CalibHostClusterMember[]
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
  /** 真实集群配置（桌面端按 calibAdvanced.cluster* 解析后传入）；空成员字段继承全局 proposer。 */
  cluster?: CalibHostClusterParams
  /** 音画证据开关与源媒体路径（桌面端按字幕路径解析并传入）。 */
  mediaEnabled?: boolean
  mediaPath?: string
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

export interface CalibHostMediaAsrConfig {
  mode?: string
  baseUrl?: string
  model?: string
  protocol?: string
  language?: string
  prompt?: string
  localModel?: string
  localModelDir?: string
  /** 仅内存传递到 Python 子进程 env，不写报告/日志。 */
  secret?: string
}

export interface CalibHostMediaVisionConfig {
  baseUrl?: string
  model?: string
  fallbackModel?: string
  maxTokens?: number
  /** 仅内存传递到 Python 子进程 env，不写报告/日志。 */
  secret?: string
}

export interface CalibHostMediaConfig {
  asr?: CalibHostMediaAsrConfig
  vision?: CalibHostMediaVisionConfig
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
  /** 真实集群配置；空字段继承全局 proposer 角色配置。 */
  cluster?: CalibHostClusterParams
  /** 音画证据开关与源媒体路径。 */
  mediaEnabled?: boolean
  mediaPath?: string
  /** 音画证据后端配置（桌面设置里的 ASR/视觉）；Host 仅在内存映射为 Python env。 */
  mediaConfig?: CalibHostMediaConfig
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
    | 'media.status'
    | 'media.tool.called'
    | 'resumed'
    | 'job.done'
    | 'job.failed'
    | 'job.cancelled'
  at: string
  state?: string
  chunkId?: string
  data?: Record<string, unknown>
}