
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  CalibMemoryStore,
  CalibRunMemory,
  ReviewGate,
  estimateTokens,
  stableSubtitleId,
  textHash as memoryTextHash,
  type CalibArbiter,
  type CalibReviewer,
  type CommitChange,
  type PreviousChange,
  updateDigest
} from '../memory/index.js'
import { mergeCandidates, sedimentTerms } from '../learning/index.js'
import { WorkflowEventLog, type WorkflowEvent } from './events.js'
import { isDeterministicallyCleanCues } from './fast-path.js'
import {
  PrefixCacheTracker,
  computePrefixHash,
  renderFullSubtitle,
  renderOverview
} from './full-context.js'
import { normalizeCueText } from './llm-proposer.js'
import { ProposeCache } from './propose-cache.js'
import type { CalibToolPort } from './mcp-client.js'
import type {
  CalibCue,
  CalibProposer,
  ChunkContext,
  FullContextBundle,
  PreviousChangeText,
  ProposedChange,
  ProposeInput,
  ProposeProfile,
  ProposerUsage,
  ValidationViolation
} from './proposer.js'
import type { TermEvidenceStats } from './term-evidence.js'
import { officialForChunk, parseOfficialSrt, type OfficialReference } from './official.js'
import { WorkflowStateMachine, type WorkflowState } from './state-machine.js'
import type { LedgerChunkSummary } from './revision.js'

export interface PlanChunk {
  chunkId: string
  startIndex: number
  endIndex: number
  cueCount?: number
  textHash?: string
}

export interface WorkflowOptions {
  runId?: string
  sourcePath: string
  mode: string
  workDir: string
  createPort: () => CalibToolPort
  proposer: CalibProposer
  /** 并发 worker 的 proposer 工厂；与 proposer 共享 gateway/port/spill。 */
  createProposer?: () => CalibProposer
  /** 窗口内并发 propose 数；1 = 关闭（默认）。 */
  chunkConcurrency?: number
  /** 每个窗口的 chunk 数；默认 chunkConcurrency * 3。 */
  prefetchWindow?: number
  maxCues?: number
  maxChars?: number
  maxRounds?: number
  /** soft 违规是否交由模型带证裁断（默认关；R1/R2 预设开启）。 */
  adjudication?: boolean
  /** 单块最多接受的裁断条数（上限 3）。 */
  maxOverridesPerChunk?: number
  outPath?: string
  eventLogPath?: string
  reportPath?: string
  onCheckpoint?: (event: WorkflowEvent, commitCount: number) => void
  memoryStore?: CalibMemoryStore
  memoryPath?: string
  parentRunId?: string
  /** v3 谱系身份：跨轮稳定；提供后记忆按 lineageId + cueAnchor 跨轮匹配。 */
  lineageId?: string
  /** v3 W4：MCP 领域层委托权威引擎（缺省 legacy，v2 行为不变）。 */
  engine?: 'legacy' | 'delegate'
  /** v3 W4：证据校验口径（term 名词级 / rewrite 整句重写 / smart 自动改派）。 */
  sessionStyle?: 'term' | 'rewrite' | 'smart'
  /** v3 W4/W5：轮次号（1=一校，2=二校）。 */
  roundNo?: number
  /** v3 W4/W5：二校起点（一校产物路径）；绝不从原始源重跑基线。 */
  resumeFrom?: string
  /** 轮末跨 cue 一致性终检 + 修补（preset.validationPolicy.consistency）。 */
  consistency?: boolean
  /** 显式重试时忽略旧 chunk.skipped，把跳过块重新作为 live chunk 跑。 */
  retrySkipped?: boolean
  /** 可选官方中文参考字幕（二校逐句依据）；不存在则不注入。 */
  officialPath?: string
  reviewer?: CalibReviewer
  arbiter?: CalibArbiter
  signal?: AbortSignal
  onEvent?: (event: WorkflowEvent) => void
  /** v3 W8.1：轮尾术语沉淀（只产候选、不入库）；缺省关，v2 行为不变。 */
  sediment?: boolean
  /** 块级结果缓存：默认开启；false 关闭。 */
  proposeCache?: boolean
  /** 缓存文件路径；缺省 workDir/propose-cache.json。 */
  proposeCachePath?: string
  /** 缓存盐值（模型/提示词版本变化隔离旧缓存）；缺省读 VT_CALIB_CACHE_SALT，其次 VT_CALIB_MODEL_LABEL。 */
  proposeCacheSalt?: string
  /** 运行级 token 硬上限（prompt+completion 累计）；超限后停止剩余块并产出部分结果。 */
  maxTotalTokens?: number
  /** 自主分块平台钩子：由模型根据整份字幕索引自行决定分块边界，返回 null 时回退到 calib_plan。 */
  planChunks?: (cues: CalibCue[]) => Promise<PlanChunk[] | null>
  /**
   * 全片一次性专名证据文本（宿主用 extractor 角色构建）；提供后各块跳过 per-chunk 抽词。
   * 返回 null/空串时静默回退到 per-chunk 预检；VT_CALIB_GLOBAL_EVIDENCE=0 可整体关闭。
   */
  buildGlobalEvidence?: (cues: CalibCue[], ctx: { sessionId: string }) => Promise<string | null>
}

export interface WorkflowReport {
  runId: string
  subtitleId: string
  parentRunId?: string
  runDigest: string
  sourcePath: string
  mode: string
  sourceSha256: string
  outputPath: string
  outputSha256: string
  cueCount: number
  chunkCount: number
  committedChunks: number
  changedCues: number
  verify: { ok: boolean; errors: string[] }
  invariants: {
    cueCountPreserved: boolean
    timelinePreserved: boolean
    englishLinesUnchanged: boolean
  }
  reviews: Array<{
    chunkId: string
    decision: string
    reasons: string[]
    degraded: boolean
    arbiterUsed: boolean
  }>
  resumed: boolean
  replayedCommits: number
  durationMs: number
  /** Phase 1：窗口化并发的实际配置与预取命中。 */
  concurrency?: {
    chunkConcurrency: number
    windowSize: number
    prefetchHits: number
    prefetchFallbacks: number
    prefetchDisabled: boolean
  }
  /** v3 W6：每 run 用量分解报表（提议器提供；noop/marker 无 LLM 计量）。 */
  usage?: import('./proposer.js').ProposerUsage
  /** 轮末跨 cue 一致性终检与修补结果（preset.consistency 开启时）。 */
  consistency?: {
    findings: number
    repairedChunks: number
    repairedCues: number
    unresolved: number
    skipped?: string
  }
  /** 一校证据预检汇总（候选专名 / 库命中 / 联网命中 / 未查证）。 */
  evidence?: TermEvidenceStats
  /** 官方中文参考使用情况（未提供时为 undefined）。 */
  official?: { path: string; total: number; matched: number; warning?: string }
  /** R2 确定性残留审计结果（terms/omission）。 */
  audit?: {
    termsFindings: number
    omissionFindings: number
    repairedChunks: number
    repairedCues: number
    unresolved: number
    skipped?: string
  }
  /** 已逐句进入提议的块数与 cue 数（R2 覆盖证明）。 */
  coverage?: { checkedChunks: number; checkedCues: number; totalChunks: number; totalCues: number }
  /** 提议失败被降级跳过、保持原文的块（附原因），用于报告与 UI 提示。 */
  skippedChunks?: Array<{ chunkId: string; reason: string }>
  /** soft 违规的模型裁断记录（override / revise / error）。 */
  adjudications?: Array<{
    chunkId: string
    round: number
    decision: 'override' | 'revise' | 'error'
    accepted: Array<{ cueIndex: number; code: string }>
    reason?: string
  }>
  /** 二校后脚本回灌结果（desktop 写入；workflow 本身不写脚本）。 */
  scriptSync?: { ok: boolean; added?: number; skipped?: number; conflicts?: number; backup?: string; error?: string }
  /** v3 W8.1：轮尾术语沉淀候选（只产出、不入库）；source=mcp 为权威引擎判据。 */
  sediment?: {
    candidates: import('../learning/index.js').KbCandidate[]
    source: 'mcp' | 'deterministic'
    cursor: number
  }
  /** 0-Token 快路径：无可校准文字、零改动直接提交的块与 cue 数。 */
  fastPath?: { chunks: number; cues: number }
  /** 块级结果缓存命中统计。 */
  proposeCache?: { hits: number; misses: number; writes: number }
  /** 运行级 token 预算：超限时为 true，剩余块未处理（输出为部分结果）。 */
  budget?: { maxTotalTokens: number; usedTokens: number; exhausted: boolean; skippedChunks: string[] }
}

interface SessionOpenResult {
  sessionId: string
  cueCount: number
  /** v1.3：修订账本恢复状态（存在时直接按账本跳过已提交块，不再前缀重放）。 */
  revision?: number
  planHash?: string
  chunks?: Record<string, LedgerChunkSummary>
  resumed?: boolean
  droppedPartialLines?: number
}

interface PlanResult {
  sessionId: string
  chunks: PlanChunk[]
  count: number
  planHash?: string
  reused?: boolean
}

interface ValidateResult {
  ok: boolean
  errors: string[]
  changes?: ProposedChange[]
  violations?: ValidationViolation[]
}

interface AcceptedOverride {
  cueIndex: number
  code: string
  justification: string
  evidence: string
}

interface CommitResult {
  ok: boolean
  sessionId: string
  chunkId: string
  committed: number
  revision: number
  idempotent?: boolean
  overridden?: number
  errors?: string[]
  error?: string
  stateToken?: string
  chunkStatus?: string
  txId?: string
  noop?: boolean
}

/** 窗口预取产物：context/chunkInfo 已串行记录，changes 由 worker 并发产出。 */
interface PreparedChunk {
  context: ChunkContext
  chunkInfo?: { textHash: string; cueKeys: Record<number, string>; cueAnchors?: Record<number, string> }
  previousChanges: PreviousChangeText[]
  official: ReturnType<typeof officialForChunk>
  changes?: ProposedChange[]
  evidence?: TermEvidenceStats | null
  profile?: ProposeProfile | null
  error?: string
  window?: { start: number; size: number }
  fastPath?: boolean
  cacheHit?: boolean
  cacheKey?: string
  budgetSkipped?: boolean
}

interface ConsistencyFinding {
  kind?: string
  nums?: unknown
  detail?: string
}

interface ConsistencyRepairTarget {
  chunk: PlanChunk
  cueIndexes: number[]
  lines: string[]
}

interface FinalizeResult {
  outputPath: string
  sha256: string
  cueCount: number
  changedCues: number
}

