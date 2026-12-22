
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { LlmGateway } from '@vt/agent-core'
import { CalibRegistry } from '@vt/calib/registry'
import {
  RoundDriver,
  buildMapPrompt,
  buildReducePrompt,
  chapterPlaceholder,
  deterministicMeta,
  deterministicSegments10,
  extractJsonObject,
  mergeChapterSegments,
  parseChapterOutput,
  parseSrtCues,
  presetFor,
  presetSnapshot,
  sampleSegmentCues,
  validateSegments10,
  validateSummaryTitle,
  SUMMARY_MAP_SYSTEM,
  SUMMARY_REDUCE_SYSTEM,
  type ChapterOutput,
  type DriveReport,
  type RoundRunRequest,
  type RoundRunResult,
  type SummaryDocument,
  type SummarySegment10
} from '@vt/calib/rounds'
import { CalibMemoryStore, CalibRunMemory, emptyDigest, type SemanticDigest } from '@vt/calib/memory'
import { WikiToolPort } from '@vt/calib/wiki'
import { ContextBuilder, SpillStore } from '@vt/calib/context'
import {
  acquireDreamLock,
  confidenceScore,
  consolidate,
  selectPromotable,
  type DreamCase,
  type DreamResult,
  type KbCandidate
} from '@vt/calib/learning'
import {
  AgentProposer,
  CalibWorkflow,
  MarkerProposer,
  NoopProposer,
  StdioCalibToolPort,
  WorkflowCancelledError,
  collectGlobalTermEvidence,
  nextRoundArtifactPath,
  preferredResumeArtifact,
  readCalibrationChain,
  renderTermEvidence,
  type CalibCue,
  type CalibProposer,
  type CalibToolPort,
  type WorkflowEvent
} from '@vt/calib/workflow'
import type {
  CalibHostEvent,
  CalibHostJobStatus,
  CalibHostLineageRound,
  CalibHostLineageStartParams,
  CalibHostLineageStatus,
  CalibHostStartParams
} from '@vt/shared'
import { resolveBudgetMs } from './budget'

interface HostJobRecord {
  status: CalibHostJobStatus
  controller: AbortController
  params: CalibHostStartParams
  port?: StdioCalibToolPort
}

export interface CalibHostServiceOptions {
  workRoot?: string
  onEvent?: (event: CalibHostEvent) => void
}

function now(): number {
  return Date.now()
}

/**
 * v3 W3：校准作业真正落点（utilityProcess / CI stdio 同链路）。
 *
 * - 一作业一 run 一 Python MCP 进程（ADR-106）；
 * - proposer 三态：noop / marker（门禁）/ agent（LlmGateway + 证据工具子代理）；
 * - 密钥仅在 params.ai 里内存持有，不落日志、不落盘；
 * - 事件经 onEvent → RpcEvent('calib.event') 推给 Main，seq 由 Main 事件桥分配。
 */
export class CalibHostService {
  private readonly jobs = new Map<string, HostJobRecord>()
  private seq = 0
  private readonly workRoot: string
  private readonly registries = new Map<string, CalibRegistry>()
  private readonly lineageParams = new Map<string, CalibHostLineageStartParams>()
  private readonly driving = new Map<string, Promise<DriveReport>>()
  private readonly lineageQueue: Array<{
    lineageId: string
    params: CalibHostLineageStartParams
    opts: { forced?: boolean; resume?: boolean; round?: 'R1' | 'R2' | 'SUMMARY' }
  }> = []
  private activeLineages = 0
  private readonly maxConcurrentLineages: number
  private readonly summaryAborts = new Map<string, AbortController>()
  private readonly summaryPorts = new Map<string, StdioCalibToolPort>()
  private dreamTimer: NodeJS.Timeout | undefined

  constructor(private readonly options: CalibHostServiceOptions = {}) {
    this.workRoot = options.workRoot ?? path.join(os.tmpdir(), 'vt-calib-jobs')
    const configured = Number.parseInt(process.env.VT_CALIB_MAX_CONCURRENCY ?? '', 10)
    this.maxConcurrentLineages = Number.isFinite(configured) && configured > 0
      ? Math.min(8, configured)
      : 1
  }

  // ---------- v3 W5：谱系与轮次驱动器 ----------

  /** registry 按 workRoot 隔离（一工作根一登记簿），避免跨作业/跨测试串谱系。 */
  private registryFor(workRoot?: string): CalibRegistry {
    const root = workRoot ?? this.workRoot
    let registry = this.registries.get(root)
    if (!registry) {
      registry = new CalibRegistry(path.join(root, 'calib-registry'))
      // D5：重启后在途轮标 interrupted，不自动复活。
      registry.markInterruptedOnRecovery()
      this.registries.set(root, registry)
    }
    return registry
  }

  private registryOfLineage(lineageId: string): CalibRegistry {
    const paramRoot = this.lineageParams.get(lineageId)?.workRoot
    if (paramRoot) return this.registryFor(paramRoot)
    // resolve-only 谱系（尚未 lineageStart）：在已建 registry 中按身份查找。
    for (const registry of this.registries.values()) {
      if (registry.getLineage(lineageId)) return registry
    }
    return this.registryFor()
  }

  /** v3 W7：只解析谱系身份不开跑（面板徽章/历史用）。 */
  lineageResolve(params: { sourcePath: string; mode: string; workRoot?: string; rootPath?: string }): CalibHostLineageStatus {
    const { lineageId } = this.resolveSource(params)
    return this.lineageStatus(lineageId)
  }

  lineageStart(params: CalibHostLineageStartParams): CalibHostLineageStatus {
    const { lineageId } = this.resolveSource(params)
    this.lineageParams.set(lineageId, params)
    if (!this.driving.has(lineageId) && !this.lineageQueue.some((item) => item.lineageId === lineageId)) {
      this.lineageQueue.push({ lineageId, params, opts: { forced: params.forced, resume: params.resume, round: params.round } })
      this.pumpLineages()
    }
    return this.lineageStatus(lineageId)
  }

