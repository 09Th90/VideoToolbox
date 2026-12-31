
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { LlmGateway, type GatewayUsage } from '@vt/agent-core'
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
import { ContextBuilder, SpillStore, blockBudget } from '@vt/calib/context'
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
  HermesGatewayClient,
  HermesProposer,
  MarkerProposer,
  NoopProposer,
  StdioCalibToolPort,
  WorkflowCancelledError,
  collectGlobalTermEvidence,
  nextRoundArtifactPath,
  preferredResumeArtifact,
  readCalibrationChain,
  renderTermEvidence,
  resolveFullContextBudget,
  type CalibCue,
  type CalibProposer,
  type CalibToolPort,
  type TermEvidenceDiagnostics,
  type TermEvidenceStats,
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
import {
  clampCalibClusterConcurrency,
  normalizeModelEffortValue,
  parseCalibClusterModelSpec,
  resolveCalibClusterModel,
  resolveEffortForModel
} from '@vt/shared'
import { resolveBudgetMs } from './budget'

/** 提议器后端选择：环境变量 VT_CALIB_PROPOSER_BACKEND 优先，其次 params.proposer.backend，默认 agent。 */
function resolveProposerBackend(config: { backend?: string }): 'agent' | 'hermes' {
  const env = (process.env.VT_CALIB_PROPOSER_BACKEND ?? '').trim().toLowerCase()
  const chosen = env || String(config.backend ?? '').trim().toLowerCase()
  return chosen === 'hermes' ? 'hermes' : 'agent'
}

interface HostJobRecord {
  status: CalibHostJobStatus
  controller: AbortController
  params: CalibHostStartParams
  port?: StdioCalibToolPort
}

interface ClusterBindingInfo {
  worker: number
  role: string
  member: string
  model: string
  /** 模型来源：成员行覆盖 / 子模型默认 / 继承全局文本模型。 */
  modelSource: 'member' | 'subModel' | 'global'
  /** 空字段继承全局 proposer 的配置项（不记录密钥值）。 */
  inherited: string[]
  /** 平台实际服务模型分布（来自响应 model 字段）；与配置 model 不同即别名/落点偏差。 */
  servedModels?: Record<string, number>
  observedModels?: string[]
  requests?: number
  completedRequests?: number
  promptTokens?: number
  completionTokens?: number
  cachedPromptTokens?: number
  timeouts?: number
  unaccountedTimeouts?: number
}

interface ClusterRuntimeInfo {
  enabled: boolean
  configuredMembers: number
  activeMembers: number
  reviewMembers: number
  fallbackToGlobal: boolean
  /** 子模型默认配置（配置值，已剥离 $ 思考档位）。 */
  subModel: string
  /** 请求的并发上限：0 = 自动。 */
  maxConcurrency: number
  bindings: ClusterBindingInfo[]
}

interface MediaRuntimeInfo {
  enabled: boolean
  resolved: boolean
  path?: string
  /** 模型可见的媒体工具名；未生效时为空数组。 */
  tools: string[]
  reason?: string
  /** 作业结束后回填的音画工具真实调用审计（来自 proposer usage）。 */
  toolCalls?: {
    calls: number
    available: number
    unavailable: number
    byTool: Record<string, { calls: number; available: number; unavailable: number; ms: number }>
    lastError?: string
  }
}

/** 从 URL 提取主机名；非法 URL 返回空串。 */
function hostOfUrl(url?: string): string {
  try {
    return url ? new URL(url).hostname : ''
  } catch {
    return ''
  }
}

/**
 * 把桌面设置里的音画后端配置映射为 Python MCP 子进程环境变量。
 * 仅内存传递密钥，不写入事件/报告；同源 ASR 密钥在未显式配置时沿用全局 proposer 密钥（保持旧行为）。
 */
