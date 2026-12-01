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
  type PreviousChange
} from '@vt/calib-memory'
import { WorkflowEventLog, type WorkflowEvent } from './events'
import type { CalibToolPort } from './mcp-client'
import type { CalibCue, CalibProposer, ChunkContext, ProposedChange } from './proposer'
import { WorkflowStateMachine, type WorkflowState } from './state-machine'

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
  reviewer?: CalibReviewer
  arbiter?: CalibArbiter
  signal?: AbortSignal
  onEvent?: (event: WorkflowEvent) => void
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

  constructor(private readonly options: WorkflowOptions) {
    this.runId = options.runId ?? randomUUID()
    const workDir = path.resolve(options.workDir)
    fs.mkdirSync(workDir, { recursive: true })
    this.eventLog = new WorkflowEventLog(options.eventLogPath ?? path.join(workDir, 'run.events.jsonl'))
    this.reportPath = options.reportPath ?? path.join(workDir, 'workflow-report.json')
    this.outPath = options.outPath ?? path.join(workDir, `${path.basename(options.sourcePath, path.extname(options.sourcePath))}.calib.srt`)

    if (options.memoryStore || options.memoryPath) {
      this.memoryStore = options.memoryStore ?? new CalibMemoryStore()
      if (options.memoryPath) this.memoryStore.load(options.memoryPath)
      const sourceSha256 = fs.existsSync(options.sourcePath) ? sha256(fs.readFileSync(options.sourcePath)) : '0'.repeat(64)
      this.runMemory = new CalibRunMemory(this.memoryStore, {
        sourceSha256,
        mode: options.mode,
        runId: this.runId,
        parentRunId: options.parentRunId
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
  ): { textHash: string; cueKeys: Record<number, string> } | undefined {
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
      cues: cues.map((cue) => ({ cueIndex: cue.cueIndex, text: cue.lines.join('\n') }))
    })
    return { textHash, cueKeys: binding.cueKeys }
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
        workDir: path.resolve(this.options.workDir)
      })
      this.finish('OPEN', { ...session })

      this.enter('PLAN')
      const plan = await this.call<PlanResult>(port, 'calib_plan', {
        sessionId: session.sessionId,
        maxCues: this.options.maxCues ?? 40,
        maxChars: this.options.maxChars ?? 6000
      })
      this.finish('PLAN', { ...plan })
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
        this.append({
          type: 'resume.replay',
          chunkId: chunk.chunkId,
          data: { changes: changes.length, subtitleId, runId: this.runId, textHash: chunkInfo?.textHash }
        })
      }

      for (let index = priorCommits.length; index < plan.chunks.length; index += 1) {
        await this.runChunk(port, session.sessionId, plan.chunks[index], index)
      }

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
        durationMs: Date.now() - this.startedAt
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
      ? this.runMemory.previousChanges(Object.values(chunkInfo?.cueKeys ?? {}))
      : []
    let round = 0
    let feedback: string[] = []
    let changes: ProposedChange[] = []
    let review: WorkflowReport['reviews'][number] | undefined
    const maxRounds = this.options.maxRounds ?? 2
    for (;;) {
      this.enter('PROPOSE')
      const proposed = await this.options.proposer.propose({
        mode: this.options.mode,
        chunk: context,
        round,
        feedback,
        previousChanges
      })
      changes = proposed.map((change) => ({ cueIndex: change.cueIndex, text: change.text }))
      this.finish('PROPOSE', { chunkId: chunk.chunkId, round, changes })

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
}