  /**
   * 谱系身份解析 + 「已校产物不是新片源」的登记。
   *
   * 用户把 `.calib.srt` 再丢进来时，指纹是产物指纹，直接 resolve 会开出新谱系、
   * 从 R1 重跑一校——这正是「二校退化成重复一校」的 v3 入口。这里改为：
   * 锚定原始源，把产物登记为该谱系的一校产物，于是下一待办轮自然是 R2。
   * 登记幂等（已有一校产物即跳过），不写任何字幕内容。
   */
  private resolveSource(params: { sourcePath: string; mode: string; workRoot?: string; rootPath?: string }): { lineageId: string } {
    const sourcePath = path.resolve(params.sourcePath)
    if (!fs.existsSync(sourcePath)) throw new Error(`源文件不存在：${sourcePath}`)
    const registry = this.registryFor(params.workRoot)
    const sha256 = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')
    const known = registry.getArtifact(sha256)
    if (known) return { lineageId: known.lineageId }
    const chain = readCalibrationChain(sourcePath)
    if (!chain.calibrated) {
      return { lineageId: registry.resolve({ sha256, mode: params.mode, path: sourcePath }).lineage.id }
    }
    // 流水线二校的输入在一校作业工作目录（file_xxx/xxx.calib.srt），原始源仍在原片目录；
    // 调用方显式传 rootPath 时以它作为链首，不再要求原始源与产物同目录。
    const rootPath = params.rootPath?.trim() ? path.resolve(params.rootPath.trim()) : chain.rootPath
    if (!fs.existsSync(rootPath)) {
      throw new Error(
        `「${path.basename(sourcePath)}」是校准产物，但原始源 ${rootPath} 不在：无法建立谱系。` +
          '请把原始源放回同目录，或改用「再次校准（二校）」作业入口。'
      )
    }
    const rootSha = createHash('sha256').update(fs.readFileSync(rootPath)).digest('hex')
    const resolved = registry.resolve({ sha256: rootSha, mode: params.mode, path: rootPath })
    const lineageId = resolved.lineage.id
    this.adoptAsFirstPassArtifact(lineageId, params.workRoot, sourcePath)
    return { lineageId }
  }

  /** 把既有（v2 作业产出的）一校产物记成该谱系的 R1 产物：只记账，不伪造校准内容。 */
  private adoptAsFirstPassArtifact(lineageId: string, workRoot: string | undefined, artifactPath: string): void {
    const registry = this.registryFor(workRoot)
    const rounds = registry.roundsOf(lineageId)
    if (rounds.some((round) => round.round === 'R1' && round.status === 'done')) return
    if (rounds.some((round) => round.status === 'running')) return
    const adoptPath = preferredResumeArtifact(artifactPath) ?? artifactPath
    if (!fs.existsSync(adoptPath)) return
    const sha = createHash('sha256').update(fs.readFileSync(adoptPath)).digest('hex')
    const preset = presetFor('R1')
    const reservation = registry.reserve(lineageId, 'R1')
    const runId = `adopt:${sha.slice(0, 12)}`
    registry.start(reservation.id, runId, presetSnapshot(preset))
    registry.settle(runId, { outSha256: sha, outPath: adoptPath })
  }

  lineageResume(
    lineageId: string,
    params?: CalibHostLineageStartParams,
    workRoot?: string
  ): CalibHostLineageStatus {
    const existing = this.lineageParams.get(lineageId)
    const effective = existing
      ? { ...existing, ...(params ?? {}) }
      : params
    if (!effective) throw new Error(`谱系 ${lineageId} 无启动参数（需先 lineageStart）`)
    this.lineageParams.set(lineageId, effective)
    if (!this.driving.has(lineageId) && !this.lineageQueue.some((item) => item.lineageId === lineageId)) {
      this.lineageQueue.push({ lineageId, params: effective, opts: { resume: true } })
      this.pumpLineages()
    }
    return this.lineageStatus(lineageId, workRoot ?? effective.workRoot)
  }

  lineageCancel(lineageId: string): CalibHostLineageStatus {
    this.lineageQueue.splice(0, this.lineageQueue.length, ...this.lineageQueue.filter((item) => item.lineageId !== lineageId))
    const runId = this.registryOfLineage(lineageId).activeRun(lineageId)
    if (runId && this.jobs.has(runId)) this.cancel(runId)
    this.summaryAborts.get(lineageId)?.abort()
    this.summaryPorts.get(lineageId)?.kill()
    this.summaryPorts.delete(lineageId)
    return this.lineageStatus(lineageId)
  }

  lineageStatus(lineageId: string, workRoot?: string): CalibHostLineageStatus {
    const registry = workRoot ? this.registryFor(workRoot) : this.registryOfLineage(lineageId)
    const lineage = registry.getLineage(lineageId)
    if (!lineage) throw new Error(`未知谱系：${lineageId}`)
    const map = (round: ReturnType<CalibRegistry['roundsOf']>[number]): CalibHostLineageRound => ({
      round: round.round,
      status: round.status,
      runId: round.runId,
      outPath: round.outPath,
      blockerCode: round.blockerCode,
      forced: round.forced,
      presetVersion: round.preset?.presetVersion
    })
    const params = this.lineageParams.get(lineageId)
    const memoryRoot = params?.workRoot ?? workRoot ?? this.workRoot
    let digest: CalibHostLineageStatus['digest']
    if (params) {
      const memPath = path.join(memoryRoot, 'lineage', lineageId, 'memory.jsonl')
      if (fs.existsSync(memPath)) {
        const store = new CalibMemoryStore()
        store.load(memPath)
        const rec = store
          .query<{ stats: { chunksDone: number; chunksTotal: number }; confirmedTerms: unknown[]; unresolved: unknown[] }>({
            layer: 'L3',
            lineageId
          })
          .filter((r) => r.key.endsWith(':digest'))
          .pop()
        if (rec) {
          digest = {
            chunksDone: rec.payload.stats.chunksDone,
            chunksTotal: rec.payload.stats.chunksTotal,
            confirmed: rec.payload.confirmedTerms.length,
            unresolved: rec.payload.unresolved.length
          }
        }
      }
    }
    return {
      lineageId,
      state: lineage.state,
      revision: lineage.revision,
      mode: lineage.mode,
      rounds: registry.roundsOf(lineageId).map(map),
      recoverable: registry.roundsOf(lineageId).filter((r) => r.status === 'interrupted').map(map),
      activeRun: registry.activeRun(lineageId),
      driving: this.driving.has(lineageId),
      queued: this.lineageQueue.some((item) => item.lineageId === lineageId),
      ...(digest ? { digest } : {})
    }
  }

