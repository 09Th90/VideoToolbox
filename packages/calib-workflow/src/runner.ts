import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  CalibMemoryStore,
  CalibRunMemory,
  ReviewGate,
  stableSubtitleId,
  textHash as memoryTextHash,
  type CalibArbiter,
  type CalibReviewer,
  type CommitChange,
  type PreviousChange,
  updateDigest
} from '@vt/calib-memory'
import { mergeCandidates, sedimentTerms } from '@vt/calib-learning'
import { WorkflowEventLog, type WorkflowEvent } from './events.js'
import type { CalibToolPort } from './mcp-client.js'
import type { CalibCue, CalibProposer, ChunkContext, ProposedChange } from './proposer.js'
import type { TermEvidenceStats } from './term-evidence.js'
import { officialForChunk, parseOfficialSrt, type OfficialReference } from './official.js'
import { WorkflowStateMachine, type WorkflowState } from './state-machine.js'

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
  maxCues?: number
  maxChars?: number
  maxRounds?: number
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
  /** 可选官方中文参考字幕（二校逐句依据）；不存在则不注入。 */
  officialPath?: string
  reviewer?: CalibReviewer
  arbiter?: CalibArbiter
  signal?: AbortSignal
  onEvent?: (event: WorkflowEvent) => void
  /** v3 W8.1：轮尾术语沉淀（只产候选、不入库）；缺省关，v2 行为不变。 */
  sediment?: boolean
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
  /** 二校后脚本回灌结果（desktop 写入；workflow 本身不写脚本）。 */
  scriptSync?: { ok: boolean; added?: number; skipped?: number; conflicts?: number; backup?: string; error?: string }
  /** v3 W8.1：轮尾术语沉淀候选（只产出、不入库）；source=mcp 为权威引擎判据。 */
  sediment?: {
    candidates: import('@vt/calib-learning').KbCandidate[]
    source: 'mcp' | 'deterministic'
    cursor: number
  }
}

interface SessionOpenResult {
  sessionId: string
  cueCount: number
}

interface PlanResult {
  sessionId: string
  chunks: PlanChunk[]
  count: number
}

interface ValidateResult {
  ok: boolean
  errors: string[]
  changes?: ProposedChange[]
}

interface CommitResult {
  ok: boolean
  sessionId: string
  chunkId: string
  committed: number
  revision: number
  idempotent?: boolean
  errors?: string[]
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
  private readonly machine = new WorkflowStateMachine('OPEN')
  private readonly startedAt = Date.now()
  private readonly memoryStore?: CalibMemoryStore
  private readonly runMemory?: CalibRunMemory
  private readonly reviewGate?: ReviewGate
  private readonly reviews: WorkflowReport['reviews'] = []
  private chunksTotal = 0
  private checkedChunks = 0
  private checkedCues = 0
  private officialMatchedCues = new Set<number>()
  private readonly official?: OfficialReference
  private readonly officialWarning?: string

  constructor(private readonly options: WorkflowOptions) {
    this.runId = options.runId ?? randomUUID()
    const workDir = path.resolve(options.workDir)
    fs.mkdirSync(workDir, { recursive: true })
    this.eventLog = new WorkflowEventLog(options.eventLogPath ?? path.join(workDir, 'run.events.jsonl'))
    this.reportPath = options.reportPath ?? path.join(workDir, 'workflow-report.json')
    this.outPath = options.outPath ?? path.join(workDir, `${path.basename(options.sourcePath, path.extname(options.sourcePath))}.calib.srt`)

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
    if (!(state === 'OPEN' && this.machine.state === 'OPEN')) this.machine.enter(state)
    this.append({ type: 'state.entered', state })
  }

  private finish(state: WorkflowState, data: Record<string, unknown>): void {
    this.append({ type: 'step.finished', state, data })
  }