interface VerifyResult {
  ok: boolean
  errors: string[]
  outputPath: string
  sha256: string
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function changesHash(changes: ProposedChange[]): string {
  return sha256(JSON.stringify(changes)).slice(0, 16)
}

/** 一致性 finding → 可执行的修补要求（三类：书名号断裂 / 边界重复 / 同源异译）。 */
function consistencyInstruction(finding: ConsistencyFinding): string {
  const nums = Array.isArray(finding.nums) ? finding.nums.join('/') : '?'
  const kind = finding.kind ?? 'unknown'
  const detail = finding.detail ?? ''
  const rule =
    kind === 'book_split'
      ? '跨条书名号/引号断裂：在相邻两条之间补全或移动标记，语义不变'
      : kind === 'boundary_dup'
        ? '相邻条边界词重复：删掉重复的一侧，保证两句话都完整'
        : kind === 'same_src_diff'
          ? '同一参考行出现不同译法：统一成更准确的一种写法'
          : kind === 'term_missed'
            ? '残留已知错形：按证据表/官方名替换该词，其余文本不动'
            : kind === 'omission_suspect'
              ? '疑似漏译：对照英文参考行补齐中文；不得删英文行、不得改时间轴'
              : '按一致性问题修正'
  const label = kind === 'term_missed' || kind === 'omission_suspect' ? '审计' : '一致性'
  return `【${label} #${nums} ${kind}】${detail}。修改要求：${rule}；只动涉及条目，其它文本保持原样。`
}

export class WorkflowInvariantError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkflowInvariantError'
  }
}

export class WorkflowCancelledError extends Error {
  constructor() {
    super('作业已取消')
    this.name = 'WorkflowCancelledError'
  }
}

export class CalibWorkflow {
  private readonly runId: string
  private readonly eventLog: WorkflowEventLog
  private readonly reportPath: string
  private readonly outPath: string
  /** 滚动快照：每提交一块就把当前全量文本写到输出旁的 .partial.srt，作业中断也有半成品。 */
  private readonly partialPath: string
  /** 本轮因提议失败被跳过的块（保持原文，报告里点名，不让一块拖垮整份）。 */
  private skippedChunks: Array<{ chunkId: string; reason: string }> = []
  /** 模型对 soft 违规的裁断记录（每 run 汇总进报告）。 */
  private adjudications: NonNullable<WorkflowReport['adjudications']> = []
  private readonly machine = new WorkflowStateMachine('OPEN')
  private readonly startedAt = Date.now()
  private readonly memoryStore?: CalibMemoryStore
  private readonly runMemory?: CalibRunMemory
  private readonly reviewGate?: ReviewGate
  private readonly reviews: WorkflowReport['reviews'] = []
  private readonly chunkConcurrency: number
  private readonly proposers: CalibProposer[]
  private windowSize = 1
  private prefetchHits = 0
  private prefetchFallbacks = 0
  private prefetchDisabled = false
  private consecutivePrefetchWindowsFailed = 0
  private chunksTotal = 0
  private checkedChunks = 0
  private checkedCues = 0
  private fastPathChunks = 0
  private fastPathCues = 0
  private readonly fastPathSeen = new Set<string>()
  private readonly proposeCache?: ProposeCache
  private cacheHits = 0
  private cacheMisses = 0
  private cacheWrites = 0
  private readonly maxTotalTokens?: number
  /** 运行级预算耗尽后未处理的块（不写入 chunk.skipped，续跑可重试）。 */
  private readonly budgetSkippedChunks: Array<{ chunkId: string; cues: number }> = []
  private officialMatchedCues = new Set<number>()
  private readonly official?: OfficialReference
  private readonly officialWarning?: string
  /** PLAN 后预扫的块上下文缓存：prepare/replay 复用，避免重复 calib_chunk_context。 */
  private readonly contextCache = new Map<string, ChunkContext>()
  /** run 级全片专名证据表文本（注入各块动态尾部；空串=走 per-chunk 预检）。 */
  private globalEvidenceText = ''
  /** 全文前缀包（PLAN 后构建、逐字节稳定；护栏触发后 fullContextDisabled=true 回退块级上下文）。 */
  private fullContextValue?: FullContextBundle
  private fullContextDisabled = false
  private readonly prefixTracker = new PrefixCacheTracker()
  /** 真实发起过 LLM 的块数（前缀护栏判定用）。 */
  private prefixObservations = 0

  constructor(private readonly options: WorkflowOptions) {
    this.runId = options.runId ?? randomUUID()
    const configuredConcurrency = options.chunkConcurrency ?? 1
    const requestedConcurrency = Number.isFinite(configuredConcurrency)
      ? Math.max(1, Math.min(6, Math.floor(configuredConcurrency)))
      : 1
    // 没有 proposer 工厂时不能把同一个实例并发使用（lastEvidence/usage 会串块）。
    this.chunkConcurrency = requestedConcurrency > 1 && !options.createProposer ? 1 : requestedConcurrency
    this.proposers = Array.from({ length: this.chunkConcurrency }, (_, index) =>
      index === 0 ? options.proposer : (options.createProposer?.() ?? options.proposer)
    )
    const workDir = path.resolve(options.workDir)
    fs.mkdirSync(workDir, { recursive: true })
    if (options.proposeCache !== false) {
      const cachePath = options.proposeCachePath ?? path.join(workDir, 'propose-cache.json')
      const salt =
        options.proposeCacheSalt ?? process.env.VT_CALIB_CACHE_SALT ?? process.env.VT_CALIB_MODEL_LABEL ?? ''
      this.proposeCache = new ProposeCache(cachePath, { salt })
    }
    const budget = options.maxTotalTokens
    this.maxTotalTokens = typeof budget === 'number' && Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : undefined
    this.eventLog = new WorkflowEventLog(options.eventLogPath ?? path.join(workDir, 'run.events.jsonl'))
    this.reportPath = options.reportPath ?? path.join(workDir, 'workflow-report.json')
    this.outPath = options.outPath ?? path.join(workDir, `${path.basename(options.sourcePath, path.extname(options.sourcePath))}.calib.srt`)
    const outParsed = path.parse(this.outPath)
    this.partialPath = path.join(outParsed.dir, `${outParsed.name}.partial${outParsed.ext || '.srt'}`)

    if (options.officialPath && fs.existsSync(options.officialPath)) {
      try {
        const cues = parseOfficialSrt(fs.readFileSync(options.officialPath, 'utf8'))
        if (cues.length) this.official = { path: options.officialPath, cues, unmatched: 0 }
        else this.officialWarning = `官方中文参考为空：${options.officialPath}`
      } catch (error) {
        this.officialWarning = `官方中文参考读取失败：${error instanceof Error ? error.message : String(error)}`
      }
    }

    if (options.memoryStore || options.memoryPath) {
      this.memoryStore = options.memoryStore ?? new CalibMemoryStore()
      if (options.memoryPath) this.memoryStore.load(options.memoryPath)
      const sourceSha256 = fs.existsSync(options.sourcePath) ? sha256(fs.readFileSync(options.sourcePath)) : '0'.repeat(64)
      this.runMemory = new CalibRunMemory(this.memoryStore, {
        sourceSha256,
        mode: options.mode,
        runId: this.runId,
        parentRunId: options.parentRunId,
        lineageId: options.lineageId
      })
    }
    if (options.reviewer) this.reviewGate = new ReviewGate(options.reviewer, options.arbiter)
  }

  private saveMemory(): void {
    if (this.memoryStore && this.options.memoryPath) this.memoryStore.save(this.options.memoryPath)
  }

  private recordChunkContext(
    chunk: PlanChunk,
    context: ChunkContext
  ): { textHash: string; cueKeys: Record<number, string>; cueAnchors?: Record<number, string> } | undefined {
    if (!this.runMemory) return undefined
    const cues = context.cues as CalibCue[]
    this.runMemory.recordSourceCues(
      cues.map((cue) => ({ cueIndex: cue.cueIndex, timing: cue.timing, text: cue.lines.join('\n') }))
    )
    const textHash = chunk.textHash ?? memoryTextHash(cues.map((cue) => cue.lines.join('\n')).join('\n'))
    const binding = this.runMemory.recordChunk({
      chunkId: chunk.chunkId,
      textHash,
      startIndex: chunk.startIndex,
      endIndex: chunk.endIndex,
      cues: cues.map((cue) => ({ cueIndex: cue.cueIndex, text: cue.lines.join('\n'), timing: cue.timing }))
    })
    return { textHash, cueKeys: binding.cueKeys, ...(binding.cueAnchors ? { cueAnchors: binding.cueAnchors } : {}) }
  }

  /**
   * 取本块「真正生效」的上一轮已确认改动：
   * 只有历史 L3 文本与当前输入基线完全一致时才返回。谱系 memory 里可能残留
   * 旧一校失败尝试/被后续 run 取代的记录，若不过滤会把基线里不存在的文本当成
   * 定稿，在二校里触发 PREV_CHANGE_CONFLICT 甚至污染提示词。
   */
  private previousChangesForChunk(
    context: ChunkContext,
    chunkInfo?: { cueAnchors?: Record<number, string>; cueKeys?: Record<number, string> }
  ): PreviousChange[] {
    if (!this.runMemory) return []
    const raw =
      this.options.lineageId && chunkInfo?.cueAnchors
        ? this.runMemory.previousChangesByAnchor(Object.values(chunkInfo.cueAnchors))
        : this.runMemory.previousChanges(Object.values(chunkInfo?.cueKeys ?? {}))
    if (raw.length === 0) return []
    const baseline = new Map((context.cues as CalibCue[]).map((cue) => [cue.cueIndex, cue.lines.join('\n')]))
    return raw.filter((change) => baseline.get(change.cueIndex) === change.text)
  }

  private recordCommit(chunk: PlanChunk, textHash: string | undefined, changes: ProposedChange[]): void {
    if (!this.runMemory) return
    this.runMemory.recordCommit({
      chunkId: chunk.chunkId,
      textHash: textHash ?? chunk.textHash ?? '',
      changes: changes as CommitChange[]
    })
    this.saveMemory()
  }

  private append(event: Omit<WorkflowEvent, 'at' | 'runId'>): WorkflowEvent {
    const full: WorkflowEvent = { ...event, at: new Date().toISOString(), runId: this.runId }
    this.eventLog.append(full)
    this.options.onEvent?.(full)
    return full
  }

  private throwIfAborted(): void {
    if (this.options.signal?.aborted) throw new WorkflowCancelledError()
  }

  private enter(state: WorkflowState): void {
    this.throwIfAborted()
    // 窗口预取会先进入 PREPARE，随后 runChunk 还会再进入一次；同状态重复进入只记事件，不驱动状态机。
    if (state !== this.machine.state) this.machine.enter(state)
    this.append({ type: 'state.entered', state })
  }

  private finish(state: WorkflowState, data: Record<string, unknown>): void {
    this.append({ type: 'step.finished', state, data })
  }

  private call<T>(port: CalibToolPort, name: string, args: Record<string, unknown>): Promise<T> {
    return port.callTool<T>(name, args)
  }

  /** 单块降级：记录跳过、写事件，跳过比例超阈值才判系统性故障。 */
  private skipChunk(chunk: PlanChunk, reason: string): void {
    this.skippedChunks.push({ chunkId: chunk.chunkId, reason })
    this.append({ type: 'chunk.skipped', chunkId: chunk.chunkId, data: { reason } })
    const cap = Math.max(2, Math.floor(this.chunksTotal * 0.2))
    if (this.skippedChunks.length > cap) {
      throw new WorkflowInvariantError(`跳过块过多（${this.skippedChunks.length}/${this.chunksTotal}），疑似系统性故障：${reason}`)
    }
  }