function buildMediaEnv(
  media: MediaRuntimeInfo,
  params: CalibHostStartParams,
  globalProposer?: { apiKey?: string; baseUrl?: string }
): Record<string, string> {
  const env: Record<string, string> = {}
  if (!media.resolved) return env
  const set = (key: string, value?: string): void => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text) env[key] = text
  }
  const mediaConfig = params.mediaConfig
  const asr = mediaConfig?.asr
  const vision = mediaConfig?.vision
  if (asr) {
    set('VT_CALIB_MEDIA_ASR_MODE', asr.mode)
    set('VT_CALIB_MEDIA_ASR_PROTOCOL', asr.protocol)
    set('VT_CALIB_MEDIA_ASR_BASE_URL', asr.baseUrl)
    set('VT_CALIB_MEDIA_ASR_MODEL', asr.model)
    set('VT_CALIB_MEDIA_ASR_LANGUAGE', asr.language)
    set('VT_CALIB_MEDIA_ASR_PROMPT', asr.prompt)
    set('VT_CALIB_MEDIA_ASR_LOCAL_MODEL', asr.localModel)
    set('VT_CALIB_MEDIA_ASR_LOCAL_MODEL_DIR', asr.localModelDir)
  }
  if (asr?.secret?.trim()) {
    env.VT_CALIB_MEDIA_ASR_KEY = asr.secret.trim()
    const host = hostOfUrl(asr.baseUrl) || hostOfUrl(globalProposer?.baseUrl)
    if (host) env.VT_CALIB_MEDIA_ASR_KEY_HOST = host
  } else if (globalProposer?.apiKey && globalProposer.baseUrl) {
    const host = hostOfUrl(globalProposer.baseUrl)
    if (host) {
      env.VT_CALIB_MEDIA_ASR_KEY = globalProposer.apiKey
      env.VT_CALIB_MEDIA_ASR_KEY_HOST = host
    }
  }
  if (vision) {
    set('VT_CALIB_MEDIA_VISION_BASE_URL', vision.baseUrl)
    set('VT_CALIB_MEDIA_VISION_MODEL', vision.model)
    set('VT_CALIB_MEDIA_VISION_FALLBACK_MODEL', vision.fallbackModel)
    set('VT_CALIB_MEDIA_VISION_KEY', vision.secret)
  }
  return env
}

const MEDIA_TOOL_NAMES = ['extract_audio', 'extract_frames'] as const

/** 校验音画证据开关与源媒体：只有开关打开且文件真实存在时才暴露媒体工具，否则给出明确降级原因。 */
function resolveMediaState(params: CalibHostStartParams): MediaRuntimeInfo {
  if (params.mediaEnabled !== true) {
    return { enabled: false, resolved: false, tools: [], reason: 'disabled' }
  }
  const declared = String(params.mediaPath ?? '').trim()
  if (!declared) {
    return { enabled: true, resolved: false, tools: [], reason: '未找到同名字幕对应的音视频文件' }
  }
  const resolvedPath = path.resolve(declared)
  try {
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      return { enabled: true, resolved: false, tools: [], reason: `源媒体不存在：${resolvedPath}` }
    }
  } catch {
    return { enabled: true, resolved: false, tools: [], reason: `源媒体不可读：${resolvedPath}` }
  }
  return { enabled: true, resolved: true, path: resolvedPath, tools: [...MEDIA_TOOL_NAMES] }
}