  private pumpLineages(): void {
    while (this.activeLineages < this.maxConcurrentLineages && this.lineageQueue.length > 0) {
      const next = this.lineageQueue.shift()!
      if (this.driving.has(next.lineageId)) continue
      this.activeLineages += 1
      this.kickDrive(next.lineageId, next.params, next.opts)
    }
  }

  private kickDrive(
    lineageId: string,
    params: CalibHostLineageStartParams,
    opts: { forced?: boolean; resume?: boolean; round?: 'R1' | 'R2' | 'SUMMARY' }
  ): void {
    const driver = new RoundDriver(this.registryFor(params.workRoot), (request) =>
      request.round === 'SUMMARY' ? this.runSummary(request, params) : this.runRound(request, params)
    )
    const chunkPolicy =
      params.maxCues && params.maxChars
        ? { maxCues: params.maxCues, maxChars: params.maxChars }
        : undefined
    const promise = driver
      .drive(lineageId, {
        forced: opts.forced,
        resume: opts.resume,
        round: opts.round,
        ...(chunkPolicy ? { chunkPolicy } : {}),
        stopAfter: params.stopAfter ?? 'SUMMARY',
        onEvent: (event) => {
          this.options.onEvent?.({
            jobId: `lineage:${lineageId}`,
            type: 'stage',
            at: new Date().toISOString(),
            state: event.type,
            data: event as unknown as Record<string, unknown>
          })
        }
      })
      .then((report) => {
        this.options.onEvent?.({
          jobId: `lineage:${lineageId}`,
          type: 'stage',
          at: new Date().toISOString(),
          state: 'drive/stopped',
          data: report as unknown as Record<string, unknown>
        })
        return report
      })
      .catch((error) => {
        // driver 抛出的未处理异常如果逃出 Promise 链，Node 可能直接退出（Host 静默消失）。
        // 这里记录并转成可查询的失败报告，保证 pumpLineages 的 finally 一定执行。
        const message = error instanceof Error ? error.message : String(error)
        this.options.onEvent?.({
          jobId: `lineage:${lineageId}`,
          type: 'stage',
          at: new Date().toISOString(),
          state: 'drive/failed',
          data: { message }
        })
        const report: DriveReport = {
          lineageId,
          state: 'failed',
          rounds: [],
          stopped: 'blocked',
          recoverable: []
        }
        return report
      })
      .finally(() => {
        this.driving.delete(lineageId)
        this.activeLineages = Math.max(0, this.activeLineages - 1)
        this.pumpLineages()
      })
    this.driving.set(lineageId, promise)
  }

  /** 一轮 = 一个既有 calib 作业（一 run 一 Python MCP 进程），settle 以 verify 通过为准。 */
  private async runRound(request: RoundRunRequest, params: CalibHostLineageStartParams): Promise<RoundRunResult> {
    const workRoot = params.workRoot ?? this.workRoot
    const registry = this.registryFor(workRoot)
    const lineage = registry.getLineage(request.lineageId)
    if (!lineage) return { ok: false, blockerCode: 'UNKNOWN_LINEAGE' }
    const workDir = path.join(workRoot, 'lineage', request.lineageId, request.round)
    const outputDir = params.outputDir?.trim()
    const artifact = request.round === 'R1'
      ? nextRoundArtifactPath(request.sourcePath)
      : nextRoundArtifactPath(request.resumeFrom || request.sourcePath)
    const outPath = outputDir ? path.join(outputDir, path.basename(artifact)) : undefined
    const parent = registry
      .roundsOf(request.lineageId)
      .filter((round) => round.status === 'done' && round.runId)
      .pop()
    this.start({
      jobId: request.runId,
      runId: request.runId,
      sourcePath: request.sourcePath,
      mode: lineage.mode,
      workDir,
      workRoot,
      ...(outPath ? { outPath } : {}),
      memoryPath: path.join(workRoot, 'lineage', request.lineageId, 'memory.jsonl'),
      lineageId: request.lineageId,
      parentRunId: parent?.runId,
      engine: 'delegate',
      sessionStyle: request.preset.validationPolicy.style,
      roundNo: request.preset.roundNo,
      resumeFrom: request.resumeFrom,
      retrySkipped: params.retrySkipped === true,
      maxCues: request.preset.chunkPolicy.maxCues,
      maxChars: request.preset.chunkPolicy.maxChars,
      ...(params.chunkConcurrency ? { chunkConcurrency: params.chunkConcurrency } : {}),
      ...(params.prefetchWindow ? { prefetchWindow: params.prefetchWindow } : {}),
      ...(params.maxTotalTokens ? { maxTotalTokens: params.maxTotalTokens } : {}),
      python: params.python,
      proposer: params.proposer ?? { kind: 'marker' }
    })
    // 2026-12-09：轮次等待预算按源字幕 cue 数缩放。固定 10 分钟只够短
    // 视频；45 分钟片（约 1100 cue / 29 块、每块约 3 分钟）需约 90 分钟，
    // 固定预算会把健康的长校准在 10 分钟处误杀（历次 RUN_EXCEPTION 主因）。
    let roundTimeoutMs = 600000
    try {
      const cueCount = parseSrtCues(fs.readFileSync(request.sourcePath, 'utf8')).length
      roundTimeoutMs = Math.max(600000, cueCount * 10 * 1000)
    } catch { /* 读不到源就用默认预算 */ }
    const settled = await this.waitSettled(request.runId, roundTimeoutMs)
    if (settled.state === 'done' && settled.outputPath) {
      const outSha256 = createHash('sha256').update(fs.readFileSync(settled.outputPath)).digest('hex')
      return { ok: true, outPath: settled.outputPath, outSha256 }
    }
    if (settled.state === 'cancelled') return { ok: false, cancelled: true }
    return { ok: false, blockerCode: settled.error ?? 'ROUND_FAILED' }
  }