  /** 取块上下文：命中 PLAN 后预扫缓存则不再调用 MCP。 */
  private async fetchChunkContext(port: CalibToolPort, sessionId: string, chunkId: string): Promise<ChunkContext> {
    const cached = this.contextCache.get(chunkId)
    if (cached) return cached
    const context = await this.call<ChunkContext>(port, 'calib_chunk_context', { sessionId, chunkId })
    this.contextCache.set(chunkId, context)
    return context
  }

  /** PLAN 后预扫全片块上下文（本地 MCP 调用、无 LLM）：失败不阻断，用到时再取。 */
  private async prescanContexts(port: CalibToolPort, sessionId: string, chunks: readonly PlanChunk[]): Promise<void> {
    for (const chunk of chunks) {
      this.throwIfAborted()
      if (this.contextCache.has(chunk.chunkId)) continue
      try {
        const context = await this.call<ChunkContext>(port, 'calib_chunk_context', { sessionId, chunkId: chunk.chunkId })
        this.contextCache.set(chunk.chunkId, context)
      } catch {
        /* 预扫失败不阻断：用到时再取 */
      }
    }
    this.append({ type: 'plan.prescan', data: { chunks: chunks.length, cached: this.contextCache.size } })
  }

  /** 按计划块顺序拼出全片 cue 列表（去重，缺上下文的块跳过）。 */
  private allPlanCues(chunks: readonly PlanChunk[]): CalibCue[] {
    const seen = new Set<number>()
    const cues: CalibCue[] = []
    for (const chunk of chunks) {
      const context = this.contextCache.get(chunk.chunkId)
      if (!context) continue
      for (const cue of context.cues as CalibCue[]) {
        if (seen.has(cue.cueIndex)) continue
        seen.add(cue.cueIndex)
        cues.push(cue)
      }
    }
    return cues
  }

  /**
   * 全文前缀缓存观测闭环（护栏）：
   * - 可观测且 cachedTokens>0 → 续期（WARM）；
   * - 可观测但连续 2 块 0 命中 → 判定前缀失效，关闭全文前缀，后续块回退块级上下文；
   * - 端点不可观测 cached_tokens → 无法确认缓存是否生效，首块后即回退（VT_CALIB_PREFIX_UNOBSERVED=1 可强制保留）。
   */
  private observePrefixCache(profile: ProposeProfile | null): void {
    if (!this.fullContextValue || this.fullContextDisabled) return
    if (!profile || profile.llmCalls <= 0) return
    this.prefixObservations += 1
    if (profile.cacheObservable !== true) {
      if (process.env.VT_CALIB_PREFIX_UNOBSERVED !== '1') {
        this.fullContextDisabled = true
        this.append({
          type: 'prefix.fallback',
          data: { reason: 'not_observable', observations: this.prefixObservations }
        })
      }
      return
    }
    const invalidated = this.prefixTracker.recordObservation({
      observable: true,
      cachedTokens: profile.cachedTokens ?? 0
    })
    if (invalidated) {
      this.fullContextDisabled = true
      this.append({
        type: 'prefix.fallback',
        data: { reason: 'zero_hit', observations: this.prefixObservations }
      })
    }
  }

  private usedTokens(): number {
    const usage = aggregateUsage(this.proposers)
    let total = 0
    for (const item of Object.values(usage.llm ?? {})) {
      // cached token 不按原价计入预算：全文前缀命中后 promptTokens 含大量 cached 量，原口径会提前烧穿预算。
      const uncachedPrompt = Math.max(0, item.promptTokens - (item.cachedPromptTokens ?? 0))
      total += uncachedPrompt + item.completionTokens
    }
    return total
  }

  /** 运行级 token 预算是否已耗尽（只在配置了 maxTotalTokens 时生效）。 */
  private budgetExhausted(): boolean {
    if (this.maxTotalTokens === undefined) return false
    return this.usedTokens() >= this.maxTotalTokens
  }

  /** 预算耗尽导致的未处理块：只记录在本次报告，不写成持久化的 chunk.skipped。 */
  private noteBudgetSkipped(chunk: PlanChunk): void {
    if (this.budgetSkippedChunks.some((item) => item.chunkId === chunk.chunkId)) return
    const cues = Math.max(1, chunk.cueCount ?? chunk.endIndex - chunk.startIndex + 1)
    this.budgetSkippedChunks.push({ chunkId: chunk.chunkId, cues })
    this.append({ type: 'chunk.budget_skipped', chunkId: chunk.chunkId, data: { reason: 'budget_exhausted' } })
  }

  /** 滚动快照：每提交一块就落一份全量 SRT，进程崩了也只丢当前块。
   *  复用 calib_finalize（纯写盘、无副作用），不额外扩协议，老宿主也能用。 */
  private async writeSnapshot(port: CalibToolPort, sessionId: string): Promise<void> {
    try {
      await this.call(port, 'calib_finalize', { sessionId, outPath: this.partialPath })
    } catch {
      /* 快照是兜底，写盘失败不阻断主流程 */
    }
  }