/** 把独立证据网关用量并入报告 usage，并生成跨网关总账与按模型统计（对齐平台计费口径）。 */
function mergeAllGatewayUsage(
  base: unknown,
  evidenceUsage: Record<string, GatewayUsage>
): Record<string, unknown> {
  const baseRecord = base && typeof base === 'object' ? (base as Record<string, unknown>) : {}
  const llm: Record<string, Record<string, unknown>> = {
    ...((baseRecord.llm as Record<string, Record<string, unknown>> | undefined) ?? {})
  }
  for (const [role, usage] of Object.entries(evidenceUsage)) {
    if (!usage.requests && !usage.errors && !usage.promptTokens && !usage.completionTokens) continue
    llm[`evidence:${role}`] = { ...(usage as unknown as Record<string, unknown>) }
  }
  const totals = {
    requests: 0,
    completedRequests: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedPromptTokens: 0,
    errors: 0,
    retries: 0,
    timeouts: 0,
    unaccountedTimeouts: 0,
    cacheObservable: false
  }
  const servedModels: Record<string, number> = {}
  const byModel: Record<
    string,
    {
      requests: number
      completedRequests: number
      promptTokens: number
      completionTokens: number
      cachedPromptTokens: number
      timeouts: number
      unaccountedTimeouts: number
    }
  > = {}
  for (const item of Object.values(llm)) {
    const num = (key: string): number => (typeof item[key] === 'number' ? (item[key] as number) : 0)
    totals.requests += num('requests')
    totals.completedRequests += num('completedRequests')
    totals.promptTokens += num('promptTokens')
    totals.completionTokens += num('completionTokens')
    totals.cachedPromptTokens += num('cachedPromptTokens')
    totals.errors += num('errors')
    totals.retries += num('retries')
    totals.timeouts += num('timeouts')
    totals.unaccountedTimeouts += num('unaccountedTimeouts')
    if (item.cacheObservable === true) totals.cacheObservable = true
    for (const [model, count] of Object.entries((item.servedModels as Record<string, number> | undefined) ?? {})) {
      servedModels[model] = (servedModels[model] ?? 0) + count
    }
    for (const [model, stat] of Object.entries(
      (item.byModel as Record<string, typeof byModel[string]> | undefined) ?? {}
    )) {
      const target = (byModel[model] ??= {
        requests: 0,
        completedRequests: 0,
        promptTokens: 0,
        completionTokens: 0,
        cachedPromptTokens: 0,
        timeouts: 0,
        unaccountedTimeouts: 0
      })
      target.requests += stat.requests ?? 0
      target.completedRequests += stat.completedRequests ?? 0
      target.promptTokens += stat.promptTokens ?? 0
      target.completionTokens += stat.completionTokens ?? 0
      target.cachedPromptTokens += stat.cachedPromptTokens ?? 0
      target.timeouts += stat.timeouts ?? 0
      target.unaccountedTimeouts += stat.unaccountedTimeouts ?? 0
    }
  }
  const cacheHitRate =
    totals.cacheObservable && totals.promptTokens > 0 ? totals.cachedPromptTokens / totals.promptTokens : null
  return {
    ...baseRecord,
    llm,
    requests: totals.requests,
    completedRequests: totals.completedRequests,
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    cachedPromptTokens: totals.cachedPromptTokens,
    cacheObservable: totals.cacheObservable,
    cacheHitRate,
    errors: totals.errors,
    retries: totals.retries,
    timeouts: totals.timeouts,
    unaccountedTimeouts: totals.unaccountedTimeouts,
    servedModels,
    byModel
  }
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
    /** run 级全片专名证据表（PLAN 后调一次）；失败时抛错让 runner 记录事件，不再静默吞错。 */
    buildGlobalEvidence?: (
      cues: CalibCue[],
      ctx: { sessionId: string }
    ) => Promise<{
      text: string
      batches?: { total: number; ok: number; failed: number }
      errors?: string[]
      stats?: TermEvidenceStats
      diagnostics?: TermEvidenceDiagnostics
    }>
    /** 集群运行时成员绑定信息（写报告/事件，用于确认真正使用了不同成员）。 */
    cluster?: () => ClusterRuntimeInfo
    /** 音画证据解析结论（开关/路径/可用工具）。 */
    media?: () => MediaRuntimeInfo
    /** 独立全片证据网关的用量（单独计账，合并进报告总账）。 */
    globalEvidenceUsage?: () => Record<string, GatewayUsage>
    /** 作业收尾回收（Hermes 网关客户端与临时 profile 等）；可选。 */
    dispose?: () => Promise<void>
  } {
    const config = record.params.proposer
    if (!config || config.kind === 'noop') return { create: () => new NoopProposer() }
    if (config.kind === 'marker') return { create: () => new MarkerProposer(config.marker ?? '（校准）') }
    if (config.configError) throw new Error(config.configError)
    const mediaState = resolveMediaState(record.params)
    const mediaActive = mediaState.resolved && Boolean(mediaState.path)
    const roles = config.ai?.roles
    if (!roles || !Object.keys(roles).length) {
      throw new Error('agent proposer 需要 ai.roles 配置（Main 服务端注入）')
    }
    // 2026-12-31：Hermes 后端（常驻网关 + 预置包）。默认 agent，可用 backend / VT_CALIB_PROPOSER_BACKEND 切换。
    if (resolveProposerBackend(config) === 'hermes') {
      const modelRole = roles.proposer ?? roles[Object.keys(roles)[0]]
      if (!modelRole) throw new Error('hermes proposer 需要 proposer 模型配置（baseUrl / apiKey / model）')
      const allowTools = config.evidenceTools ?? [...preset.toolAllowlist]
      // 只暴露无会话状态、可独立运行的只读证据工具（srt_context / calib_check_candidate 依赖宿主 MCP 会话，跨进程不可用）。
      const exposeTools = ['kb_lookup', 'web_search', 'web_fetch'].filter((name) => allowTools.includes(name))
      const serverDir = path.dirname(record.params.python.serverPath)
      const repoRoot = path.basename(serverDir) === 'python' ? path.dirname(serverDir) : process.cwd()
      const presetDir =
        config.hermes?.presetDir?.trim() ||
        process.env.VT_CALIB_HERMES_PRESET?.trim() ||
        path.join(repoRoot, 'hermes-preset', 'vt-calib')
      const hermesExe =
        config.hermes?.hermesExe?.trim() ||
        process.env.VT_CALIB_HERMES_EXE?.trim() ||
        process.env.VT_HERMES_EXE?.trim() ||
        'hermes'
      const workDir = record.status.workDir ?? path.join(this.workRoot, record.status.jobId)
      const reasoningEffort =
        config.hermes?.reasoningEffort?.trim() ||
        config.customReasoningEffort?.trim() ||
        modelRole.reasoningEffort ||
        'medium'
      const turnTimeoutMs = config.hermes?.turnTimeoutMs
      const client = new HermesGatewayClient({
        hermesExe,
        presetDir,
        ...(config.hermes?.profileRoot ? { profileRoot: config.hermes.profileRoot } : {}),
        cwd: workDir,
        python: {
          exe: record.params.python.exe,
          ...(record.params.python.argsPrefix ? { argsPrefix: record.params.python.argsPrefix } : {}),
          serverPath: record.params.python.serverPath,
          ...(record.params.python.cwd ? { cwd: record.params.python.cwd } : {}),
          env: { ...(record.params.python.env ?? {}) }
        },
        model: {
          baseUrl: modelRole.baseUrl,
          model: modelRole.model,
          apiKey: modelRole.apiKey,
          reasoningEffort
        },
        exposeTools,
        ...(config.hermes?.port ? { port: config.hermes.port } : {}),
        ...(config.hermes?.startupTimeoutMs ? { startupTimeoutMs: config.hermes.startupTimeoutMs } : {}),
        ...(turnTimeoutMs ? { turnTimeoutMs } : {}),
        log: (line) => process.stderr.write(`[calib-host] ${line}\n`)
      })
      const proposers: HermesProposer[] = []
      const create = (): CalibProposer => {
        const proposer = new HermesProposer({
          client,
          style: preset.validationPolicy.style,
          ...(turnTimeoutMs ? { turnTimeoutMs } : {})
        })
        proposers.push(proposer)
        return proposer
      }
      return {
        create,
        dispose: async () => {
          await Promise.all(proposers.map((item) => item.close().catch(() => undefined)))
          await client.shutdown().catch(() => undefined)
        },
        media: () => mediaState
      }
    }
    const clusterConfig = record.params.cluster
    const rawClusterMembers = clusterConfig?.enabled ? (clusterConfig.members ?? []) : []
    const reviewMembers = rawClusterMembers.filter((m) => m.role === 'review').length
    const clusterMembers = rawClusterMembers.filter(
      (m) =>
        (!m.role || m.role === 'calibrate') &&
        Boolean(m.name?.trim() || m.baseUrl?.trim() || m.apiKey?.trim() || m.model?.trim())
    )
    const subModelSpec = parseCalibClusterModelSpec(clusterConfig?.subModel)
    const configuredMaxConcurrency = clampCalibClusterConcurrency(clusterConfig?.maxConcurrency)
    // 每个 worker 独立 gateway，保证 per-propose 计量不串账；集群模式下按成员轮转端点/Key/模型实现真正并发加速。
    const spill = new SpillStore(record.status.workDir ?? path.join(this.workRoot, record.status.jobId))
    const webCircuit = { misses: 0, disabled: false }
    let memberCursor = 0
    let workerSeq = 0
    const bindings: ClusterBindingInfo[] = []
    const workerGateways: Array<{ worker: number; gateway: LlmGateway }> = []
    const globalEvidenceUsage: Record<string, GatewayUsage> = {}
    const enrichBindings = (): ClusterBindingInfo[] =>
      bindings.map((binding) => {
        const entry = workerGateways.find((item) => item.worker === binding.worker)
        if (!entry) return { ...binding }
        const usages = Object.values(entry.gateway.usage())
        const servedModels: Record<string, number> = {}
        let requests = 0
        let completedRequests = 0
        let promptTokens = 0
        let completionTokens = 0
        let cachedPromptTokens = 0
        let timeouts = 0
        let unaccountedTimeouts = 0
        for (const usage of usages) {
          requests += usage.requests
          completedRequests += usage.completedRequests ?? 0
          promptTokens += usage.promptTokens
          completionTokens += usage.completionTokens
          cachedPromptTokens += usage.cachedPromptTokens
          timeouts += usage.timeouts ?? 0
          unaccountedTimeouts += usage.unaccountedTimeouts ?? 0
          for (const [model, count] of Object.entries(usage.servedModels ?? {})) {
            servedModels[model] = (servedModels[model] ?? 0) + count
          }
        }
        return {
          ...binding,
          servedModels,
          observedModels: Object.keys(servedModels),
          requests,
          completedRequests,
          promptTokens,
          completionTokens,
          cachedPromptTokens,
          timeouts,
          unaccountedTimeouts
        }
      })
    const clusterInfo = (): ClusterRuntimeInfo => ({
      enabled: Boolean(clusterConfig?.enabled),
      configuredMembers: rawClusterMembers.length,
      activeMembers: clusterMembers.length,
      reviewMembers,
      fallbackToGlobal:
        Boolean(clusterConfig?.enabled) && clusterMembers.length === 0 && !subModelSpec.model,
      subModel: subModelSpec.model,
      maxConcurrency: configuredMaxConcurrency,
      bindings: enrichBindings()
    })
    const create = () => {
      const workerRoles = { ...roles }
      const workerNumber = workerSeq + 1
      workerSeq += 1
      if (clusterConfig?.enabled && workerRoles.proposer) {
        let memberLabel = subModelSpec.model ? 'sub-model' : 'global'
        let memberRole = 'calibrate'
        let modelSource: ClusterBindingInfo['modelSource'] = 'global'
        let inherited: string[] = []
        const globalModel = String(workerRoles.proposer.model ?? '')
        const memberIndex = clusterMembers.length > 0 ? memberCursor % clusterMembers.length : -1
        const selectedMember = memberIndex >= 0 ? clusterMembers[memberIndex] : undefined
        if (selectedMember) memberCursor += 1
        const modelSpec = resolveCalibClusterModel(
          selectedMember?.model,
          clusterConfig?.subModel,
          globalModel
        )
        if (selectedMember) {
          memberLabel = selectedMember.name?.trim() || `member-${memberIndex + 1}`
          memberRole = selectedMember.role?.trim() || 'calibrate'
          // 空字段默认继承全局 proposer；只覆盖显式填写的字段，绝不把空串写进角色导致请求失效。
          if (!selectedMember.baseUrl?.trim()) inherited.push('baseUrl')
          if (!selectedMember.apiKey?.trim()) inherited.push('apiKey')
          workerRoles.proposer = {
            ...workerRoles.proposer,
            ...(selectedMember.baseUrl?.trim() ? { baseUrl: selectedMember.baseUrl.trim() } : {}),
            ...(selectedMember.apiKey?.trim() ? { apiKey: selectedMember.apiKey.trim() } : {})
          }
          if (modelSpec.source === 'global') inherited.push('model')
        } else if (modelSpec.source === 'subModel') {
          // 只配了子模型、没有成员行：仍按子模型运行，端点与密钥继承全局。
          inherited = ['baseUrl', 'apiKey']
        } else {
          inherited = ['baseUrl', 'apiKey', 'model']
        }
        if (modelSpec.source !== 'global') {
          // 集群成员换成别的模型后，按该模型与成员端点的官方文档重新映射思考档位；
          // 成员显式 `$档位` 优先；未写时若设置页填了自定义思考强度值则原样下发，否则继承全局设置值再映射。
          const customEffort = String(config.customReasoningEffort ?? '').trim()
          const requestedEffort = modelSpec.reasoningEffort ?? workerRoles.proposer.reasoningEffort
          const mappedEffort = modelSpec.reasoningEffort
            ? normalizeModelEffortValue(
                resolveEffortForModel(
                  modelSpec.model,
                  modelSpec.reasoningEffort,
                  workerRoles.proposer.baseUrl
                )
              )
            : customEffort ||
              normalizeModelEffortValue(
                resolveEffortForModel(
                  modelSpec.model,
                  requestedEffort,
                  workerRoles.proposer.baseUrl
                )
              )
          workerRoles.proposer = {
            ...workerRoles.proposer,
            model: modelSpec.model,
            reasoningEffort: mappedEffort
          }
        }
        modelSource = modelSpec.source
        bindings.push({
          worker: workerNumber,
          role: memberRole,
          member: memberLabel,
          model: String(workerRoles.proposer.model ?? ''),
          modelSource,
          inherited
        })
      }
      const baseEvidenceTools = config.evidenceTools ?? [...preset.toolAllowlist]
      const evidenceTools = mediaActive
        ? [...new Set([...baseEvidenceTools, ...MEDIA_TOOL_NAMES])]
        : baseEvidenceTools
      const workerGateway = new LlmGateway({ roles: workerRoles })
      if (clusterConfig?.enabled) workerGateways.push({ worker: workerNumber, gateway: workerGateway })
      return new AgentProposer({
        gateway: workerGateway,
        port,
        style: preset.validationPolicy.style,
        evidenceTools,
        evidencePreflight: true,
        ...(mediaActive && mediaState.path ? { mediaPath: mediaState.path } : {}),
        onMediaCall: (chunkId, call) => {
          this.emit(record, {
            type: 'media.tool.called',
            at: new Date().toISOString(),
            chunkId,
            data: call as unknown as Record<string, unknown>
          })
        },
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
        // 单发输出上限：尊重角色 maxTokens（模型能力上限），再按块规模自适应（80 cue≈32k，160+ cue≈64k）。
        ...(Number.isFinite(Number(workerRoles.proposer?.maxTokens)) && Number(workerRoles.proposer?.maxTokens) > 0
          ? { singleShotMaxTokens: Math.min(65536, Math.max(16000, Math.floor(Number(workerRoles.proposer?.maxTokens)))) }
          : {}),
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
    const buildGlobalEvidence = async (
      cues: CalibCue[],
      ctx: { sessionId: string }
    ): Promise<{
      text: string
      batches?: { total: number; ok: number; failed: number }
      errors?: string[]
      stats?: TermEvidenceStats
      diagnostics?: TermEvidenceDiagnostics
    }> => {
      const gateway = new LlmGateway({ roles: { ...roles } })
      let report: Awaited<ReturnType<typeof collectGlobalTermEvidence>>
      try {
        report = await collectGlobalTermEvidence({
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
      } finally {
        // 独立网关用量与 worker 网关分开记账；即使失败也保留已发生的调用。
        for (const [role, usage] of Object.entries(gateway.usage())) {
          globalEvidenceUsage[role] = usage
        }
      }
      const text = renderTermEvidence(report)
      const batches = report.batches
      const errors = report.errors ?? []
      // 全批失败/无候选且有错误：向上抛错，让 runner 写 evidence.global failed 与报告，禁止静默空转。
      if (!text.trim() && errors.length) {
        const failed = batches ? `${batches.failed}/${batches.total} 批失败` : '抽取失败'
        throw new Error(`全片证据构建失败（${failed}）：${errors.join('；')}`)
      }
      return {
        text,
        ...(batches ? { batches } : {}),
        ...(errors.length ? { errors } : {}),
        stats: report.stats,
        ...(report.diagnostics ? { diagnostics: report.diagnostics } : {})
      }
    }
    return {
      create,
      buildGlobalEvidence,
      ...(clusterConfig?.enabled ? { cluster: clusterInfo } : {}),
      media: () => mediaState,
      globalEvidenceUsage: () => ({ ...globalEvidenceUsage })
    }
  }

  private async execute(record: HostJobRecord): Promise<void> {
    record.status.state = 'running'
    record.status.updatedAt = now()
    const params = record.params
    const mediaRuntime = resolveMediaState(params)
    this.emit(record, {
      type: 'media.status',
      at: new Date().toISOString(),
      data: { ...mediaRuntime }
    })
    const preset = presetFor(params.roundNo === 2 ? 'R2' : params.roundNo === 3 ? 'SUMMARY' : 'R1')
    const globalProposer =
      params.proposer?.kind === 'agent' ? params.proposer.ai?.roles?.proposer : undefined
    const mediaEnv = buildMediaEnv(mediaRuntime, params, globalProposer)
    const enginePort = new StdioCalibToolPort({
      command: params.python.exe,
      args: [...(params.python.argsPrefix ?? []), params.python.serverPath],
      cwd: params.python.cwd ?? process.cwd(),
      env: {
        ...process.env,
        ...(params.python.env ?? {}),
        ...(mediaRuntime.resolved && mediaRuntime.path ? { VT_CALIB_MEDIA_PATH: mediaRuntime.path } : {}),
        ...mediaEnv
      },
      timeoutMs: 60000
    })
    record.port = enginePort
    // 原生 TS wiki 能力优先；异常/0 命中回落 Python 引擎（VT_WIKI_NATIVE=0 可整体关闭）。
    const port = new WikiToolPort(enginePort, { timeoutMs: 15000 })
    const proposerRuntime = this.buildProposerRuntime(record, port, preset)
    const clusterCfg = params.cluster
    const clusterCalCount = clusterCfg?.enabled
      ? (clusterCfg.members ?? []).filter(
          (m) =>
            (!m.role || m.role === 'calibrate') &&
            Boolean(m.name?.trim() || m.baseUrl?.trim() || m.apiKey?.trim() || m.model?.trim())
        ).length
      : 0
    // 2026-12-22：默认并发 3→4（上限 6→8）；4 块短片一次全并发，配合前缀预热探针全部块首调即命中缓存。
    const defaultConcurrency = clusterCfg?.enabled ? Math.min(8, Math.max(4, clusterCalCount * 2)) : 4
    const explicitClusterConcurrency = clusterCfg?.enabled
      ? clampCalibClusterConcurrency(clusterCfg.maxConcurrency)
      : 0
    const envConcurrency = Number(process.env.VT_CALIB_CHUNK_CONCURRENCY ?? NaN)
    // 设置页手动并发上限 > 调用参数 > 环境变量 > 自动默认（成员数×2，至少4，最多8）。
    const requestedConcurrency =
      (explicitClusterConcurrency > 0 ? explicitClusterConcurrency : undefined) ??
      params.chunkConcurrency ??
      (Number.isFinite(envConcurrency) ? envConcurrency : defaultConcurrency)
    const chunkConcurrency = Number.isFinite(requestedConcurrency)
      ? Math.max(1, Math.min(8, Math.floor(requestedConcurrency)))
      : defaultConcurrency
    const envWindow = Number(process.env.VT_CALIB_PREFETCH_WINDOW ?? NaN)
    const prefetchWindow =
      params.prefetchWindow ?? (Number.isFinite(envWindow) && envWindow > 0 ? Math.floor(envWindow) : undefined)
    try {
      // P0-1：前缀缓存预算按模型上下文窗口推导（env VT_CALIB_PREFIX_BUDGET_TOKENS 覆盖仍优先，见 runner）：
      //   512K → min(360,000, blockBudget 307,200 − max(8,192, 24,576)) = 282,624
      //   128K → min(70,000,  blockBudget 76,800  − max(8,192, 6,144))  = 68,608
      const contextWindowTokens = params.proposer?.contextTokens ?? 128_000
      const blockTokens = blockBudget({ windowTokens: contextWindowTokens })
      const fullContextBudget = resolveFullContextBudget(contextWindowTokens)
      const prefixDynamicReserve = Math.max(8192, Math.round(blockTokens * 0.08))
      const prefixBudgetTokens = Math.max(0, Math.min(fullContextBudget.prefixCap, blockTokens - prefixDynamicReserve))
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
        prefixBudgetTokens,
        ...(proposerRuntime.buildGlobalEvidence ? { buildGlobalEvidence: proposerRuntime.buildGlobalEvidence } : {}),
        chunkConcurrency,
        ...(prefetchWindow ? { prefetchWindow } : {}),
        createPort: () => port,
        sediment: params.roundNo !== 3,
        signal: record.controller.signal,
        onEvent: (event) => this.onWorkflowEvent(record, event)
      })
      const report = await workflow.run()
      const clusterRuntime = proposerRuntime.cluster?.()
      const mediaUsage = report.usage?.media
      const mediaReport: MediaRuntimeInfo = {
        ...(proposerRuntime.media?.() ?? mediaRuntime),
        toolCalls: mediaUsage
          ? {
              calls: mediaUsage.calls,
              available: mediaUsage.available,
              unavailable: mediaUsage.unavailable,
              byTool: mediaUsage.byTool,
              ...(mediaUsage.lastError ? { lastError: mediaUsage.lastError } : {})
            }
          : { calls: 0, available: 0, unavailable: 0, byTool: {} }
      }
      const baseUsage = (report as { usage?: unknown }).usage
      const evidenceGatewayUsage = proposerRuntime.globalEvidenceUsage?.() ?? {}
      const mergedUsage = mergeAllGatewayUsage(baseUsage, evidenceGatewayUsage)
      const reportExtras: Record<string, unknown> = {
        media: mediaReport,
        ...(baseUsage || Object.keys(evidenceGatewayUsage).length ? { usage: mergedUsage } : {}),
        ...(clusterRuntime ? { cluster: clusterRuntime } : {})
      }
      const reportOut = { ...report, ...reportExtras }
      try {
        const reportPath = path.join(record.status.workDir, 'workflow-report.json')
        if (fs.existsSync(reportPath)) {
          const current = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as Record<string, unknown>
          fs.writeFileSync(reportPath, JSON.stringify({ ...current, ...reportExtras }, null, 2), 'utf8')
        }
      } catch {
        /* 报告补充集群/媒体运行信息失败不影响作业结果（事件里仍带） */
      }
      record.status.state = 'done'
      record.status.report = reportOut
      record.status.outputPath = report.outputPath
      record.status.commits = report.committedChunks
      record.status.chunks = report.chunkCount
      record.status.updatedAt = now()
      this.emit(record, { type: 'job.done', at: new Date().toISOString(), data: { report: reportOut } })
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
      await proposerRuntime.dispose?.().catch(() => undefined)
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