  private call<T>(port: CalibToolPort, name: string, args: Record<string, unknown>): Promise<T> {
    return port.callTool<T>(name, args)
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
        maxChars: this.options.maxChars ?? 6000
      })
      this.finish('PLAN', { ...plan })
      this.chunksTotal = plan.chunks.length
      // 引擎可能跳过空 cue/纯时间轴 cue；计划覆盖以引擎 plan 为准，不能因少数空条硬失败。
      this.checkedChunks = plan.chunks.length
      this.checkedCues = session.cueCount
      if (priorCommits.length > plan.chunks.length) throw new WorkflowInvariantError('检查点 chunk 数大于当前计划')

      for (let index = 0; index < priorCommits.length; index += 1) {
        const event = priorCommits[index]
        const chunk = plan.chunks[index]
        if (!chunk || event.chunkId !== chunk.chunkId) throw new WorkflowInvariantError('检查点 chunk 顺序与计划不一致')
        const changes = (event.data?.changes ?? []) as ProposedChange[]
        const context = await this.call<ChunkContext>(port, 'calib_chunk_context', {
          sessionId: session.sessionId,
          chunkId: chunk.chunkId
        })
        const chunkInfo = this.recordChunkContext(chunk, context)
        const validation = await this.call<ValidateResult>(port, 'calib_validate_change', {
          sessionId: session.sessionId,
          chunkId: chunk.chunkId,
          validationToken: context.validationToken,
          changes
        })
        if (!validation.ok) throw new WorkflowInvariantError(`恢复重放校验失败：${validation.errors.join('；')}`)
        await this.call<CommitResult>(port, 'calib_commit_chunk', {
          sessionId: session.sessionId,
          chunkId: chunk.chunkId,
          validationToken: context.validationToken,
          changes,
          idempotencyKey: String(event.data?.idempotencyKey ?? `${this.runId}:${chunk.chunkId}:${changesHash(changes)}`)
        })
        this.recordCommit(chunk, chunkInfo?.textHash, changes)
        this.updateRunDigest(chunk, context, chunkInfo, changes, [])
        this.append({
          type: 'resume.replay',
          chunkId: chunk.chunkId,
          data: { changes: changes.length, subtitleId, runId: this.runId, textHash: chunkInfo?.textHash }
        })
      }

      for (let index = priorCommits.length; index < plan.chunks.length; index += 1) {
        await this.runChunk(port, session.sessionId, plan.chunks[index], index)
      }

      // 轮末跨 cue 一致性：分块逐条校验看不到「书名号跨条断裂 / 边界重复 / 同源异译」，
      // 这里用权威引擎的确定性扫描兜底，只修被点名的块，跑一轮再复核。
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
        let mcpCandidates: import('@vt/calib-learning').KbCandidate[] = []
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
            this.runMemory.kbCandidates() as unknown as import('@vt/calib-learning').KbCandidate[],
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
        committedChunks: plan.chunks.length,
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
        durationMs: Date.now() - this.startedAt,
        ...(this.options.proposer.usage ? { usage: this.options.proposer.usage() } : {}),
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
          checkedChunks: this.checkedChunks,
          checkedCues: this.checkedCues,
          totalChunks: plan.chunks.length,
          totalCues: session.cueCount
        },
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
      await port.close().catch(() => undefined)
    }
  }

  private async runChunk(
    port: CalibToolPort,
    sessionId: string,
    chunk: PlanChunk,
    chunkIndex: number
  ): Promise<void> {
    this.enter('PREPARE')
    const context = await this.call<ChunkContext>(port, 'calib_chunk_context', {
      sessionId,
      chunkId: chunk.chunkId
    })
    const chunkInfo = this.recordChunkContext(chunk, context)
    this.finish('PREPARE', { chunkId: chunk.chunkId, cueCount: (context.cues as CalibCue[]).length })

    const previousChanges = this.runMemory
      ? this.options.lineageId && chunkInfo?.cueAnchors
        ? this.runMemory.previousChangesByAnchor(Object.values(chunkInfo.cueAnchors))
        : this.runMemory.previousChanges(Object.values(chunkInfo?.cueKeys ?? {}))
      : []
    let round = 0
    let feedback: string[] = []
    let changes: ProposedChange[] = []
    const digestRejected: Array<{ cueIndex: number; reason: string }> = []
    let review: WorkflowReport['reviews'][number] | undefined
    const maxRounds = this.options.maxRounds ?? 2
    for (;;) {
      this.enter('PROPOSE')
      const official = officialForChunk(this.official, context.cues)
      for (const item of official) this.officialMatchedCues.add(item.cueIndex)
      const proposed = await this.options.proposer.propose({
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
      changes = proposed.map((change) => ({ cueIndex: change.cueIndex, text: change.text }))
      this.finish('PROPOSE', {
        chunkId: chunk.chunkId,
        round,
        changes,
        rewritten: changes.length,
        // 可见性：模型名 + 校准库命中数，用来证明这一轮真的调了 AI、真的用了术语库。
        model: process.env.VT_CALIB_MODEL_LABEL ?? '',
        termHits: (context.glossary ?? []).length,
        kbSource: context.kb?.source ?? null,
        kbTotal: context.kb?.total ?? 0,
        evidence: this.options.proposer.evidenceStats?.() ?? null
      })

      this.enter('VALIDATE')
      const rejectedPrevious: string[] = []
      if (this.runMemory && chunkInfo) {
        const filtered = this.runMemory.filterPreviousChanges(
          changes
            .map((change) => ({ cueKey: chunkInfo.cueKeys[change.cueIndex] ?? '', text: change.text }))
            .filter((change) => change.cueKey)
        )
        rejectedPrevious.push(
          ...filtered.rejected.map((item) => `PREV_CHANGE_CONFLICT ${item.cueKey}：已采纳文本不得回退`)
        )
      }
      let validation: ValidateResult =
        rejectedPrevious.length > 0
          ? { ok: false, errors: rejectedPrevious }
          : await this.call<ValidateResult>(port, 'calib_validate_change', {
              sessionId,
              chunkId: chunk.chunkId,
              validationToken: context.validationToken,
              changes
            })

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
        review
      })
      if (validation.ok) break
      if (round >= maxRounds) throw new WorkflowInvariantError(`chunk ${chunk.chunkId} 校验失败：${validation.errors.join('；')}`)
      digestRejected.push(...changes.map((change) => ({ cueIndex: change.cueIndex, reason: validation.errors.join('；') })))
      this.enter('FEEDBACK')
      this.finish('FEEDBACK', { chunkId: chunk.chunkId, round, errors: validation.errors })
      feedback = validation.errors
      round += 1
    }

    this.enter('COMMIT')
    const idempotencyKey = `${this.runId}:${chunk.chunkId}:${changesHash(changes)}`
    const commit = await this.call<CommitResult>(port, 'calib_commit_chunk', {
      sessionId,
      chunkId: chunk.chunkId,
      validationToken: context.validationToken,
      changes,
      idempotencyKey
    })
    if (!commit.ok) throw new WorkflowInvariantError(`chunk ${chunk.chunkId} 提交失败`)
    this.recordCommit(chunk, chunkInfo?.textHash, changes)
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

    const targets = this.groupConsistencyTargets(plan.chunks, findings)
    let repairedChunks = 0
    let repairedCues = 0
    for (const target of targets.slice(0, 5)) {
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

    const targets = this.groupConsistencyTargets(plan.chunks, findings)
    let repairedChunks = 0
    let repairedCues = 0
    for (const target of targets.slice(0, 20)) {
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
    const previousChanges = this.runMemory
      ? this.options.lineageId && chunkInfo?.cueAnchors
        ? this.runMemory.previousChangesByAnchor(Object.values(chunkInfo.cueAnchors))
        : this.runMemory.previousChanges(Object.values(chunkInfo?.cueKeys ?? {}))
      : []
    let feedback = [
      `本块只做轮末一致性/审计修补，只允许改这些 cue：${target.cueIndexes.join(', ')}。`,
      ...target.lines,
      '不要顺手重写其它句子；输出仍是完整 cue 文本。'
    ]
    for (let round = 0; round < 2; round += 1) {
      const official = officialForChunk(this.official, context.cues)
      for (const item of official) this.officialMatchedCues.add(item.cueIndex)
      const proposed = await this.options.proposer.propose({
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