  async run(): Promise<WorkflowReport> {
    this.throwIfAborted()
    const existing = this.eventLog.read()
    const finished = this.eventLog.finalReport()
    if (finished) return finished as unknown as WorkflowReport

    const sourcePath = path.resolve(this.options.sourcePath)
    if (!fs.existsSync(sourcePath)) throw new Error(`源字幕不存在：${sourcePath}`)
    const sourceSha256 = sha256(fs.readFileSync(sourcePath))
    const subtitleId = this.runMemory?.identity.subtitleId ?? stableSubtitleId(sourceSha256, this.options.mode)
    this.runMemory?.begin()
    // v3 W6：跨轮交接——R2/SUMMARY 起点注入上一轮语义 digest（保真表不丢）。
    if (this.runMemory && this.options.parentRunId && this.options.roundNo) {
      const handoff = this.runMemory.lineageDigest(this.options.roundNo === 2 ? 'R2' : 'SUMMARY')
      if (handoff) {
        this.runMemory.recordDigest(handoff)
        this.saveMemory()
      }
    }
    const priorStart = existing.find((event) => event.type === 'run.started')
    if (priorStart && priorStart.data?.sourceSha256 !== sourceSha256) {
      throw new WorkflowInvariantError('源字幕在恢复前发生变化，拒绝续跑')
    }
    if (!priorStart) {
      this.append({
        type: 'run.started',
        data: {
          sourcePath,
          mode: this.options.mode,
          sourceSha256,
          subtitleId,
          parentRunId: this.options.parentRunId,
          workDir: path.resolve(this.options.workDir)
        }
      })
    } else {
      this.append({ type: 'run.resumed', data: { sourcePath, sourceSha256, subtitleId } })
    }

    const priorCommits = this.eventLog.finishedCommits()
    const port = this.options.createPort()
    await port.start()
    try {
      this.enter('OPEN')
      const session = await this.call<SessionOpenResult>(port, 'calib_session_open', {
        sourcePath,
        mode: this.options.mode,
        workDir: path.resolve(this.options.workDir),
        ...(this.options.engine ? { engine: this.options.engine } : {}),
        ...(this.options.sessionStyle ? { style: this.options.sessionStyle } : {}),
        ...(this.options.roundNo ? { round: this.options.roundNo } : {}),
        ...(this.options.resumeFrom ? { resumeFrom: this.options.resumeFrom } : {}),
        ...(this.options.lineageId ? { lineageId: this.options.lineageId } : {})
      })
      this.finish('OPEN', { ...session })

      this.enter('PLAN')
      const plan = await this.call<PlanResult>(port, 'calib_plan', {
        sessionId: session.sessionId,
        maxCues: this.options.maxCues ?? 40,
        maxChars: this.options.maxChars ?? 6000,
        reuse: true
      })
      this.finish('PLAN', { ...plan })
      this.chunksTotal = plan.chunks.length
      // 引擎可能跳过空 cue/纯时间轴 cue；计划覆盖以引擎 plan 为准，不能因少数空条硬失败。
      this.checkedChunks = plan.chunks.length
      this.checkedCues = session.cueCount

      // 2026-12-22：PLAN 后预扫全片块上下文（无 LLM），并构建 run 级全片专名证据表：
      //   1) prepareWindow / replay 直接复用缓存，避免重复 calib_chunk_context；
      //   2) allPlanCues() 供全片字幕前缀与全局证据表使用。
      await this.prescanContexts(port, session.sessionId, plan.chunks)
      if (this.options.buildGlobalEvidence && process.env.VT_CALIB_GLOBAL_EVIDENCE !== '0') {
        const allCues = this.allPlanCues(plan.chunks)
        if (allCues.length) {
          const startedAt = Date.now()
          try {
            const text = await this.options.buildGlobalEvidence(allCues, { sessionId: session.sessionId })
            if (text && text.trim()) {
              this.globalEvidenceText = text
              this.append({
                type: 'evidence.global',
                data: { cues: allCues.length, chars: text.length, ms: Date.now() - startedAt }
              })
            }
          } catch (error) {
            this.append({
              type: 'evidence.global',
              data: { failed: error instanceof Error ? error.message : String(error) }
            })
          }
        }
      }

      // 2026-12-22：全文前缀最小接线（L3 全片字幕 + L6 分块总纲）——只放得进上下文预算才启用；
      // 前缀逐字节稳定（原始源文按计划块顺序 + 确定性总纲，无动态字段），各块共享 KV 前缀缓存。
      // 注意：必须在 ledger 过滤 plan.chunks 之前用完整计划构建。
      if (process.env.VT_CALIB_FULL_CONTEXT !== '0') {
        const allCues = this.allPlanCues(plan.chunks)
        if (allCues.length) {
          const subtitleText = renderFullSubtitle(allCues)
          const overviewText = renderOverview(
            {},
            plan.chunks.map((chunk) => ({
              chunkId: chunk.chunkId,
              startIndex: chunk.startIndex,
              endIndex: chunk.endIndex,
              cueCount: chunk.cueCount ?? Math.max(0, chunk.endIndex - chunk.startIndex + 1)
            }))
          )
          const prefixTokens = estimateTokens(subtitleText) + estimateTokens(overviewText)
          const dynamicReserve = 6000 + (this.globalEvidenceText ? estimateTokens(this.globalEvidenceText) : 0)
          const budgetTokens = 76_800
          if (prefixTokens + dynamicReserve <= budgetTokens) {
            const prefixHash = computePrefixHash({
              endpointId: 'run',
              model: process.env.VT_CALIB_MODEL_LABEL ?? '',
              params: {},
              prefixBytes: `${subtitleText}\n${overviewText}`
            })
            this.fullContextValue = { subtitleText, overviewText, prefixHash }
            this.append({
              type: 'plan.cache',
              data: {
                action: 'init',
                prefixHash,
                prefixTokens,
                dynamicReserve,
                cues: allCues.length,
                chunks: plan.chunks.length
              }
            })
          } else {
            this.append({
              type: 'prefix.disabled',
              data: { reason: 'too_large', prefixTokens, dynamicReserve, budgetTokens }
            })
          }
        }
      }

      // v1.3：修订账本是唯一权威状态。若会话从账本恢复，直接按账本跳过已提交块，
      // 不再按事件日志前缀 replay，避免 revalidate 失败或断点后提交丢失。
      const ledgerChunks = session.chunks
      const useLedgerResume = Boolean(session.resumed && ledgerChunks && Object.keys(ledgerChunks).length > 0)
      let pendingChunks: PlanChunk[] = plan.chunks
      let resumeIndex = 0
      if (useLedgerResume) {
        const committedSet = new Set<string>()
        pendingChunks = []
        for (const chunk of plan.chunks) {
          const info = ledgerChunks![chunk.chunkId]
          if (info?.status === 'committed') {
            committedSet.add(chunk.chunkId)
            this.append({
              type: 'resume.replay',
              chunkId: chunk.chunkId,
              data: {
                changes: 0,
                subtitleId,
                runId: this.runId,
                textHash: chunk.textHash,
                fromLedger: true,
                rev: info.rev
              }
            })
            continue
          }
          if (info?.status === 'skipped' && !this.options.retrySkipped) {
            this.skippedChunks.push({ chunkId: chunk.chunkId, reason: '上次运行跳过（账本）' })
            continue
          }
          pendingChunks.push(chunk)
        }
        // 已提交块直接跳过；后面的循环仅跑 pendingChunks。
        resumeIndex = 0
        plan.chunks = pendingChunks
        if (committedSet.size > 0) {
          await this.writeSnapshot(port, session.sessionId)
        }
      } else {
        if (priorCommits.length > plan.chunks.length) throw new WorkflowInvariantError('检查点 chunk 数大于当前计划')

        // 检查点按 chunkId 对齐而不是按下标：被跳过的块没有 commit，按下标回放会整体错位。
        const commitByChunk = new Map(priorCommits.map((event) => [String(event.chunkId), event]))
        const skipByChunk = new Map(
          existing.filter((event) => event.type === 'chunk.skipped').map((event) => [String(event.chunkId), event])
        )
        for (; resumeIndex < plan.chunks.length; resumeIndex += 1) {
        const chunk = plan.chunks[resumeIndex]
        const event = commitByChunk.get(chunk.chunkId)
        if (!event) {
          const skipped = skipByChunk.get(chunk.chunkId)
          if (skipped) {
            if (this.options.retrySkipped) {
              // 用户明确重试：不沿用旧的降级跳过，从这一块开始重新跑。
              // 当前流水线重试的典型场景是末块被跳过；前面的 commit 已经重放，
              // live 循环会从这里继续，不会把已提交块再跑一遍。
              break
            }
            this.skippedChunks.push({ chunkId: chunk.chunkId, reason: String(skipped.data?.reason ?? '上次运行跳过') })
            continue
          }
          break
        }
        const changes = (event.data?.changes ?? []) as ProposedChange[]
        // 重放时必须带回当时的 adjudication 放行记录（acceptedOverrides）：
        // 否则曾被放行的 soft 违规（如 cue 6 的 'Carry' latin_added）在重放校验
        // 里会再次被引擎拒绝，导致该块及其后所有已提交块全部作废、从头 live。
        const acceptedOverrides = (event.data?.acceptedOverrides ?? []) as AcceptedOverride[]
        const context = await this.fetchChunkContext(port, session.sessionId, chunk.chunkId)
        const chunkInfo = this.recordChunkContext(chunk, context)
        const validation = await this.call<ValidateResult>(port, 'calib_validate_change', {
          sessionId: session.sessionId,
          chunkId: chunk.chunkId,
          validationToken: context.validationToken,
          changes,
          ...(acceptedOverrides.length ? { acceptedOverrides } : {})
        })
        if (!validation.ok) {
          // 2026-12-09：旧检查点可能含当时放行、如今被引擎拒绝的改动
          // （如新增原文没有的拉丁词）。重放校验失败不应整单判死——否则
          // 一旦存在「坏」检查点就永远无法续跑（实测 cue 96 'Atheric'）。
          // 改为从该块起放弃重放，交给 live 重新校准；前面已重放的块保留。
          this.append({
            type: 'resume.replay',
            chunkId: chunk.chunkId,
            data: {
              changes: 0, subtitleId, runId: this.runId, textHash: chunkInfo?.textHash,
              revalidateFailed: true, errors: validation.errors
            }
          })
          break
        }
        const overridesHash = acceptedOverrides.length ? sha256(JSON.stringify(acceptedOverrides)).slice(0, 16) : 'none'
        await this.call<CommitResult>(port, 'calib_commit_chunk', {
          sessionId: session.sessionId,
          chunkId: chunk.chunkId,
          validationToken: context.validationToken,
          changes,
          idempotencyKey: String(
            event.data?.idempotencyKey ?? `${this.runId}:${chunk.chunkId}:${changesHash(changes)}:${overridesHash}`
          ),
          ...(acceptedOverrides.length ? { acceptedOverrides } : {})
        })
        this.recordCommit(chunk, chunkInfo?.textHash, changes)
        this.updateRunDigest(chunk, context, chunkInfo, changes, [])
        this.append({
          type: 'resume.replay',
          chunkId: chunk.chunkId,
          data: {
            changes: changes.length,
            ...(acceptedOverrides.length ? { overrides: acceptedOverrides.length } : {}),
            subtitleId,
            runId: this.runId,
            textHash: chunkInfo?.textHash
          }
        })
      }

      if (priorCommits.length) await this.writeSnapshot(port, session.sessionId)
      }

      // 2026-12-09：预取并发对一校/二校通用（calibRound 透传给 proposer，
      // prepareWindow/proposeWindow 与轮次无关）。原先仅限 R1 使二校 31 块
      // 串行约 2 小时；开放后二校同样 4 路并行预取。安全兜底不变：连续两窗
      // 全失败自动降级串行（prefetchDisabled）。
      const canPrefetch = this.chunkConcurrency > 1
      if (!canPrefetch) {
        for (let index = resumeIndex; index < plan.chunks.length; index += 1) {
          if (this.budgetExhausted()) {
            for (let rest = index; rest < plan.chunks.length; rest += 1) this.noteBudgetSkipped(plan.chunks[rest])
            break
          }
          await this.runChunk(port, session.sessionId, plan.chunks[index], index)
        }
      } else {
        const configuredWindow = this.options.prefetchWindow
        this.windowSize = Math.max(
          1,
          Math.min(12, configuredWindow && configuredWindow > 0 ? configuredWindow : this.chunkConcurrency * 3)
        )
        for (let start = resumeIndex; start < plan.chunks.length; start += this.windowSize) {
          this.throwIfAborted()
          if (this.budgetExhausted()) {
            for (let rest = start; rest < plan.chunks.length; rest += 1) this.noteBudgetSkipped(plan.chunks[rest])
            break
          }
          if (this.prefetchDisabled) {
            for (let index = start; index < plan.chunks.length; index += 1) {
              if (this.budgetExhausted()) {
                for (let rest = index; rest < plan.chunks.length; rest += 1) this.noteBudgetSkipped(plan.chunks[rest])
                break
              }
              await this.runChunk(port, session.sessionId, plan.chunks[index], index)
            }
            break
          }
          const window = plan.chunks.slice(start, start + this.windowSize)
          this.enter('PREPARE')
          const prepared = await this.prepareWindow(port, session.sessionId, window)
          await this.proposeWindow(prepared, { start, size: window.length })
          const failures = prepared.filter((item) => item.error).length
          if (prepared.length > 0 && failures === prepared.length) {
            this.consecutivePrefetchWindowsFailed += 1
            if (this.consecutivePrefetchWindowsFailed >= 2) this.prefetchDisabled = true
          } else {
            this.consecutivePrefetchWindowsFailed = 0
          }
          for (let offset = 0; offset < window.length; offset += 1) {
            await this.runChunk(port, session.sessionId, window[offset], start + offset, prepared[offset])
          }
        }
      }

      // 轮末跨 cue 一致性：分块逐条校验看不到「书名号跨条断裂 / 边界重复 / 同源异译」，
      // 这里用权威引擎的确定性扫描兜底，只修被点名的块，跑一轮再复核。
      // 注意：重放旧 run 时所有块都可能已在 resumeIndex 之前（包括旧 skipped），
      // 没有 live chunk，状态仍停在 PLAN；PLAN → CONSISTENCY 是合法路径。
      const consistency = this.options.consistency
        ? await this.runConsistency(port, session.sessionId, plan)
        : undefined
      // R2：全片确定性残留审计（名词错形残留 / 疑似漏译），只修被点名的 cue。
      const audit = (this.options.roundNo ?? 1) >= 2 ? await this.runAudit(port, session.sessionId, plan) : undefined

      this.enter('MERGE')
      this.finish('MERGE', { chunks: plan.chunks.length, commits: plan.chunks.length })

      this.enter('VERIFY')
      const finalized = await this.call<FinalizeResult>(port, 'calib_finalize', {
        sessionId: session.sessionId,
        outPath: this.outPath
      })
      const verify = await this.call<VerifyResult>(port, 'calib_verify', {
        sessionId: session.sessionId,
        outputPath: finalized.outputPath
      })
      this.finish('VERIFY', { ...finalized, verify })
      if (!verify.ok) throw new WorkflowInvariantError(`不变量校验失败：${verify.errors.join('；')}`)
      // 正式产物已通过校验，滚动快照完成使命。
      try {
        fs.rmSync(this.partialPath, { force: true })
      } catch {
        /* 删不掉也不影响产物 */
      }

      // v3 W8.1：轮尾术语沉淀子代理（确定性判据兜底 + 权威引擎 calib_kb_candidates 增量；只产出、不入库）。
      let sediment: WorkflowReport['sediment']
      if (this.options.sediment && this.runMemory) {
        // 二校要覆盖全片早期 cue：不能沿用一校 cursor，否则前段候选被过滤掉。
        const cursor = (this.options.roundNo ?? 1) >= 2 ? 0 : this.runMemory.kbCursor()
        const digest = this.runMemory.semanticDigest()
        const det = sedimentTerms({
          mode: this.options.mode,
          sourceCues: this.runMemory.contextPackage().sourceCues,
          commits: this.runMemory.committedChanges(),
          canonicals: digest.confirmedTerms.map((term) => term.canonical),
          cursor
        })
        let mcpCandidates: import('../learning/index.js').KbCandidate[] = []
        let mcpOk = false
        try {
          const produced = await this.call<{ candidates: Array<{ term: string; official: string; cue: number; confidence: 'high' | 'medium'; evidence: string; source: string }> }>(
            port,
            'calib_kb_candidates',
            { sessionId: session.sessionId }
          )
          mcpOk = true
          mcpCandidates = produced.candidates
            .filter((candidate) => candidate.cue > cursor)
            .map((candidate) => ({
              term: candidate.term,
              official: candidate.official,
              mode: this.options.mode,
              cue: candidate.cue,
              confidence: candidate.confidence,
              evidence: candidate.evidence,
              source: 'session' as const,
              count: 1
            }))
        } catch {
          /* delegate 不可用：仅确定性判据 */
        }
        sediment = {
          candidates: mergeCandidates(det.candidates, mcpCandidates),
          source: mcpOk ? 'mcp' : 'deterministic',
          cursor: Math.max(det.nextCursor, cursor)
        }
        this.runMemory.recordKbCursor(sediment.cursor)
        this.runMemory.recordKbCandidates(
          mergeCandidates(
            this.runMemory.kbCandidates() as unknown as import('../learning/index.js').KbCandidate[],
            sediment.candidates
          ) as unknown as Array<Record<string, unknown>>
        )
        this.saveMemory()
      }

      const evidence = this.options.proposer.evidenceStats?.() ?? undefined
      const report: WorkflowReport = {
        runId: this.runId,
        subtitleId,
        parentRunId: this.options.parentRunId,
        runDigest: this.runMemory?.runDigest() ?? '',
        sourcePath,
        mode: this.options.mode,
        sourceSha256,
        outputPath: finalized.outputPath,
        outputSha256: finalized.sha256,
        cueCount: finalized.cueCount,
        chunkCount: plan.chunks.length,
        committedChunks: plan.chunks.length - this.skippedChunks.length - this.budgetSkippedChunks.length,
        changedCues: finalized.changedCues,
        verify: { ok: verify.ok, errors: verify.errors },
        invariants: {
          cueCountPreserved: finalized.cueCount === session.cueCount && !verify.errors.some((error) => error.includes('cue 数')),
          timelinePreserved: !verify.errors.some((error) => error.includes('时间轴')),
          englishLinesUnchanged: !verify.errors.some((error) => error.includes('英文'))
        },
        reviews: this.reviews,
        resumed: Boolean(priorStart),
        replayedCommits: priorCommits.length,
        ...(this.skippedChunks.length ? { skippedChunks: [...this.skippedChunks] } : {}),
        ...(this.adjudications.length ? { adjudications: [...this.adjudications] } : {}),
        durationMs: Date.now() - this.startedAt,
        concurrency: {
          chunkConcurrency: this.chunkConcurrency,
          windowSize: this.windowSize,
          prefetchHits: this.prefetchHits,
          prefetchFallbacks: this.prefetchFallbacks,
          prefetchDisabled: this.prefetchDisabled
        },
        ...(this.proposers.some((proposer) => proposer.usage) ? { usage: aggregateUsage(this.proposers) } : {}),
        ...(evidence ? { evidence } : {}),
        ...(this.official
          ? {
              official: {
                path: this.official.path,
                total: this.official.cues.length,
                matched: this.officialMatchedCues.size,
                ...(this.officialWarning ? { warning: this.officialWarning } : {})
              }
            }
          : this.officialWarning
            ? { official: { path: this.options.officialPath ?? '', total: 0, matched: 0, warning: this.officialWarning } }
            : {}),
        coverage: {
          checkedChunks: Math.max(0, this.checkedChunks - this.skippedChunks.length - this.budgetSkippedChunks.length),
          checkedCues: Math.max(0, this.checkedCues - this.budgetSkippedChunks.reduce((sum, item) => sum + item.cues, 0)),
          totalChunks: plan.chunks.length,
          totalCues: session.cueCount
        },
        ...(this.fastPathChunks > 0 ? { fastPath: { chunks: this.fastPathChunks, cues: this.fastPathCues } } : {}),
        ...(this.proposeCache
          ? { proposeCache: { hits: this.cacheHits, misses: this.cacheMisses, writes: this.cacheWrites } }
          : {}),
        ...(this.maxTotalTokens !== undefined
          ? {
              budget: {
                maxTotalTokens: this.maxTotalTokens,
                usedTokens: this.usedTokens(),
                exhausted: this.budgetExhausted(),
                skippedChunks: this.budgetSkippedChunks.map((item) => item.chunkId)
              }
            }
          : {}),
        ...(consistency ? { consistency } : {}),
        ...(audit ? { audit } : {}),
        ...(sediment ? { sediment } : {})
      }

      this.enter('REPORT')
      fs.mkdirSync(path.dirname(this.reportPath), { recursive: true })
      fs.writeFileSync(this.reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
      this.finish('REPORT', { reportPath: this.reportPath, outputSha256: report.outputSha256 })

      this.enter('DONE')
      this.append({ type: 'run.finished', data: { ...report } })
      return report
    } finally {
      this.proposeCache?.close()
      await port.close().catch(() => undefined)
    }
  }

  /**
   * 单块提议的重试边界：模型偶发 max-turns / 空终答时再提一次，
   * 不让一个块把已经提交几十块的长作业整体判死。
   */
  private async proposeWithRetry(input: ProposeInput): Promise<ProposedChange[]> {
    try {
      return await this.options.proposer.propose(input)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (input.signal?.aborted || /作业已取消|超时/.test(message)) throw error
      return this.options.proposer.propose({ ...input, round: input.round + 1 })
    }
  }

  /**
   * 窗口预取第一段：串行取 context + 记录 chunk 绑定。
   * 这一段不调用 LLM，保留 runMemory 的单写语义；propose 才是并发段。
   */
  private async prepareWindow(
    port: CalibToolPort,
    sessionId: string,
    chunks: PlanChunk[]
  ): Promise<PreparedChunk[]> {
    const prepared: PreparedChunk[] = []
    for (const chunk of chunks) {
      this.throwIfAborted()
      const context = await this.fetchChunkContext(port, sessionId, chunk.chunkId)
      const chunkInfo = this.recordChunkContext(chunk, context)
      const previousChanges = this.previousChangesForChunk(context, chunkInfo)
      prepared.push({
        context,
        ...(chunkInfo ? { chunkInfo } : {}),
        previousChanges,
        official: officialForChunk(this.official, context.cues as CalibCue[])
      })
    }
    return prepared
  }

  /**
   * 窗口预取第二段：只读 propose 并发，最多 chunkConcurrency 个在飞。
   * 每个 worker 独占一个 proposer 实例，避免 lastEvidence/usageStats 串块。
   */
  private async proposeWindow(
    prepared: PreparedChunk[],
    window: { start: number; size: number }
  ): Promise<void> {
    if (prepared.length === 0) return
    const digest = this.runMemory?.semanticDigest()
    let next = 0
    const workerCount = Math.max(1, Math.min(this.proposers.length, prepared.length))
    // 单飞预热门闩：全文前缀冷缓存（或续期）时，第一个真正发起 LLM 的 worker 当领跑者先跑完，
    // 其余 worker 在门闩上等待后再并行——避免 N 路并发同时冷启动、重复计算 N 次全片前缀 Prefill。
    let gate: { leaderTaken: boolean; promise: Promise<void>; resolve: () => void } | undefined
    if (this.fullContextValue && !this.fullContextDisabled && this.prefixTracker.nextAction() !== 'none') {
      let release!: () => void
      const promise = new Promise<void>((resolve) => {
        release = resolve
      })
      gate = { leaderTaken: false, promise, resolve: release }
    }
    const workers = Array.from({ length: workerCount }, (_, workerIndex) => {
      const proposer = this.proposers[workerIndex]!
      return (async () => {
        while (true) {
          this.throwIfAborted()
          const index = next
          next += 1
          if (index >= prepared.length) return
          const item = prepared[index]!
          item.window = window
          const chunkId = item.context.chunkId
          // 0-Token 确定性快路径：整块没有可校准文字，不调 LLM，直接零改动提交。
          if (isDeterministicallyCleanCues(item.context.cues as CalibCue[])) {
            item.changes = []
            item.fastPath = true
            this.append({
              type: 'chunk.propose.finished',
              chunkId,
              data: { window, worker: workerIndex, ok: true, changes: 0, fastPath: true }
            })
            continue
          }
          // 运行级 token 预算耗尽：不再发起新的 LLM 调用，块留给报告/续跑。
          if (this.budgetExhausted()) {
            item.budgetSkipped = true
            this.append({
              type: 'chunk.propose.finished',
              chunkId,
              data: { window, worker: workerIndex, ok: false, budgetSkipped: true }
            })
            continue
          }
          // 单飞预热：领跑者先跑；其余 worker 等领跑者 settle 后再构建输入并请求（共享同一前缀缓存）。
          // 门闩在 input 构建之前：领跑者若触发护栏（回退块级上下文），等待者拿到的就是回退后的输入。
          let isWarmLeader = false
          if (gate) {
            if (!gate.leaderTaken) {
              gate.leaderTaken = true
              isWarmLeader = true
            } else {
              await gate.promise
            }
          }
          const releaseGate = (): void => {
            if (isWarmLeader) gate?.resolve()
          }
          const input: ProposeInput = {
            mode: this.options.mode,
            chunk: item.context,
            round: 0,
            calibRound: this.options.roundNo ?? 1,
            ...(this.options.resumeFrom ? { resumeFrom: this.options.resumeFrom } : {}),
            ...(item.official.length ? { official: item.official } : {}),
            feedback: [],
            previousChanges: item.previousChanges,
            ...(digest ? { digest } : {}),
            ...(this.globalEvidenceText ? { globalEvidenceText: this.globalEvidenceText } : {}),
            ...(this.fullContextValue && !this.fullContextDisabled ? { fullContext: this.fullContextValue } : {}),
            sourceName: this.options.sourcePath ? path.basename(this.options.sourcePath) : undefined,
            signal: this.options.signal
          }
          // 块级哈希缓存：输入上下文完全一致且未过期时直接复用上次提议，跳过 LLM。
          if (this.proposeCache) {
            const cacheKey = this.proposeCache.keyFor(input)
            item.cacheKey = cacheKey
            const cached = this.proposeCache.get(cacheKey)
            if (cached) {
              this.cacheHits += 1
              item.changes = cached
              item.cacheHit = true
              releaseGate()
              this.append({
                type: 'chunk.propose.finished',
                chunkId,
                data: { window, worker: workerIndex, ok: true, changes: cached.length, cacheHit: true }
              })
              continue
            }
            this.cacheMisses += 1
          }
          // 真实提议区间留痕：并发段不经过状态机，这里按块记起止时间戳，
          // 验收时据此计算块区间重叠（串行归位时刻另见 runChunk 的 PROPOSE 事件）。
          this.append({ type: 'chunk.propose.started', chunkId, data: { window, worker: workerIndex } })
          try {
            const changes = await proposer.propose(input)
            item.changes = changes
            item.evidence = proposer.evidenceStats?.() ?? null
            item.profile = proposer.lastProfile?.() ?? null
            this.observePrefixCache(item.profile ?? null)
            this.append({
              type: 'chunk.propose.finished',
              chunkId,
              data: {
                window,
                worker: workerIndex,
                ok: true,
                changes: changes.length,
                ...(item.profile ? { profile: item.profile } : {})
              }
            })
          } catch (error) {
            if (this.options.signal?.aborted) throw error
            item.error = error instanceof Error ? error.message : String(error)
            item.evidence = proposer.evidenceStats?.() ?? null
            item.profile = proposer.lastProfile?.() ?? null
            this.observePrefixCache(item.profile ?? null)
            this.append({
              type: 'chunk.propose.finished',
              chunkId,
              data: {
                window,
                worker: workerIndex,
                ok: false,
                error: item.error,
                ...(item.profile ? { profile: item.profile } : {})
              }
            })
          } finally {
            // 领跑者无论成败都放行门闩，避免其余 worker 死等。
            releaseGate()
          }
        }
      })()
    })
    const results = await Promise.allSettled(workers)
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failed) throw failed.reason
  }