  /** v3 W7：SUMMARY 轮 = 只读 map-reduce（不走 commit 链）；侧车 summary.json 为唯一产物。 */
  private async runSummary(request: RoundRunRequest, params: CalibHostLineageStartParams): Promise<RoundRunResult> {
    const workRoot = params.workRoot ?? this.workRoot
    const registry = this.registryFor(workRoot)
    const lineage = registry.getLineage(request.lineageId)
    if (!lineage) return { ok: false, blockerCode: 'UNKNOWN_LINEAGE' }
    const base = request.resumeFrom
    if (!base || !fs.existsSync(base)) return { ok: false, blockerCode: 'MISSING_ARTIFACT' }
    const workDir = path.join(workRoot, 'lineage', request.lineageId, 'SUMMARY')
    fs.mkdirSync(workDir, { recursive: true })
    const baseShaBefore = createHash('sha256').update(fs.readFileSync(base)).digest('hex')
    const cues = parseSrtCues(fs.readFileSync(base, 'utf8'))
    if (!cues.length) return { ok: false, blockerCode: 'EMPTY_SOURCE' }

    const store = new CalibMemoryStore()
    const memoryPath = path.join(workRoot, 'lineage', request.lineageId, 'memory.jsonl')
    if (fs.existsSync(memoryPath)) store.load(memoryPath)
    const r2 = registry
      .roundsOf(request.lineageId)
      .filter((round) => round.round === 'R2' && round.status === 'done')
      .pop()
    const runMemory = new CalibRunMemory(store, {
      sourceSha256: lineage.anchorSha256,
      mode: lineage.mode,
      runId: request.runId,
      parentRunId: r2?.runId,
      lineageId: request.lineageId
    })
    const digest = runMemory.lineageDigest('SUMMARY') ?? emptyDigest()
    const segments = mergeChapterSegments(digest.chapterCandidates, cues.length)
    const confirmedTerms = digest.confirmedTerms.map((term) => term.canonical)

    const config = params.proposer
    const roles = config && config.kind === 'agent' ? config.ai?.roles : undefined
    const gateway = roles && Object.keys(roles).length ? new LlmGateway({ roles }) : undefined
    const role = roles && 'summarizer' in roles ? 'summarizer' : 'proposer'
    const builder = new ContextBuilder({ windowTokens: params.proposer?.contextTokens ?? 128_000 })
    const controller = new AbortController()
    this.summaryAborts.set(request.lineageId, controller)
    const blockers: string[] = []
    const chapters: ChapterOutput[] = []
    const emit = (state: string, data: Record<string, unknown>): void => {
      this.options.onEvent?.({
        jobId: `lineage:${request.lineageId}`,
        type: 'stage',
        at: new Date().toISOString(),
        state,
        data
      })
    }
    const port = new StdioCalibToolPort({
      command: params.python.exe,
      args: [...(params.python.argsPrefix ?? []), params.python.serverPath],
      cwd: params.python.cwd ?? process.cwd(),
      env: { ...process.env, ...(params.python.env ?? {}) },
      timeoutMs: 60000
    })
    this.summaryPorts.set(request.lineageId, port)
    try {
      await port.start()
      for (let i = 0; i < segments.length; i += 1) {
        if (controller.signal.aborted) return { ok: false, cancelled: true }
        const segment = segments[i]
        const sample = sampleSegmentCues(cues, segment, 2400, confirmedTerms)
        let chapter: ChapterOutput | undefined
        if (gateway) {
          try {
            const assembled = builder.assemble([
              { kind: 'chunk-cues', text: buildMapPrompt(sample, segment, confirmedTerms) },
              { kind: 'digest', text: JSON.stringify({ confirmedTerms: digest.confirmedTerms.slice(0, 80) }) }
            ])
            const response = await gateway.providerFor(role).complete({
              messages: [
                { role: 'system', content: SUMMARY_MAP_SYSTEM },
                { role: 'user', content: assembled.text }
              ],
              maxTokens: 1200,
              responseFormat: 'json_object',
              signal: controller.signal
            })
            chapter = parseChapterOutput(response.content, segment)
          } catch {
            chapter = undefined
          }
        }
        if (!chapter) {
          chapter = chapterPlaceholder(cues, segment, i)
          blockers.push(`MAP_FAILED segment ${i + 1}`)
        }
        chapters.push(chapter)
        emit('summary/map', { segment: i + 1, total: segments.length, degraded: Boolean(chapter.degraded) })
      }
      if (controller.signal.aborted) return { ok: false, cancelled: true }

      let meta: { title: string; tags: string[]; synopsis: string } | undefined
      let segments10: SummarySegment10[] | undefined
      if (gateway) {
        try {
          const response = await gateway.providerFor(role).complete({
            messages: [
              { role: 'system', content: SUMMARY_REDUCE_SYSTEM },
              { role: 'user', content: buildReducePrompt(chapters, confirmedTerms, cues.length) }
            ],
            maxTokens: 2000,
            responseFormat: 'json_object',
            signal: controller.signal
          })
          const raw = extractJsonObject(response.content)
          segments10 = validateSegments10(raw?.segments10, cues.length, cues)
          // 防幻觉委托引擎：tags 必须字幕真实出现（_build_tags 佐证过滤/分层补足）。
          const session = await port.callTool<{ sessionId: string }>('calib_session_open', {
            sourcePath: base,
            mode: lineage.mode,
            workDir,
            engine: 'delegate',
            round: 3,
            readOnly: true,
            lineageId: request.lineageId
          })
          const finalized = await port.callTool<{ meta: { title: string; tags: string[] } }>('calib_meta', {
            sessionId: session.sessionId,
            action: 'finalize',
            raw: response.content
          })
          const synopsis = typeof raw?.synopsis === 'string' ? raw.synopsis.slice(0, 300) : ''
          const finalizedTitle = finalized.meta.title || '字幕总结'
          // 标题合规：≤80 字、【游戏名】…【主播名】；不合格就退回章节标题（不阻断作业）。
          if (validateSummaryTitle(finalizedTitle)) {
            meta = { title: finalizedTitle, tags: finalized.meta.tags ?? [], synopsis }
          } else {
            meta = { title: deterministicMeta(cues, chapters, digest.confirmedTerms).title, tags: finalized.meta.tags ?? [], synopsis }
          }
          await port.callTool('calib_session_close', { sessionId: session.sessionId }).catch(() => undefined)
        } catch {
          meta = undefined
        }
      }
      if (!meta) {
        meta = deterministicMeta(cues, chapters, digest.confirmedTerms)
        blockers.push('REDUCE_DEGRADED')
      }
      if (!segments10) {
        segments10 = deterministicSegments10(cues.length, chapters, segments, cues)
        if (!blockers.includes('REDUCE_DEGRADED')) blockers.push('SEGMENTS10_DEGRADED')
      }
      emit('summary/reduce', { title: meta.title, tags: meta.tags.length, blockers })

      const doc: SummaryDocument = {
        schemaVersion: 1,
        lineageId: request.lineageId,
        round: 'SUMMARY',
        runId: request.runId,
        generatedAt: new Date().toISOString(),
        title: meta.title,
        tags: meta.tags,
        synopsis: meta.synopsis,
        chapters,
        segments10,
        termSuggestions: digest.confirmedTerms.slice(0, 60).map((term) => ({ wrong: term.wrong, canonical: term.canonical, tier: term.tier })),
        unresolved: digest.unresolved.slice(0, 40).map((item) => ({ term: item.term, candidates: item.candidates, rejectReasons: item.rejectReasons })),
        blockers,
        ...(gateway ? { usage: gateway.usage() } : {})
      }
      const summaryPath = path.join(workDir, 'summary.json')
      fs.writeFileSync(summaryPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
      // 只读门禁：r2_out 前后 hash 必须一致（壳侧 commit 硬拒之外的第二道保险）。
      const baseShaAfter = createHash('sha256').update(fs.readFileSync(base)).digest('hex')
      if (baseShaAfter !== baseShaBefore) return { ok: false, blockerCode: 'READONLY_VIOLATION' }
      const outSha256 = createHash('sha256').update(fs.readFileSync(summaryPath)).digest('hex')
      return { ok: true, outPath: summaryPath, outSha256 }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, cancelled: true }
      return { ok: false, blockerCode: error instanceof Error ? error.message.slice(0, 120) : 'SUMMARY_EXCEPTION' }
    } finally {
      this.summaryAborts.delete(request.lineageId)
      this.summaryPorts.delete(request.lineageId)
      await port.close().catch(() => undefined)
    }
  }