  private async runChunk(
    port: CalibToolPort,
    sessionId: string,
    chunk: PlanChunk,
    chunkIndex: number,
    prepared?: PreparedChunk
  ): Promise<void> {
    this.enter('PREPARE')
    let context: ChunkContext
    let chunkInfo: { textHash: string; cueKeys: Record<number, string>; cueAnchors?: Record<number, string> } | undefined
    if (prepared) {
      context = prepared.context
      chunkInfo = prepared.chunkInfo
    } else {
      context = await this.fetchChunkContext(port, sessionId, chunk.chunkId)
      chunkInfo = this.recordChunkContext(chunk, context)
    }
    this.finish('PREPARE', {
      chunkId: chunk.chunkId,
      cueCount: (context.cues as CalibCue[]).length,
      prefetched: Boolean(prepared)
    })
    // 并发窗口内预算耗尽：本块不再提交，留在报告里，续跑时可重试。
    if (prepared?.budgetSkipped) {
      this.noteBudgetSkipped(chunk)
      this.enter('PROPOSE')
      this.finish('PROPOSE', {
        chunkId: chunk.chunkId,
        budgetSkipped: true,
        ...(prepared.window ? { window: prepared.window } : {})
      })
      return
    }

    const previousChanges = prepared?.previousChanges ?? this.previousChangesForChunk(context, chunkInfo)
    let round = 0
    let feedback: string[] = []
    let changes: ProposedChange[] = []
    let carriedChanges = new Map<number, ProposedChange>()
    const digestRejected: Array<{ cueIndex: number; reason: string }> = []
    let review: WorkflowReport['reviews'][number] | undefined
    const maxRounds = this.options.maxRounds ?? 2
    const adjudicationEnabled = this.options.adjudication === true && typeof this.options.proposer.adjudicate === 'function'
    const maxOverrides = Math.max(0, Math.min(this.options.maxOverridesPerChunk ?? 3, 3))
    const acceptedOverrides: AcceptedOverride[] = []
    let adjudicationCalls = 0
    let official: ReturnType<typeof officialForChunk> = []
    let round0CacheKey: string | undefined
    let round0CacheHit = false
    let round0FastPath = false
    for (;;) {
      this.enter('PROPOSE')
      // 0-Token 快路径：整块没有任何可校准文字，直接零改动，不调 LLM。
      const fastPathRound0 = round === 0 && isDeterministicallyCleanCues(context.cues as CalibCue[])
      if (fastPathRound0) round0FastPath = true
      const prefetchedChanges = round === 0 && !fastPathRound0 ? prepared?.changes : undefined
      official =
        round === 0 && prepared ? prepared.official : officialForChunk(this.official, context.cues as CalibCue[])
      for (const item of official) this.officialMatchedCues.add(item.cueIndex)
      let proposed: ProposedChange[]
      if (fastPathRound0) {
        if (!this.fastPathSeen.has(chunk.chunkId)) {
          this.fastPathSeen.add(chunk.chunkId)
          this.fastPathChunks += 1
          this.fastPathCues += (context.cues as CalibCue[]).length
        }
        proposed = []
      } else if (prefetchedChanges !== undefined) {
        proposed = prefetchedChanges
        this.prefetchHits += 1
        if (round === 0) {
          round0CacheHit = prepared?.cacheHit === true
          round0CacheKey = prepared?.cacheKey
        }
      } else {
        if (prepared && round === 0) this.prefetchFallbacks += 1
        const input: ProposeInput = {
          mode: this.options.mode,
          chunk: context,
          round,
          calibRound: this.options.roundNo ?? 1,
          ...(this.options.resumeFrom ? { resumeFrom: this.options.resumeFrom } : {}),
          ...(official.length ? { official } : {}),
          feedback,
          previousChanges,
          ...(this.runMemory ? { digest: this.runMemory.semanticDigest() } : {}),
          ...(this.globalEvidenceText ? { globalEvidenceText: this.globalEvidenceText } : {}),
          ...(this.fullContextValue && !this.fullContextDisabled ? { fullContext: this.fullContextValue } : {}),
          sourceName: this.options.sourcePath ? path.basename(this.options.sourcePath) : undefined,
          signal: this.options.signal
        }
        try {
          if (round === 0 && this.proposeCache) {
            round0CacheKey = this.proposeCache.keyFor(input)
            const cached = this.proposeCache.get(round0CacheKey)
            if (cached) {
              proposed = cached
              round0CacheHit = true
              this.cacheHits += 1
            } else {
              this.cacheMisses += 1
              proposed = await this.proposeWithRetry(input)
            }
          } else {
            proposed = await this.proposeWithRetry(input)
          }
        } catch (error) {
          if (this.options.signal?.aborted) throw error
          // 单块提不出改动（max-turns / 空终答 / 接口抖动）→ 跳过该块保持原文，
          // 继续后面的块；跳过比例超阈值才判定为系统性故障整单失败。
          const reason = error instanceof Error ? error.message : String(error)
          this.skipChunk(chunk, reason)
          this.finish('PROPOSE', {
            chunkId: chunk.chunkId,
            round,
            skipped: true,
            reason,
            prefetched: false,
            // 跳过时也带上 profile（propose 的 finally 已写回）：超时/失败后能直接
            // 看到 turns / llmCalls / agentMs / path，而不是只有一句报错。
            profile: this.options.proposer.lastProfile?.() ?? null,
            ...(prepared?.window ? { window: prepared.window } : {})
          })
          return
        }
      }
      const roundChanges = proposed.map((change) => {
        const cue = (context.cues as CalibCue[]).find((candidate) => candidate.cueIndex === change.cueIndex)
        return { cueIndex: change.cueIndex, text: cue ? normalizeCueText(cue.lines, change.text) : change.text }
      })
      if (round > 0 && carriedChanges.size > 0) {
        const merged = new Map(carriedChanges)
        for (const item of roundChanges) {
          const cue = (context.cues as CalibCue[]).find((candidate) => candidate.cueIndex === item.cueIndex)
          if (cue && item.text === cue.lines.join('\n')) merged.delete(item.cueIndex)
          else merged.set(item.cueIndex, item)
        }
        changes = [...merged.values()].sort((left, right) => left.cueIndex - right.cueIndex)
      } else {
        changes = roundChanges
      }
      this.finish('PROPOSE', {
        chunkId: chunk.chunkId,
        round,
        changes,
        rewritten: changes.length,
        ...(fastPathRound0 ? { fastPath: true } : {}),
        ...(round0CacheHit ? { cacheHit: true } : {}),
        // 可见性：模型名 + 校准库命中数，用来证明这一轮真的调了 AI、真的用了术语库。
        model: process.env.VT_CALIB_MODEL_LABEL ?? '',
        termHits: (context.glossary ?? []).length,
        kbSource: context.kb?.source ?? null,
        kbTotal: context.kb?.total ?? 0,
        evidence: prepared?.evidence ?? this.options.proposer.evidenceStats?.() ?? null,
        profile: prepared?.profile ?? this.options.proposer.lastProfile?.() ?? null,
        prefetched: prefetchedChanges !== undefined,
        ...(prepared?.window ? { window: prepared.window } : {})
      })

      this.enter('VALIDATE')
      if (this.runMemory && chunkInfo) {
        const baselineByCueIndex = new Map(
          (context.cues as CalibCue[]).map((cue) => [cue.cueIndex, cue.lines.join('\n')])
        )
        const filtered = this.runMemory.filterPreviousChanges(
          changes
            .map((change) => ({
              cueIndex: change.cueIndex,
              ...(chunkInfo.cueKeys[change.cueIndex] ? { cueKey: chunkInfo.cueKeys[change.cueIndex] } : {}),
              ...(chunkInfo.cueAnchors?.[change.cueIndex] ? { cueAnchor: chunkInfo.cueAnchors[change.cueIndex] } : {}),
              text: change.text
            }))
            .filter((change) => change.cueKey || change.cueAnchor),
          baselineByCueIndex
        )
        if (filtered.rejected.length > 0) {
          // 已采纳文本不允许被覆盖/回退，但只丢弃这些冲突改动，保留同块其它有效改动，
          // 不因模型多改了受保护 cue 就整块重试/跳过。
          const rejectedCues = new Set(filtered.rejected.map((item) => item.cueIndex))
          changes = changes.filter((change) => !rejectedCues.has(change.cueIndex))
          this.append({
            type: 'chunk.prev_conflict',
            chunkId: chunk.chunkId,
            data: {
              round,
              dropped: filtered.rejected.length,
              kept: changes.length,
              rejected: filtered.rejected.map((item) => ({
                cueIndex: item.cueIndex,
                cueKey: item.cueKey,
                expectedText: item.expectedText,
                proposedText: item.proposedText
              }))
            }
          })
        }
      }
      let validation: ValidateResult = await this.call<ValidateResult>(port, 'calib_validate_change', {
        sessionId,
        chunkId: chunk.chunkId,
        validationToken: context.validationToken,
        changes,
        ...(acceptedOverrides.length ? { acceptedOverrides } : {})
      })

      // soft 违规裁断：结构硬契约已由 MCP 判完，只剩语义争议时才请模型带证表态。
      // 每块最多 2 次裁断（第二次带「上次 revise 仍被拒」纠偏），最多接受 3 条。
      let lastAdjudication: { decision: 'override' | 'revise'; errors: string[] } | undefined
      while (
        adjudicationEnabled &&
        !this.budgetExhausted() &&
        adjudicationCalls < 2 &&
        !validation.ok &&
        Array.isArray(validation.violations) &&
        validation.violations.length > 0 &&
        validation.violations.every((item) => item.severity === 'soft') &&
        acceptedOverrides.length < maxOverrides
      ) {
        const adjudicate = this.options.proposer.adjudicate
        if (!adjudicate) break
        const violations = validation.violations ?? []
        adjudicationCalls += 1
        try {
          const decision = await adjudicate.call(this.options.proposer, {
            mode: this.options.mode,
            chunk: context,
            calibRound: this.options.roundNo ?? 1,
            changes,
            violations,
            priorAccepted: acceptedOverrides,
            ...(lastAdjudication ? { previousAttempt: lastAdjudication } : {}),
            ...(official.length ? { official } : {}),
            sourceName: this.options.sourcePath ? path.basename(this.options.sourcePath) : undefined,
            maxOverrides: maxOverrides - acceptedOverrides.length,
            ...(this.options.signal ? { signal: this.options.signal } : {})
          })
          if (decision.decision === 'override' && decision.accepted?.length) {
            const accepted = decision.accepted
              .map((item) => ({
                cueIndex: Number(item.cueIndex),
                code: String(item.code),
                justification: String(item.justification ?? decision.justification ?? '').trim(),
                evidence: String(item.evidence ?? decision.evidence ?? '').trim()
              }))
              .filter((item) => Number.isInteger(item.cueIndex) && item.code && item.justification && item.evidence)
              .slice(0, maxOverrides - acceptedOverrides.length)
            if (accepted.length === 0) break
            acceptedOverrides.push(...accepted)
            this.adjudications.push({
              chunkId: chunk.chunkId,
              round,
              decision: 'override',
              accepted: accepted.map((item) => ({ cueIndex: item.cueIndex, code: item.code }))
            })
            this.append({
              type: 'validation.adjudicated',
              chunkId: chunk.chunkId,
              data: { round, decision: 'override', accepted }
            })
            validation = await this.call<ValidateResult>(port, 'calib_validate_change', {
              sessionId,
              chunkId: chunk.chunkId,
              validationToken: context.validationToken,
              changes,
              acceptedOverrides
            })
            lastAdjudication = { decision: 'override', errors: validation.errors }
            continue
          }
          if (decision.decision === 'revise' && decision.changes?.length) {
            // 裁断改写同样走参考行硬保护：按 cueIndex 合并回当前改动，避免部分改写丢掉本块其它合规改动。
            const merged = new Map(changes.map((item) => [item.cueIndex, item]))
            for (const rawItem of decision.changes) {
              const cue = (context.cues as CalibCue[]).find((candidate) => candidate.cueIndex === rawItem.cueIndex)
              const text = cue ? normalizeCueText(cue.lines, rawItem.text) : rawItem.text
              // 裁断把某条改回原文 = 撤回该条改动；不能把「与原文相同」再送进引擎找死锁。
              if (cue && text === cue.lines.join('\n')) merged.delete(rawItem.cueIndex)
              else merged.set(rawItem.cueIndex, { cueIndex: rawItem.cueIndex, text })
            }
            changes = [...merged.values()].sort((left, right) => left.cueIndex - right.cueIndex)
            this.adjudications.push({
              chunkId: chunk.chunkId,
              round,
              decision: 'revise',
              accepted: []
            })
            this.append({
              type: 'validation.adjudicated',
              chunkId: chunk.chunkId,
              data: {
                round,
                decision: 'revise',
                changes,
                justification: decision.justification,
                evidence: decision.evidence
              }
            })
            validation = await this.call<ValidateResult>(port, 'calib_validate_change', {
              sessionId,
              chunkId: chunk.chunkId,
              validationToken: context.validationToken,
              changes,
              ...(acceptedOverrides.length ? { acceptedOverrides } : {})
            })
            lastAdjudication = { decision: 'revise', errors: validation.errors }
            continue
          }
          break
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          this.adjudications.push({ chunkId: chunk.chunkId, round, decision: 'error', accepted: [], reason })
          this.append({
            type: 'validation.adjudicated',
            chunkId: chunk.chunkId,
            data: { round, decision: 'error', reason }
          })
          break
        }
      }

      if (validation.ok && this.reviewGate) {
        const reviewed = await this.reviewGate.evaluate({
          subtitleId: this.runMemory?.identity.subtitleId ?? '',
          runId: this.runId,
          chunkId: chunk.chunkId,
          mode: this.options.mode,
          sourceCues: (context.cues as CalibCue[]).map((cue) => ({ cueIndex: cue.cueIndex, lines: cue.lines })),
          proposedChanges: changes
        })
        review = {
          chunkId: chunk.chunkId,
          decision: reviewed.decision,
          reasons: reviewed.reasons,
          degraded: reviewed.degraded,
          arbiterUsed: reviewed.arbiterUsed
        }
        this.reviews.push(review)
        if (reviewed.decision === 'reject') {
          validation = { ok: false, errors: reviewed.reasons.length ? reviewed.reasons : ['REVIEW_REJECTED'] }
        }
      }

      this.finish('VALIDATE', {
        chunkId: chunk.chunkId,
        round,
        ok: validation.ok,
        errors: validation.errors,
        review,
        ...(acceptedOverrides.length ? { overrides: acceptedOverrides.length } : {})
      })
      if (validation.ok) break
      // 缓存命中的提议被权威引擎拒绝：失效该条目，下一轮重新问模型。
      if (round === 0 && round0CacheHit && round0CacheKey) {
        this.proposeCache?.delete(round0CacheKey)
        round0CacheHit = false
      }
      if (round >= maxRounds) {
        // 连续多轮都被权威引擎拒绝：本块保持原文跳过，别让一块校验死锁毁掉整份。
        this.skipChunk(chunk, `连续 ${round + 1} 轮校验未通过：${validation.errors.join('；')}`)
        return
      }
      digestRejected.push(...changes.map((change) => ({ cueIndex: change.cueIndex, reason: validation.errors.join('；') })))
      // 逐 cue 局部修复：保留本轮未违规的改动，仅让模型修复点名的违规 cue，避免整块作废重跑。
      const badCues = new Set<number>()
      for (const item of validation.violations ?? []) {
        if (Number.isInteger(item.cueIndex)) badCues.add(item.cueIndex!)
      }
      if (badCues.size === 0) {
        for (const err of validation.errors) {
          const match = /cue\s+(\d+)/i.exec(err)
          if (match) badCues.add(Number(match[1]))
        }
      }
      if (badCues.size > 0 && badCues.size < changes.length) {
        carriedChanges = new Map(changes.filter((item) => !badCues.has(item.cueIndex)).map((item) => [item.cueIndex, item]))
      } else if (badCues.size > 0) {
        carriedChanges = new Map()
      } else {
        carriedChanges = new Map()
      }
      const nextFeedback = [...validation.errors]
      if (carriedChanges.size > 0 && badCues.size > 0) {
        const badList = [...badCues].sort((a, b) => a - b).join(', ')
        nextFeedback.push(`仅需修复以下违规 cue：[${badList}]；其余 ${carriedChanges.size} 条已通过校验的改动会自动保留，不要重复输出未点名的 cue。`)
      }
      this.enter('FEEDBACK')
      this.finish('FEEDBACK', {
        chunkId: chunk.chunkId,
        round,
        errors: validation.errors,
        ...(carriedChanges.size > 0 ? { preservedChanges: carriedChanges.size, retryCues: [...badCues].sort((a, b) => a - b) } : {})
      })
      feedback = nextFeedback
      round += 1
    }

    this.enter('COMMIT')
    const overridesHash = acceptedOverrides.length ? sha256(JSON.stringify(acceptedOverrides)).slice(0, 16) : 'none'
    const idempotencyKey = `${this.runId}:${chunk.chunkId}:${changesHash(changes)}:${overridesHash}`
    const commit = await this.call<CommitResult>(port, 'calib_commit_chunk', {
      sessionId,
      chunkId: chunk.chunkId,
      validationToken: context.validationToken,
      changes,
      idempotencyKey,
      ...(context.stateToken ? { expectedStateToken: context.stateToken } : {}),
      ...(context.baseRevision !== undefined ? { baseRevision: context.baseRevision } : {}),
      ...(acceptedOverrides.length ? { acceptedOverrides } : {})
    })
    if (!commit.ok) {
      // 提交失败（令牌过期/引擎拒写）同样按单块降级处理；超阈值仍会整单失败。
      this.skipChunk(chunk, `提交失败：${(commit.errors ?? []).join('；') || '未知原因'}`)
      return
    }
    this.recordCommit(chunk, chunkInfo?.textHash, changes)
    // 校验通过后才写缓存：只缓存已被权威引擎接受的提议。
    if (round0CacheKey && this.proposeCache && !round0FastPath) {
      this.proposeCache.set(round0CacheKey, changes)
      this.cacheWrites += 1
    }
    await this.writeSnapshot(port, sessionId)
    this.updateRunDigest(chunk, context, chunkInfo, changes, digestRejected)
    const event = this.append({
      type: 'step.finished',
      state: 'COMMIT',
      chunkId: chunk.chunkId,
      data: {
        subtitleId: this.runMemory?.identity.subtitleId ?? '',
        runId: this.runId,
        textHash: chunkInfo?.textHash,
        cueKeys: chunkInfo?.cueKeys,
        changes,
        idempotencyKey,
        revision: commit.revision,
        committed: commit.committed,
        overridden: commit.overridden ?? acceptedOverrides.length,
        ...(acceptedOverrides.length ? { acceptedOverrides } : {}),
        review
      }
    })
    this.options.onCheckpoint?.(event, chunkIndex + 1)
  }

  /**
   * 轮末跨 cue 一致性：调权威引擎 `calib_consistency`（纯字符串、零 LLM、报告型扫描），
   * 有 findings 就把涉及块重提一遍修补（只改被点名的 cue），再复核一次。
   * 修补结果计入 run memory，二校的「已采纳不得回退」才能覆盖这些改动。
   */
  private async runConsistency(
    port: CalibToolPort,
    sessionId: string,
    plan: PlanResult
  ): Promise<NonNullable<WorkflowReport['consistency']>> {
    this.enter('CONSISTENCY')
    const empty = { findings: 0, repairedChunks: 0, repairedCues: 0, unresolved: 0 }
    let findings: ConsistencyFinding[] = []
    try {
      const result = await this.call<{ findings?: ConsistencyFinding[] }>(port, 'calib_consistency', { sessionId })
      findings = Array.isArray(result.findings) ? result.findings : []
    } catch (error) {
      // legacy 会话 / 引擎不支持：跳过而不是让整条作业失败（一致性是增强项，不是前置条件）。
      const skipped = error instanceof Error ? error.message : String(error)
      this.finish('CONSISTENCY', { ...empty, skipped })
      return { ...empty, skipped }
    }
    this.finish('CONSISTENCY', { ...empty, findings: findings.length })
    if (!findings.length) return empty
    if (this.budgetExhausted()) {
      const skipped = 'budget_exhausted'
      this.finish('CONSISTENCY', { ...empty, findings: findings.length, skipped })
      return { ...empty, skipped }
    }

    const targets = this.groupConsistencyTargets(plan.chunks, findings)
    let repairedChunks = 0
    let repairedCues = 0
    for (const target of targets.slice(0, 5)) {
      if (this.budgetExhausted()) break
      let repaired = 0
      try {
        repaired = await this.repairChunk(port, sessionId, target)
      } catch (error) {
        this.throwIfAborted()
        this.finish('CONSISTENCY', {
          chunkId: target.chunk.chunkId,
          phase: 'error',
          error: error instanceof Error ? error.message : String(error)
        })
      }
      if (repaired > 0) {
        repairedChunks += 1
        repairedCues += repaired
      }
    }
    let unresolved = 0
    try {
      const again = await this.call<{ findings?: ConsistencyFinding[] }>(port, 'calib_consistency', { sessionId })
      unresolved = Array.isArray(again.findings) ? again.findings.length : 0
    } catch {
      unresolved = findings.length
    }
    this.finish('CONSISTENCY', { findings: findings.length, repairedChunks, repairedCues, unresolved })
    return { findings: findings.length, repairedChunks, repairedCues, unresolved }
  }