  private async waitSettled(jobId: string, timeoutMs = 600000): Promise<CalibHostJobStatus> {
    const started = Date.now()
    for (;;) {
      const status = this.require(jobId).status
      if (status.state === 'done' || status.state === 'failed' || status.state === 'cancelled') return status
      if (Date.now() - started > timeoutMs) throw new Error(`轮次作业超时：${jobId}`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  /** v3 W8.1：显式 promote RPC——候选经置信闸后才入权威学习库（绝不自动入库）。 */
  async kbPromote(params: {
    lineageId: string
    kbPath: string
    minConfidence?: number
  }): Promise<{ state: string; promoted: string[]; skipped: Array<{ key: string; reason: string }>; reason?: string }> {
    const started = this.lineageParams.get(params.lineageId)
    if (!started) throw new Error(`谱系 ${params.lineageId} 无启动参数（需先 lineageStart）`)
    const memoryPath = path.join(started.workRoot ?? this.workRoot, 'lineage', params.lineageId, 'memory.jsonl')
    const store = new CalibMemoryStore()
    if (fs.existsSync(memoryPath)) store.load(memoryPath)
    const memory = new CalibRunMemory(store, {
      runId: `promote-${now()}`,
      sourceSha256: '',
      mode: '',
      lineageId: params.lineageId
    })
    const candidates = memory.kbCandidates() as unknown as KbCandidate[]
    const entries = selectPromotable(candidates, params.minConfidence)
    if (entries.length === 0) return { state: 'skip', reason: '无过闸候选（候选不自动入库）', promoted: [], skipped: [] }
    const port = new StdioCalibToolPort({
      command: started.python.exe,
      args: [...(started.python.argsPrefix ?? []), started.python.serverPath],
      cwd: process.cwd(),
      env: { ...process.env },
      timeoutMs: 60000
    })
    try {
      await port.start()
      return await port.callTool<{ state: string; promoted: string[]; skipped: Array<{ key: string; reason: string }>; reason?: string }>(
        'calib_kb_promote',
        { kbPath: params.kbPath, entries, ...(params.minConfidence !== undefined ? { minConfidence: params.minConfidence } : {}) }
      )
    } finally {
      await port.close().catch(() => undefined)
    }
  }

  /** v3 W8.1：dream 固化后台任务（锁 + 间隔节流，不阻塞校准）。 */
  startDream(workRoot?: string): void {
    if (this.dreamTimer) return
    const root = workRoot ?? this.workRoot
    this.dreamTimer = setInterval(() => {
      void this.runDream(root).catch(() => undefined)
    }, 60_000)
    this.dreamTimer.unref()
  }

  stopDream(): void {
    if (this.dreamTimer) clearInterval(this.dreamTimer)
    this.dreamTimer = undefined
  }

  async runDream(root?: string): Promise<DreamResult> {
    const dreamRoot = root ?? this.workRoot
    const release = acquireDreamLock(path.join(dreamRoot, '.dream-lock'))
    if (!release) return { ran: false, reason: 'throttled' }
    try {
      const statePath = path.join(dreamRoot, 'dream-state.json')
      const state = fs.existsSync(statePath)
        ? (JSON.parse(fs.readFileSync(statePath, 'utf8')) as { lastDreamAt: number; cases: DreamCase[] })
        : { lastDreamAt: 0, cases: [] }
      const incoming: DreamCase[] = []
      const rejections: Array<{ reason: string; count?: number }> = []
      const lineageRoot = path.join(dreamRoot, 'lineage')
      if (fs.existsSync(lineageRoot)) {
        for (const dir of fs.readdirSync(lineageRoot)) {
          const memPath = path.join(lineageRoot, dir, 'memory.jsonl')
          if (!fs.existsSync(memPath)) continue
          const store = new CalibMemoryStore()
          store.load(memPath)
          const cand = store
            .query<{ candidates: KbCandidate[] }>({ layer: 'L3' })
            .filter((record) => record.key.endsWith(':kb-candidates'))
            .pop()
          for (const candidate of cand?.payload.candidates ?? []) {
            incoming.push({
              key: `${candidate.mode}|${candidate.term}|${candidate.official}`,
              reason: 'term-candidate',
              term: candidate.term,
              official: candidate.official,
              confidence: confidenceScore(candidate),
              hits: candidate.count,
              lastSeen: Date.now()
            })
          }
          const dig = store
            .query<SemanticDigest>({ layer: 'L3' })
            .filter((record) => record.key.endsWith(':digest'))
            .pop()
          for (const error of dig?.payload.recurringErrors ?? []) rejections.push({ reason: error.pattern, count: error.count })
        }
      }
      const result = consolidate({
        cases: [...state.cases, ...incoming],
        rejections,
        now: Date.now(),
        lastDreamAt: state.lastDreamAt,
        minIntervalMs: 60_000,
        decayAfterMs: 7 * 24 * 3600 * 1000
      })
      if (result.ran) {
        fs.writeFileSync(
          statePath,
          `${JSON.stringify({ lastDreamAt: Date.now(), cases: result.cases, clusters: result.clusters }, null, 1)}\n`,
          'utf8'
        )
      }
      return result
    } finally {
      release()
    }
  }

  dispose(): void {
    this.cancelAll()
    this.stopDream()
    for (const controller of this.summaryAborts.values()) controller.abort()
    this.summaryAborts.clear()
    for (const port of this.summaryPorts.values()) port.kill()
    this.summaryPorts.clear()
    for (const record of this.jobs.values()) record.port?.kill()
    for (const registry of this.registries.values()) registry.close()
    this.registries.clear()
  }

  start(params: CalibHostStartParams): CalibHostJobStatus {
    const jobId = params.jobId ?? `job-${now()}-${++this.seq}`
    if (this.jobs.has(jobId)) throw new Error(`作业已存在：${jobId}`)
    const sourcePath = path.resolve(params.sourcePath)
    const outPath = params.outPath ? path.resolve(params.outPath) : undefined
    if (outPath && outPath === sourcePath) {
      throw new Error('输出路径不能与源字幕相同，请另存为其他文件')
    }
    const workDir =
      params.workDir ?? (outPath ? path.dirname(outPath) : path.join(params.workRoot ?? this.workRoot, jobId))
    const status: CalibHostJobStatus = {
      jobId,
      state: 'queued',
      stage: 'OPEN',
      sourcePath: params.sourcePath,
      mode: params.mode,
      runId: params.runId ?? jobId,
      parentRunId: params.parentRunId,
      lineageId: params.lineageId,
      workDir,
      outputPath:
        outPath ?? path.join(workDir, `${path.basename(sourcePath, path.extname(sourcePath))}.calib.srt`),
      startedAt: now(),
      updatedAt: now(),
      chunks: 0,
      commits: 0
    }
    const record: HostJobRecord = { status, controller: new AbortController(), params }
    this.jobs.set(jobId, record)
    this.emit(record, { type: 'job.started', at: new Date().toISOString(), data: { workDir } })
    void this.execute(record)
    return { ...status }
  }

  cancel(jobId: string): CalibHostJobStatus {
    const record = this.require(jobId)
    if (record.status.state !== 'running' && record.status.state !== 'queued') {
      throw new Error(`作业当前不可取消：${record.status.state}`)
    }
    record.status.state = 'cancelling'
    record.status.updatedAt = now()
    record.controller.abort()
    record.port?.kill()
    return { ...record.status }
  }

  resume(jobId: string): CalibHostJobStatus {
    const record = this.require(jobId)
    if (record.status.state !== 'cancelled' && record.status.state !== 'failed') {
      throw new Error(`作业当前不可恢复：${record.status.state}`)
    }
    record.controller = new AbortController()
    record.status.state = 'queued'
    record.status.error = undefined
    record.status.updatedAt = now()
    this.emit(record, { type: 'resumed', at: new Date().toISOString() })
    void this.execute(record)
    return { ...record.status }
  }

  status(jobId?: string): CalibHostJobStatus | CalibHostJobStatus[] {
    if (jobId) return { ...this.require(jobId).status }
    return [...this.jobs.values()].map((record) => ({ ...record.status }))
  }

  cancelAll(): void {
    for (const record of this.jobs.values()) {
      if (record.status.state === 'running' || record.status.state === 'queued') {
        record.controller.abort()
      }
    }
  }

  private require(jobId: string): HostJobRecord {
    const record = this.jobs.get(jobId)
    if (!record) throw new Error(`未知作业：${jobId}`)
    return record
  }

  private emit(record: HostJobRecord, input: Omit<CalibHostEvent, 'jobId'>): void {
    this.options.onEvent?.({ ...input, jobId: record.status.jobId })
  }

  private buildProposerRuntime(
    record: HostJobRecord,
    port: CalibToolPort,
    preset: ReturnType<typeof presetFor>
  ): {
    create: () => CalibProposer
    /** run 级全片专名证据表（PLAN 后调一次）；noop/marker 或异常时缺省/返回 null。 */
    buildGlobalEvidence?: (cues: CalibCue[], ctx: { sessionId: string }) => Promise<string | null>
  } {
    const config = record.params.proposer
    if (!config || config.kind === 'noop') return { create: () => new NoopProposer() }
    if (config.kind === 'marker') return { create: () => new MarkerProposer(config.marker ?? '（校准）') }
    if (config.configError) throw new Error(config.configError)
    const roles = config.ai?.roles
    if (!roles || !Object.keys(roles).length) {
      throw new Error('agent proposer 需要 ai.roles 配置（Main 服务端注入）')
    }
    const clusterConfig = (
      record.params as unknown as {
        cluster?: {
          enabled?: boolean
          members?: Array<{ role?: string; baseUrl?: string; apiKey?: string; model?: string }>
        }
      }
    ).cluster
    const clusterMembers = clusterConfig?.enabled
      ? (clusterConfig.members ?? []).filter(
          (m) => (!m.role || m.role === 'calibrate') && (m.baseUrl || m.apiKey || m.model)
        )
      : []
    // 每个 worker 独立 gateway，保证 per-propose 计量不串账；集群模式下按成员轮转端点/Key/模型实现真正并发加速。
    const spill = new SpillStore(record.status.workDir ?? path.join(this.workRoot, record.status.jobId))
    const webCircuit = { misses: 0, disabled: false }
    let memberCursor = 0
    const create = () => {
      const workerRoles = { ...roles }
      if (clusterMembers.length > 0 && workerRoles.proposer) {
        const member = clusterMembers[memberCursor % clusterMembers.length]
        memberCursor += 1
        workerRoles.proposer = {
          ...workerRoles.proposer,
          ...(member.baseUrl?.trim() ? { baseUrl: member.baseUrl.trim() } : {}),
          ...(member.apiKey?.trim() ? { apiKey: member.apiKey.trim() } : {}),
          ...(member.model?.trim() ? { model: member.model.trim() } : {})
        }
      }
      return new AgentProposer({
        gateway: new LlmGateway({ roles: workerRoles }),
        port,
        style: preset.validationPolicy.style,
        evidenceTools: config.evidenceTools ?? [...preset.toolAllowlist],
        evidencePreflight: true,
        maxTurns: preset.budget.maxTurns ?? config.maxTurns,
        maxToolCalls: preset.budget.maxToolCalls ?? config.maxToolCalls,
        ...(Number.isFinite(Number(config.maxTokensPerChunk ?? process.env.VT_CALIB_MAX_TOKENS_PER_CHUNK ?? NaN)) &&
        Number(config.maxTokensPerChunk ?? process.env.VT_CALIB_MAX_TOKENS_PER_CHUNK) > 0
          ? {
              maxTokensPerChunk: Math.floor(
                Number(config.maxTokensPerChunk ?? process.env.VT_CALIB_MAX_TOKENS_PER_CHUNK)
              )
            }
          : {}),
        budgetMs: resolveBudgetMs(preset.budget.budgetMs, config.budgetMs),
        singleShot: config.singleShot ?? process.env.VT_CALIB_SINGLE_SHOT !== '0',
        maxStalledTurns: 2,
        verifyJsonPatch: true,
        maxVerifyRetries: 2,
        ...(workerRoles.extractor ? { extractorRole: 'extractor' } : {}),
        ...(workerRoles.adjudicator ? { adjudicatorRole: 'adjudicator' } : {}),
        spill,
        webCircuit,
        contextBuilder: new ContextBuilder({ windowTokens: config?.contextTokens ?? 128_000, spill })
      })
    }
    const buildGlobalEvidence = async (cues: CalibCue[], ctx: { sessionId: string }): Promise<string | null> => {
      try {
        const gateway = new LlmGateway({ roles: { ...roles } })
        const report = await collectGlobalTermEvidence({
          gateway,
          role: roles.extractor ? 'extractor' : 'proposer',
          port,
          sessionId: ctx.sessionId,
          mode: record.status.mode,
          cues,
          ...(record.status.sourcePath ? { sourceName: path.basename(record.status.sourcePath) } : {}),
          webCircuit,
          ...(record.controller.signal ? { signal: record.controller.signal } : {})
        })
        return renderTermEvidence(report)
      } catch {
        // 全片证据构建失败静默回退 per-chunk 预检，不阻断作业。
        return null
      }
    }
    return { create, buildGlobalEvidence }
  }

  private async execute(record: HostJobRecord): Promise<void> {
    record.status.state = 'running'
    record.status.updatedAt = now()
    const params = record.params
    const preset = presetFor(params.roundNo === 2 ? 'R2' : params.roundNo === 3 ? 'SUMMARY' : 'R1')
    const enginePort = new StdioCalibToolPort({
      command: params.python.exe,
      args: [...(params.python.argsPrefix ?? []), params.python.serverPath],
      cwd: params.python.cwd ?? process.cwd(),
      env: { ...process.env, ...(params.python.env ?? {}) },
      timeoutMs: 60000
    })
    record.port = enginePort
    // 原生 TS wiki 能力优先；异常/0 命中回落 Python 引擎（VT_WIKI_NATIVE=0 可整体关闭）。
    const port = new WikiToolPort(enginePort, { timeoutMs: 15000 })
    const proposerRuntime = this.buildProposerRuntime(record, port, preset)
    const clusterCfg = (
      params as unknown as {
        cluster?: { enabled?: boolean; members?: Array<{ role?: string }> }
      }
    ).cluster
    const clusterCalCount = clusterCfg?.enabled
      ? (clusterCfg.members ?? []).filter((m) => !m.role || m.role === 'calibrate').length
      : 0
    const defaultConcurrency = clusterCfg?.enabled ? Math.min(6, Math.max(3, clusterCalCount * 2)) : 3
    const envConcurrency = Number(process.env.VT_CALIB_CHUNK_CONCURRENCY ?? NaN)
    const requestedConcurrency =
      params.chunkConcurrency ?? (Number.isFinite(envConcurrency) ? envConcurrency : defaultConcurrency)
    const chunkConcurrency = Number.isFinite(requestedConcurrency)
      ? Math.max(1, Math.min(6, Math.floor(requestedConcurrency)))
      : defaultConcurrency
    const envWindow = Number(process.env.VT_CALIB_PREFETCH_WINDOW ?? NaN)
    const prefetchWindow =
      params.prefetchWindow ?? (Number.isFinite(envWindow) && envWindow > 0 ? Math.floor(envWindow) : undefined)
    try {
      const workflow = new CalibWorkflow({
        runId: record.status.runId,
        sourcePath: record.status.sourcePath,
        mode: record.status.mode,
        workDir: record.status.workDir,
        outPath: record.status.outputPath,
        maxCues: params.maxCues ?? preset.chunkPolicy.maxCues,
        maxChars: params.maxChars ?? preset.chunkPolicy.maxChars,
        ...(Number.isFinite(Number(params.maxTotalTokens ?? process.env.VT_CALIB_MAX_TOTAL_TOKENS ?? NaN)) &&
        Number(params.maxTotalTokens ?? process.env.VT_CALIB_MAX_TOTAL_TOKENS) > 0
          ? {
              maxTotalTokens: Math.floor(
                Number(params.maxTotalTokens ?? process.env.VT_CALIB_MAX_TOTAL_TOKENS)
              )
            }
          : {}),
        ...(process.env.VT_CALIB_PROPOSE_CACHE === '0' ? { proposeCache: false } : {}),
        maxRounds: preset.feedbackPolicy.maxRounds,
        adjudication: preset.validationPolicy.adjudication === 'soft',
        maxOverridesPerChunk: preset.validationPolicy.maxOverridesPerChunk,
        memoryPath: params.memoryPath ?? path.join(params.workRoot ?? this.workRoot, 'calib-memory.jsonl'),
        parentRunId: params.parentRunId,
        lineageId: params.lineageId,
        engine: params.engine,
        sessionStyle: preset.validationPolicy.style,
        roundNo: params.roundNo,
        resumeFrom: params.resumeFrom,
        ...(params.officialPath ? { officialPath: params.officialPath } : {}),
        consistency: preset.validationPolicy.consistency,
        retrySkipped: params.retrySkipped === true,
        proposer: proposerRuntime.create(),
        createProposer: proposerRuntime.create,
        ...(proposerRuntime.buildGlobalEvidence ? { buildGlobalEvidence: proposerRuntime.buildGlobalEvidence } : {}),
        chunkConcurrency,
        ...(prefetchWindow ? { prefetchWindow } : {}),
        createPort: () => port,
        sediment: params.roundNo !== 3,
        signal: record.controller.signal,
        onEvent: (event) => this.onWorkflowEvent(record, event)
      })
      const report = await workflow.run()
      record.status.state = 'done'
      record.status.report = report
      record.status.outputPath = report.outputPath
      record.status.commits = report.committedChunks
      record.status.chunks = report.chunkCount
      record.status.updatedAt = now()
      this.emit(record, { type: 'job.done', at: new Date().toISOString(), data: { report } })
    } catch (error) {
      if (error instanceof WorkflowCancelledError || record.controller.signal.aborted) {
        record.status.state = 'cancelled'
        record.status.updatedAt = now()
        this.emit(record, { type: 'job.cancelled', at: new Date().toISOString() })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      record.status.state = 'failed'
      record.status.error = message
      record.status.updatedAt = now()
      this.emit(record, { type: 'job.failed', at: new Date().toISOString(), data: { error: message } })
    } finally {
      if (record.port === enginePort) record.port = undefined
      await enginePort.close().catch(() => undefined)
    }
  }

  private onWorkflowEvent(record: HostJobRecord, event: WorkflowEvent): void {
    if (event.type === 'state.entered' && event.state) {
      record.status.stage = event.state
      record.status.updatedAt = now()
      this.emit(record, { type: 'stage', at: event.at, state: event.state })
      return
    }
    if (event.type === 'step.finished' && event.state === 'PLAN') {
      record.status.chunks = Number((event.data as { count?: number } | undefined)?.count ?? record.status.chunks)
    }
    if (event.type === 'step.finished' && event.state === 'COMMIT') {
      record.status.commits += 1
      record.status.updatedAt = now()
      this.emit(record, {
        type: 'commit',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: event.data
      })
      return
    }
    if (event.type === 'step.finished' && event.state === 'VALIDATE') {
      this.emit(record, {
        type: 'validation',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: event.data
      })
      return
    }
    if (event.type === 'step.finished' && event.state === 'CONSISTENCY') {
      this.emit(record, {
        type: 'consistency',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: event.data
      })
      return
    }
    if (event.type === 'plan.cache' || event.type === 'chunk.propose.started' || event.type === 'chunk.propose.finished') {
      record.status.updatedAt = now()
      this.emit(record, {
        type: 'step',
        at: event.at,
        state: event.type,
        ...(event.chunkId ? { chunkId: event.chunkId } : {}),
        ...(event.data ? { data: event.data } : {})
      })
      return
    }
    if (event.type === 'run.resumed') {
      this.emit(record, { type: 'resumed', at: event.at })
    }
  }
}