  /**
   * R2 全片确定性残留审计：`calib_audit` 扫已知错形残留（terms）与疑似漏译（omission），
   * 只重提被点名的 cue；再审计一次得到 unresolved。不可用则跳过，不阻塞主流程。
   */
  private async runAudit(
    port: CalibToolPort,
    sessionId: string,
    plan: PlanResult
  ): Promise<NonNullable<WorkflowReport['audit']>> {
    if (this.machine.state !== 'CONSISTENCY') this.enter('CONSISTENCY')
    const empty = { termsFindings: 0, omissionFindings: 0, repairedChunks: 0, repairedCues: 0, unresolved: 0 }
    let findings: ConsistencyFinding[] = []
    try {
      const result = await this.call<{ findings?: ConsistencyFinding[] }>(port, 'calib_audit', {
        sessionId,
        checks: ['terms', 'omission']
      })
      findings = Array.isArray(result.findings) ? result.findings : []
    } catch (error) {
      const skipped = error instanceof Error ? error.message : String(error)
      this.finish('CONSISTENCY', { ...empty, phase: 'audit', skipped })
      return { ...empty, skipped }
    }
    const termsFindings = findings.filter((item) => item.kind === 'term_missed').length
    const omissionFindings = findings.filter((item) => item.kind === 'omission_suspect').length
    this.finish('CONSISTENCY', { ...empty, phase: 'audit', findings: findings.length, termsFindings, omissionFindings })
    if (!findings.length) return { ...empty, termsFindings, omissionFindings }
    if (this.budgetExhausted()) {
      const skipped = 'budget_exhausted'
      this.finish('CONSISTENCY', {
        ...empty,
        phase: 'audit',
        findings: findings.length,
        termsFindings,
        omissionFindings,
        skipped
      })
      return { ...empty, termsFindings, omissionFindings, skipped }
    }

    const targets = this.groupConsistencyTargets(plan.chunks, findings)
    let repairedChunks = 0
    let repairedCues = 0
    for (const target of targets.slice(0, 20)) {
      if (this.budgetExhausted()) break
      let repaired = 0
      try {
        repaired = await this.repairChunk(port, sessionId, target)
      } catch (error) {
        this.throwIfAborted()
        this.finish('CONSISTENCY', {
          chunkId: target.chunk.chunkId,
          phase: 'audit-error',
          error: error instanceof Error ? error.message : String(error)
        })
      }
      if (repaired > 0) {
        repairedChunks += 1
        repairedCues += repaired
      }
    }
    let unresolved = 0
    try {
      const again = await this.call<{ findings?: ConsistencyFinding[] }>(port, 'calib_audit', {
        sessionId,
        checks: ['terms', 'omission']
      })
      unresolved = Array.isArray(again.findings) ? again.findings.length : 0
    } catch {
      unresolved = findings.length
    }
    this.finish('CONSISTENCY', {
      phase: 'audit',
      termsFindings,
      omissionFindings,
      repairedChunks,
      repairedCues,
      unresolved
    })
    return { termsFindings, omissionFindings, repairedChunks, repairedCues, unresolved }
  }

  private groupConsistencyTargets(chunks: PlanChunk[], findings: ConsistencyFinding[]): ConsistencyRepairTarget[] {
    const targets = new Map<string, ConsistencyRepairTarget & { cueSet: Set<number> }>()
    for (const finding of findings) {
      const nums = (Array.isArray(finding.nums) ? finding.nums : [])
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value))
      const instruction = consistencyInstruction(finding)
      const added = new Set<string>()
      for (const num of nums) {
        const chunk = chunks.find((item) => num >= item.startIndex && num <= item.endIndex)
        if (!chunk) continue
        let target = targets.get(chunk.chunkId)
        if (!target) {
          target = { chunk, cueIndexes: [], lines: [], cueSet: new Set<number>() }
          targets.set(chunk.chunkId, target)
        }
        target.cueSet.add(num)
        if (!added.has(chunk.chunkId)) {
          target.lines.push(instruction)
          added.add(chunk.chunkId)
        }
      }
    }
    return [...targets.values()].map((target) => ({
      chunk: target.chunk,
      cueIndexes: [...target.cueSet].sort((a, b) => a - b),
      lines: target.lines
    }))
  }

  /** 只对一致性点名的 cue 重提议；最多两次（一次校验反馈），不扩大改写范围。 */
  private async repairChunk(
    port: CalibToolPort,
    sessionId: string,
    target: ConsistencyRepairTarget
  ): Promise<number> {
    this.throwIfAborted()
    let context: ChunkContext
    try {
      context = await this.call<ChunkContext>(port, 'calib_chunk_context', {
        sessionId,
        chunkId: target.chunk.chunkId
      })
    } catch {
      return 0
    }
    const chunkInfo = this.recordChunkContext(target.chunk, context)
    const previousChanges = this.previousChangesForChunk(context, chunkInfo)
    let feedback = [
      `本块只做轮末一致性/审计修补，只允许改这些 cue：${target.cueIndexes.join(', ')}。`,
      ...target.lines,
      '不要顺手重写其它句子；输出仍是完整 cue 文本。'
    ]
    for (let round = 0; round < 2; round += 1) {
      const official = officialForChunk(this.official, context.cues)
      for (const item of official) this.officialMatchedCues.add(item.cueIndex)
      let proposed: ProposedChange[]
      try {
        proposed = await this.proposeWithRetry({
          mode: this.options.mode,
          chunk: context,
          round,
          calibRound: this.options.roundNo ?? 1,
          ...(this.options.resumeFrom ? { resumeFrom: this.options.resumeFrom } : {}),
          ...(official.length ? { official } : {}),
          feedback,
          previousChanges,
          ...(this.runMemory ? { digest: this.runMemory.semanticDigest() } : {}),
          sourceName: this.options.sourcePath ? path.basename(this.options.sourcePath) : undefined,
          signal: this.options.signal
        })
      } catch {
        // 修补失败不阻断整单：一致性报告记为未修复，正文保持上一版。
        return 0
      }
      const scoped = proposed
        .map((change) => ({ cueIndex: change.cueIndex, text: change.text }))
        .filter((change) => target.cueIndexes.includes(change.cueIndex))
      this.finish('CONSISTENCY', {
        chunkId: target.chunk.chunkId,
        phase: 'propose',
        round,
        proposed: proposed.length,
        scoped: scoped.length
      })
      if (!scoped.length) return 0

      const validation = await this.call<ValidateResult>(port, 'calib_validate_change', {
        sessionId,
        chunkId: target.chunk.chunkId,
        validationToken: context.validationToken,
        changes: scoped
      })
      this.finish('CONSISTENCY', {
        chunkId: target.chunk.chunkId,
        phase: 'validate',
        ok: validation.ok,
        errors: validation.errors
      })
      if (!validation.ok) {
        feedback = [...feedback, ...validation.errors, '只修这几条一致性问题，不得顺手改别的句子。']
        continue
      }

      const commit = await this.call<CommitResult>(port, 'calib_commit_chunk', {
        sessionId,
        chunkId: target.chunk.chunkId,
        validationToken: context.validationToken,
        changes: scoped,
        idempotencyKey: `consistency:${this.runId}:${target.chunk.chunkId}:${changesHash(scoped)}`
      })
      if (!commit.ok) {
        feedback = [...feedback, ...(commit.errors ?? []), '只修这几条一致性问题。']
        continue
      }
      this.recordCommit(target.chunk, target.chunk.textHash, scoped)
      await this.writeSnapshot(port, sessionId)
      this.finish('CONSISTENCY', {
        chunkId: target.chunk.chunkId,
        phase: 'commit',
        committed: commit.committed,
        revision: commit.revision
      })
      return scoped.length
    }
    return 0
  }

  /** v3 W6：每块 COMMIT 后滚动语义 digest（L3），并落盘供续跑/跨轮交接。 */
  private updateRunDigest(
    chunk: PlanChunk,
    context: ChunkContext,
    chunkInfo: { textHash: string; cueKeys: Record<number, string>; cueAnchors?: Record<number, string> } | undefined,
    accepted: ProposedChange[],
    rejected: Array<{ cueIndex: number; reason: string }>
  ): void {
    if (!this.runMemory) return
    const next = updateDigest(this.runMemory.semanticDigest(), {
      chunkId: chunk.chunkId,
      cues: (context.cues as CalibCue[]).map((cue) => ({ cueIndex: cue.cueIndex, timing: cue.timing, lines: cue.lines })),
      accepted,
      rejected,
      glossary: context.glossary ?? [],
      ...(chunkInfo?.cueAnchors ? { cueAnchors: chunkInfo.cueAnchors } : {}),
      chunksTotal: this.chunksTotal
    })
    this.runMemory.recordDigest(next)
    this.saveMemory()
  }
}

/** 合并多个 worker 的 usage；同 role 的计数相加，预算取最大，trimmed 去重。 */
function aggregateUsage(proposers: CalibProposer[]): ProposerUsage {
  const llm: NonNullable<ProposerUsage['llm']> = {}
  const context: ProposerUsage['context'] = {
    chunks: 0,
    tokens: 0,
    budget: 0,
    trimmed: [],
    spilled: 0
  }
  let toolCalls = 0
  for (const proposer of proposers) {
    const usage = proposer.usage?.()
    if (!usage) continue
    for (const [role, item] of Object.entries(usage.llm ?? {})) {
      const current = (llm[role] ??= {
        requests: 0,
        promptTokens: 0,
        completionTokens: 0,
        cachedPromptTokens: 0,
        cacheObservable: false,
        errors: 0,
        retries: 0
      })
      current.requests += item.requests
      current.promptTokens += item.promptTokens
      current.completionTokens += item.completionTokens
      current.cachedPromptTokens = (current.cachedPromptTokens ?? 0) + (item.cachedPromptTokens ?? 0)
      current.cacheObservable = Boolean(current.cacheObservable) || Boolean(item.cacheObservable)
      current.errors += item.errors
      current.retries += item.retries
    }
    context.chunks += usage.context.chunks
    context.tokens += usage.context.tokens
    context.budget = Math.max(context.budget, usage.context.budget)
    context.trimmed.push(...usage.context.trimmed)
    context.spilled += usage.context.spilled
    toolCalls += usage.toolCalls
  }
  context.trimmed = [...new Set(context.trimmed)]
  return {
    ...(Object.keys(llm).length ? { llm } : {}),
    context,
    toolCalls
  }
}
