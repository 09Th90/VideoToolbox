/**
 * 主进程统一 JobManager（下载 / 切片首批接入，后续转录 / 翻译 / 合并复用）。
 *
 * 设计要点：
 * - 一个 job 由可序列化 `JobSnapshot` + 仅主进程持有的执行上下文组成；
 *   `AbortController`、runner 闭包与子进程信号不越过 IPC 边界；
 * - 按 pool 分池调度（下载默认 2、1–6；切片默认 1），排队 FIFO；暂停释放槽位，
 *   恢复先重新拿槽再调用 runner.resume()；
 * - 取消优先：canceling 覆盖并发的 pause/resume；终态吸收迟到进度；
 * - 每次新 attempt 递增 generation，旧回调/旧 runner 的结果一律丢弃；
 * - 进度事件按 job 节流（默认 250ms，状态变化立即发），终态/暂停/恢复即时发。
 *
 * 本文件不 import Electron：可被纯 Node 单测直接加载。IPC 独立平面在
 * `main/ipc/job-plane.ts` 中挂载，本文件只暴露纯 `handleJobCommand`。
 */
import { randomUUID } from 'node:crypto'
import {
  isTerminalJobStatus,
  parseJobCommand,
  type JobCapabilities,
  type JobCommand,
  type JobCommandResult,
  type JobError,
  type JobEvent,
  type JobKind,
  type JobSnapshot,
  type JobStatus
} from '../../../shared/job-contract'

export interface JobProgressPatch {
  stage?: string
  progress?: number | null
  speed?: number | null
  eta?: number | null
  message?: string
}

export interface JobContext {
  readonly signal: AbortSignal
  readonly attempt: number
  report(patch: JobProgressPatch): void
}

export type JobOutcomeStatus = 'succeeded' | 'failed' | 'canceled' | 'timeout'

export interface JobOutcomeInfo {
  status: JobOutcomeStatus
  error?: JobError | null
  summary?: string
  /** false 关闭后续重试（例如切片已有产物时避免重复分段）；缺省沿用基础能力。 */
  retry?: boolean
}

export interface JobRunner<TResult = unknown> {
  start(ctx: JobContext): Promise<TResult>
  pause?(): Promise<void>
  resume?(): Promise<void>
  /** 用于 start 不直接消费 AbortSignal 的适配器（例如跨进程 download-cancel）。 */
  cancel?(): Promise<void>
  outcome(result: TResult, ctx: JobContext): JobOutcomeInfo
  errorOutcome?(error: unknown, ctx: JobContext): JobOutcomeInfo
}

export interface JobSubmitSpec<TResult = unknown> {
  /** 调用方指定的关联 id；缺省 randomUUID。重复 id（未清理出历史）拒绝提交。 */
  id?: string
  kind: JobKind
  title: string
  pool: string
  maxAttempts?: number
  capabilities?: Partial<JobCapabilities>
  createRunner(): JobRunner<TResult>
}

export interface JobCompletion<TResult = unknown> {
  jobId: string
  status: JobStatus
  result?: TResult
  error: JobError | null
}

export interface JobSubmitHandle<TResult = unknown> {
  jobId: string
  completion: Promise<JobCompletion<TResult>>
}

export interface JobManagerOptions {
  pools?: Record<string, number>
  emit?: (event: JobEvent) => void
  now?: () => number
  progressThrottleMs?: number
  /** 最多保留的终态记录数（运行中 / 暂停任务不裁）。 */
  maxHistory?: number
  onError?: (message: string, error: unknown) => void
}

export class JobManagerError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly detail: string | null

  constructor(code: string, message: string, detail: string | null = null, retryable = false) {
    super(message)
    this.name = 'JobManagerError'
    this.code = code
    this.retryable = retryable
    this.detail = detail
  }

  toJobError(): JobError {
    return {
      code: this.code,
      message: this.message,
      detail: this.detail,
      retryable: this.retryable
    }
  }
}

export function jobErrorFromUnknown(
  error: unknown,
  fallbackCode = 'internal',
  fallbackMessage = '任务执行失败'
): JobError {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    const code = typeof record.code === 'string' && record.code ? record.code : fallbackCode
    const message =
      typeof record.message === 'string' && record.message
        ? record.message
        : fallbackMessage
    const detail = typeof record.detail === 'string' ? record.detail : null
    const retryable = record.retryable === true
    return { code, message, detail, retryable }
  }
  if (typeof error === 'string' && error) {
    return { code: fallbackCode, message: error, detail: null, retryable: false }
  }
  return { code: fallbackCode, message: fallbackMessage, detail: null, retryable: false }
}

type PendingMode = 'start' | 'resume'

interface InternalJob {
  id: string
  snapshot: JobSnapshot
  pool: string
  abortController: AbortController
  createRunner: () => JobRunner
  runner: JobRunner | null
  ctx: JobContext | null
  pendingMode: PendingMode
  pausedBeforeStart: boolean
  generation: number
  baseCapabilities: JobCapabilities
  retryAllowed: boolean
  completionSettled: boolean
  resolveCompletion: (completion: JobCompletion) => void
  completionPromise: Promise<JobCompletion>
  waiters: Array<() => void>
  lastProgressEmitAt: number
  pendingProgressEmit: boolean
  progressTimer: ReturnType<typeof setTimeout> | null
}

interface PoolState {
  limit: number
  active: Set<string>
  queue: string[]
}

const DEFAULT_PROGRESS_THROTTLE_MS = 250
const DEFAULT_MAX_HISTORY = 200
const DEFAULT_WAIT_MS = 5000
const QUEUED_CANCEL_MESSAGE = '任务在排队阶段已取消。'

function clampLimit(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback
  return Math.max(1, Math.min(32, n))
}

function cloneError(error: JobError | null): JobError | null {
  return error ? { ...error } : null
}

function cloneSnapshot(snapshot: JobSnapshot): JobSnapshot {
  const cloned: JobSnapshot = {
    id: snapshot.id,
    kind: snapshot.kind,
    title: snapshot.title,
    status: snapshot.status,
    stage: snapshot.stage,
    progress: snapshot.progress,
    speed: snapshot.speed,
    eta: snapshot.eta,
    attempt: snapshot.attempt,
    maxAttempts: snapshot.maxAttempts,
    capabilities: { ...snapshot.capabilities },
    createdAt: snapshot.createdAt,
    startedAt: snapshot.startedAt,
    finishedAt: snapshot.finishedAt,
    error: cloneError(snapshot.error)
  }
  if (snapshot.resultSummary) cloned.resultSummary = snapshot.resultSummary
  if (snapshot.message) cloned.message = snapshot.message
  return cloned
}

export class JobManager {
  private readonly jobs = new Map<string, InternalJob>()
  private readonly pools = new Map<string, PoolState>()
  private readonly now: () => number
  private readonly progressThrottleMs: number
  private readonly maxHistory: number
  private readonly onError: (message: string, error: unknown) => void
  private emit: (event: JobEvent) => void
  private disposed = false

  constructor(options: JobManagerOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.progressThrottleMs = Math.max(0, options.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS)
    this.maxHistory = Math.max(1, Math.floor(options.maxHistory ?? DEFAULT_MAX_HISTORY))
    this.emit = options.emit ?? (() => {})
    this.onError =
      options.onError ??
      ((message, error) => {
        console.warn('[jobs]', message, error instanceof Error ? error.message : error)
      })
    for (const [pool, limit] of Object.entries(options.pools ?? {})) {
      this.pools.set(pool, {
        limit: clampLimit(limit, 1),
        active: new Set(),
        queue: []
      })
    }
  }

  setEmitter(emit: (event: JobEvent) => void): void {
    this.emit = emit
  }

  /** 更新或注册池上限；调高后立即补位，调低不打断运行中任务（同旧下载队列语义）。 */
  setPoolLimit(pool: string, limit: number): void {
    const next = clampLimit(limit, 1)
    const existing = this.pools.get(pool)
    if (existing) {
      existing.limit = next
    } else {
      this.pools.set(pool, { limit: next, active: new Set(), queue: [] })
    }
    this.drainPool(pool)
  }

  getPoolLimit(pool: string): number {
    return this.pools.get(pool)?.limit ?? 1
  }

  hasJob(jobId: string): boolean {
    return this.jobs.has(jobId)
  }

  getSnapshot(jobId: string): JobSnapshot | null {
    const job = this.jobs.get(jobId)
    return job ? cloneSnapshot(job.snapshot) : null
  }

  listSnapshots(): JobSnapshot[] {
    return [...this.jobs.values()]
      .map((job) => cloneSnapshot(job.snapshot))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  submit<TResult = unknown>(spec: JobSubmitSpec<TResult>): JobSubmitHandle<TResult> {
    if (this.disposed) {
      throw new JobManagerError('disposed', '任务管理器已关闭，无法提交新任务。')
    }
    const id = (spec.id ?? '').trim() || randomUUID()
    if (this.jobs.has(id)) {
      throw new JobManagerError('duplicate-job', `任务 ${id} 已存在，不能重复提交。`)
    }
    const pool = (spec.pool ?? '').trim()
    if (!pool) {
      throw new JobManagerError('invalid-request', '任务缺少 pool。')
    }
    if (!this.pools.has(pool)) {
      this.pools.set(pool, { limit: 1, active: new Set(), queue: [] })
    }
    const maxAttempts = Math.max(1, Math.min(10, Math.floor(spec.maxAttempts ?? 1)))
    const baseCapabilities: JobCapabilities = {
      cancel: spec.capabilities?.cancel ?? true,
      pause: spec.capabilities?.pause ?? false,
      resume: spec.capabilities?.resume ?? spec.capabilities?.pause ?? false,
      retry: spec.capabilities?.retry ?? false
    }
    let resolveCompletion!: (completion: JobCompletion) => void
    const completionPromise = new Promise<JobCompletion>((resolve) => {
      resolveCompletion = resolve
    })
    const createdAt = this.now()
    const snapshot: JobSnapshot = {
      id,
      kind: spec.kind,
      title: spec.title,
      status: 'queued',
      stage: '',
      progress: null,
      speed: null,
      eta: null,
      attempt: 1,
      maxAttempts,
      capabilities: { ...baseCapabilities, retry: baseCapabilities.retry && true },
      createdAt,
      startedAt: null,
      finishedAt: null,
      error: null
    }
    const job: InternalJob = {
      id,
      snapshot,
      pool,
      abortController: new AbortController(),
      createRunner: () => spec.createRunner() as JobRunner,
      runner: null,
      ctx: null,
      pendingMode: 'start',
      pausedBeforeStart: false,
      generation: 1,
      baseCapabilities,
      retryAllowed: true,
      completionSettled: false,
      resolveCompletion: (completion) => resolveCompletion(completion),
      completionPromise,
      waiters: [],
      lastProgressEmitAt: 0,
      pendingProgressEmit: false,
      progressTimer: null
    }
    this.jobs.set(id, job)
    this.emitImmediate(job)
    this.enqueue(job.id, 'start', false)
    return { jobId: id, completion: completionPromise as Promise<JobCompletion<TResult>> }
  }

  async command(input: JobCommand): Promise<JobCommandResult> {
    try {
      switch (input.action) {
        case 'list':
          return { ok: true, status: 'ok', jobs: this.listSnapshots(), error: null }
        case 'get':
          return { ok: true, status: 'ok', job: this.requireSnapshot(input.jobId), error: null }
        case 'cancel':
          return { ok: true, status: 'ok', job: await this.cancel(input.jobId), error: null }
        case 'pause':
          return { ok: true, status: 'ok', job: await this.pause(input.jobId), error: null }
        case 'resume':
          return { ok: true, status: 'ok', job: await this.resume(input.jobId), error: null }
        case 'retry':
          return { ok: true, status: 'ok', job: this.retry(input.jobId), error: null }
      }
    } catch (error) {
      const jobError =
        error instanceof JobManagerError
          ? error.toJobError()
          : jobErrorFromUnknown(error, 'internal', '任务命令执行失败')
      return { ok: false, status: 'failed', error: jobError }
    }
  }

  async cancel(jobId: string, reason = '用户已取消任务'): Promise<JobSnapshot> {
    const job = this.requireJob(jobId)
    if (isTerminalJobStatus(job.snapshot.status)) return cloneSnapshot(job.snapshot)
    if (job.snapshot.status === 'canceling') return cloneSnapshot(job.snapshot)

    // 尚未真正启动（排队中，或排队阶段被暂停）：直接终态，不占槽、不调用 runner。
    if (!job.runner) {
      this.removeFromQueues(job.id)
      this.finalize(job, job.generation, 'canceled', {
        code: 'canceled',
        message: reason,
        detail: QUEUED_CANCEL_MESSAGE,
        retryable: job.baseCapabilities.retry
      })
      return cloneSnapshot(job.snapshot)
    }

    job.snapshot.status = 'canceling'
    job.snapshot.message = '正在取消…'
    job.snapshot.error = null
    this.emitImmediate(job)
    job.abortController.abort()
    if (job.runner.cancel) {
      void Promise.resolve()
        .then(() => job.runner?.cancel?.())
        .catch((error) => {
          this.onError(`job ${job.id} cancel() 失败`, error)
        })
    }
    return cloneSnapshot(job.snapshot)
  }

  async pause(jobId: string): Promise<JobSnapshot> {
    const job = this.requireJob(jobId)
    if (!job.baseCapabilities.pause) {
      throw new JobManagerError('unsupported', '该任务不支持暂停。')
    }
    const status = job.snapshot.status
    if (status === 'paused' || status === 'pausing') return cloneSnapshot(job.snapshot)
    if (isTerminalJobStatus(status) || status === 'canceling') {
      throw new JobManagerError('invalid-state', '当前任务状态不能暂停。')
    }
    if (!job.runner) {
      // 仍在排队：直接进入暂停态，不占并发槽；恢复时重新排队。
      this.removeFromQueues(job.id)
      job.pausedBeforeStart = true
      job.snapshot.status = 'paused'
      job.snapshot.stage = job.snapshot.stage || '已暂停'
      job.snapshot.speed = 0
      job.snapshot.eta = null
      job.snapshot.message = undefined
      job.snapshot.error = null
      this.emitImmediate(job)
      return cloneSnapshot(job.snapshot)
    }
    if (status !== 'running') {
      throw new JobManagerError('invalid-state', '当前任务状态不能暂停。')
    }
    if (!job.runner.pause) {
      throw new JobManagerError('unsupported', '该任务没有提供暂停实现。')
    }
    const token = job.generation
    job.snapshot.status = 'pausing'
    job.snapshot.message = '正在暂停…'
    job.snapshot.error = null
    this.emitImmediate(job)
    try {
      await job.runner.pause()
    } catch (error) {
      if (job.generation !== token || job.snapshot.status !== 'pausing') {
        return cloneSnapshot(job.snapshot)
      }
      job.snapshot.status = 'running'
      job.snapshot.message = undefined
      job.snapshot.error = jobErrorFromUnknown(error, 'pause-failed', '暂停失败')
      this.emitImmediate(job)
      return cloneSnapshot(job.snapshot)
    }
    if (job.generation !== token || job.snapshot.status !== 'pausing') {
      return cloneSnapshot(job.snapshot)
    }
    this.releaseSlot(job, false)
    job.snapshot.status = 'paused'
    job.snapshot.stage = job.snapshot.stage || '已暂停'
    job.snapshot.speed = 0
    job.snapshot.eta = null
    job.snapshot.message = undefined
    job.snapshot.error = null
    this.emitImmediate(job)
    this.drainPool(job.pool)
    return cloneSnapshot(job.snapshot)
  }

  async resume(jobId: string): Promise<JobSnapshot> {
    const job = this.requireJob(jobId)
    if (!job.baseCapabilities.resume) {
      throw new JobManagerError('unsupported', '该任务不支持恢复。')
    }
    const status = job.snapshot.status
    if (status === 'running' || status === 'queued' || status === 'resuming') {
      return cloneSnapshot(job.snapshot)
    }
    if (status !== 'paused') {
      throw new JobManagerError('invalid-state', '只有已暂停的任务可以恢复。')
    }
    job.snapshot.error = null
    job.snapshot.message = undefined
    if (job.pausedBeforeStart || !job.runner) {
      job.pausedBeforeStart = false
      job.snapshot.status = 'queued'
      job.snapshot.speed = null
      job.snapshot.eta = null
      this.emitImmediate(job)
      this.enqueue(job.id, 'start', false)
      return cloneSnapshot(job.snapshot)
    }
    if (!job.runner.resume) {
      throw new JobManagerError('unsupported', '该任务没有提供恢复实现。')
    }
    job.snapshot.status = 'resuming'
    job.snapshot.message = '等待恢复…'
    this.emitImmediate(job)
    this.enqueue(job.id, 'resume', true)
    return cloneSnapshot(job.snapshot)
  }

  retry(jobId: string): JobSnapshot {
    const job = this.requireJob(jobId)
    const snapshot = job.snapshot
    if (!job.baseCapabilities.retry || !job.retryAllowed) {
      throw new JobManagerError('unsupported', '该任务当前不支持重试。')
    }
    if (snapshot.status !== 'failed' && snapshot.status !== 'canceled') {
      throw new JobManagerError('invalid-state', '只有失败或已取消的任务可以重试。')
    }
    if (snapshot.attempt >= snapshot.maxAttempts) {
      throw new JobManagerError('retry-limit', `已达到最大尝试次数（${snapshot.maxAttempts}）。`)
    }
    this.discardProgressTimer(job)
    this.removeFromQueues(job.id)
    this.pools.get(job.pool)?.active.delete(job.id)
    job.generation += 1
    job.abortController = new AbortController()
    job.runner = null
    job.ctx = null
    job.pendingMode = 'start'
    job.pausedBeforeStart = false
    job.retryAllowed = true
    job.completionSettled = true // 原 completion 已 resolve；重试进度通过 job:event 观察
    job.waiters = []
    snapshot.status = 'queued'
    snapshot.stage = ''
    snapshot.progress = null
    snapshot.speed = null
    snapshot.eta = null
    snapshot.attempt += 1
    snapshot.startedAt = null
    snapshot.finishedAt = null
    snapshot.error = null
    snapshot.resultSummary = undefined
    snapshot.message = undefined
    snapshot.capabilities = {
      cancel: job.baseCapabilities.cancel,
      pause: job.baseCapabilities.pause,
      resume: job.baseCapabilities.resume,
      retry: job.baseCapabilities.retry && true
    }
    this.emitImmediate(job)
    this.enqueue(job.id, 'start', false)
    return cloneSnapshot(snapshot)
  }

  /** 取消全部非终态任务并等待其落终态（应用退出钩子用；幂等）。 */
  async cancelAll(
    reason = '应用退出',
    waitMs = DEFAULT_WAIT_MS,
    filter?: (snapshot: JobSnapshot) => boolean
  ): Promise<void> {
    const targets = [...this.jobs.values()].filter(
      (job) => !isTerminalJobStatus(job.snapshot.status) && (!filter || filter(job.snapshot))
    )
    if (targets.length === 0) return
    const waits = targets.map(
      (job) =>
        new Promise<void>((resolve) => {
          if (isTerminalJobStatus(job.snapshot.status)) {
            resolve()
            return
          }
          job.waiters.push(resolve)
        })
    )
    for (const job of targets) {
      try {
        await this.cancel(job.id, reason)
      } catch (error) {
        this.onError(`job ${job.id} 取消失败`, error)
      }
    }
    if (waitMs <= 0) return
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        Promise.all(waits).then(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, waitMs)
          timer.unref?.()
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** 清空定时器与引用（测试 / 热重载收尾）。 */
  dispose(): void {
    this.disposed = true
    for (const job of this.jobs.values()) {
      this.discardProgressTimer(job)
      job.waiters.splice(0).forEach((resolve) => resolve())
    }
    this.jobs.clear()
    this.pools.clear()
  }

  /* ------------------------------ 调度 ------------------------------ */

  private enqueue(jobId: string, mode: PendingMode, front: boolean): void {
    const job = this.jobs.get(jobId)
    if (!job) return
    const pool = this.pools.get(job.pool)
    if (!pool) return
    job.pendingMode = mode
    if (pool.queue.includes(jobId)) return
    if (front) pool.queue.unshift(jobId)
    else pool.queue.push(jobId)
    this.drainPool(job.pool)
  }

  private drainPool(poolName: string): void {
    if (this.disposed) return
    const pool = this.pools.get(poolName)
    if (!pool) return
    while (pool.active.size < pool.limit && pool.queue.length > 0) {
      const jobId = pool.queue.shift()!
      const job = this.jobs.get(jobId)
      if (!job) continue
      const status = job.snapshot.status
      const eligible =
        (job.pendingMode === 'start' && status === 'queued') ||
        (job.pendingMode === 'resume' && status === 'resuming')
      if (!eligible) continue
      pool.active.add(jobId)
      if (job.pendingMode === 'resume') {
        void this.dispatchResume(job)
      } else {
        this.dispatchStart(job)
      }
    }
  }

  private dispatchStart(job: InternalJob): void {
    let runner: JobRunner
    try {
      runner = job.createRunner()
    } catch (error) {
      this.releaseSlot(job, false)
      this.finalize(
        job,
        job.generation,
        'failed',
        jobErrorFromUnknown(error, 'spawn-failed', '任务启动失败')
      )
      return
    }
    job.runner = runner
    job.pendingMode = 'start'
    job.pausedBeforeStart = false
    job.retryAllowed = true
    job.abortController = new AbortController()
    const token = job.generation
    job.snapshot.status = 'running'
    job.snapshot.startedAt = this.now()
    job.snapshot.finishedAt = null
    job.snapshot.speed = null
    job.snapshot.eta = null
    job.snapshot.message = undefined
    job.snapshot.error = null
    job.snapshot.capabilities = {
      cancel: job.baseCapabilities.cancel,
      pause: job.baseCapabilities.pause,
      resume: job.baseCapabilities.resume,
      retry: job.baseCapabilities.retry && job.retryAllowed
    }
    const ctx: JobContext = {
      signal: job.abortController.signal,
      attempt: job.snapshot.attempt,
      report: (patch) => this.applyProgress(job, token, patch)
    }
    job.ctx = ctx
    this.emitImmediate(job)
    void this.runAttempt(job, runner, ctx, token)
  }

  private async dispatchResume(job: InternalJob): Promise<void> {
    const runner = job.runner
    if (!runner || !runner.resume) {
      this.releaseSlot(job, false)
      if (job.snapshot.status === 'resuming') {
        job.snapshot.status = 'paused'
        job.snapshot.error = {
          code: 'unsupported',
          message: '该任务没有提供恢复实现。',
          detail: null,
          retryable: false
        }
        this.emitImmediate(job)
      }
      this.drainPool(job.pool)
      return
    }
    const token = job.generation
    try {
      await runner.resume()
    } catch (error) {
      if (job.generation !== token || job.snapshot.status !== 'resuming') return
      this.releaseSlot(job, false)
      job.snapshot.status = 'paused'
      job.snapshot.speed = 0
      job.snapshot.eta = null
      job.snapshot.message = undefined
      job.snapshot.error = jobErrorFromUnknown(error, 'resume-failed', '恢复任务失败')
      this.emitImmediate(job)
      this.drainPool(job.pool)
      return
    }
    if (job.generation !== token || job.snapshot.status !== 'resuming') return
    job.pendingMode = 'start'
    job.snapshot.status = 'running'
    job.snapshot.message = undefined
    job.snapshot.error = null
    this.emitImmediate(job)
  }

  private async runAttempt(
    job: InternalJob,
    runner: JobRunner,
    ctx: JobContext,
    token: number
  ): Promise<void> {
    try {
      const result = await runner.start(ctx)
      if (job.generation !== token || isTerminalJobStatus(job.snapshot.status)) return
      let outcome: JobOutcomeInfo
      try {
        outcome = runner.outcome(result, ctx)
      } catch (error) {
        this.onError(`job ${job.id} outcome() 失败`, error)
        outcome = { status: 'failed', error: jobErrorFromUnknown(error, 'internal', '任务结果解析失败') }
      }
      let mapped = this.mapOutcomeStatus(outcome.status)
      let error = outcome.error ?? null
      // 取消优先：已经进入 canceling 的任务，即使底层 runner 在迟到时刻返回成功/失败，
      // 终态也必须是 canceled（结果对象仍保留给适配器读取 partialOutput 等细节）。
      if (job.snapshot.status === 'canceling' && mapped !== 'canceled') {
        mapped = 'canceled'
        error = {
          code: 'canceled',
          message: '任务已取消。',
          detail: null,
          retryable: job.baseCapabilities.retry
        }
      }
      if (outcome.retry !== undefined) {
        job.retryAllowed = job.baseCapabilities.retry && outcome.retry
      }
      this.finalize(job, token, mapped, error, outcome.summary, result)
    } catch (error) {
      if (job.generation !== token || isTerminalJobStatus(job.snapshot.status)) return
      let outcome: JobOutcomeInfo
      try {
        outcome = runner.errorOutcome
          ? runner.errorOutcome(error, ctx)
          : { status: 'failed', error: jobErrorFromUnknown(error, 'internal', '任务执行失败') }
      } catch {
        outcome = { status: 'failed', error: jobErrorFromUnknown(error, 'internal', '任务执行失败') }
      }
      if (outcome.retry !== undefined) {
        job.retryAllowed = job.baseCapabilities.retry && outcome.retry
      }
      this.finalize(
        job,
        token,
        this.mapOutcomeStatus(outcome.status),
        outcome.error ?? jobErrorFromUnknown(error, 'internal', '任务执行失败'),
        outcome.summary
      )
    }
  }

  private mapOutcomeStatus(status: JobOutcomeStatus): JobStatus {
    if (status === 'succeeded') return 'succeeded'
    if (status === 'canceled') return 'canceled'
    return 'failed'
  }

  private applyProgress(job: InternalJob, token: number, patch: JobProgressPatch): void {
    if (job.generation !== token) return
    const status = job.snapshot.status
    if (status !== 'running' && status !== 'queued') return
    let changed = false
    if (typeof patch.stage === 'string' && patch.stage !== job.snapshot.stage) {
      job.snapshot.stage = patch.stage
      changed = true
    }
    if (patch.progress !== undefined) {
      const next =
        patch.progress === null
          ? null
          : Number.isFinite(patch.progress)
            ? Math.max(0, Math.min(100, Math.round(patch.progress * 10) / 10))
            : job.snapshot.progress
      if (next !== job.snapshot.progress) {
        job.snapshot.progress = next
        changed = true
      }
    }
    if (patch.speed !== undefined) {
      const next =
        patch.speed === null
          ? null
          : Number.isFinite(patch.speed) && patch.speed >= 0
            ? Math.round(patch.speed)
            : job.snapshot.speed
      if (next !== job.snapshot.speed) {
        job.snapshot.speed = next
        changed = true
      }
    }
    if (patch.eta !== undefined) {
      const next =
        patch.eta === null
          ? null
          : Number.isFinite(patch.eta) && patch.eta >= 0
            ? Math.round(patch.eta)
            : null
      if (next !== job.snapshot.eta) {
        job.snapshot.eta = next
        changed = true
      }
    }
    if (patch.message !== undefined) {
      const next = patch.message || undefined
      if (next !== job.snapshot.message) {
        job.snapshot.message = next
        changed = true
      }
    }
    if (changed) this.scheduleProgressEmit(job)
  }

  private finalize(
    job: InternalJob,
    token: number,
    status: JobStatus,
    error: JobError | null,
    summary?: string,
    result?: unknown
  ): void {
    if (job.generation !== token || isTerminalJobStatus(job.snapshot.status)) return
    const finalStatus: JobStatus =
      status === 'failed' && error?.code === 'canceled' ? 'canceled' : status
    this.removeFromQueues(job.id)
    this.discardProgressTimer(job)
    const pool = this.pools.get(job.pool)
    pool?.active.delete(job.id)
    job.pendingMode = 'start'
    job.snapshot.status = finalStatus
    job.snapshot.finishedAt = this.now()
    job.snapshot.speed = null
    job.snapshot.eta = null
    job.snapshot.message = undefined
    job.snapshot.error = cloneError(error)
    if (summary) job.snapshot.resultSummary = summary
    job.snapshot.capabilities = {
      cancel: false,
      pause: false,
      resume: false,
      retry:
        job.baseCapabilities.retry &&
        job.retryAllowed &&
        job.snapshot.attempt < job.snapshot.maxAttempts &&
        (finalStatus === 'failed' || finalStatus === 'canceled')
    }
    this.emitImmediate(job)
    if (!job.completionSettled) {
      job.completionSettled = true
      const completion: JobCompletion = {
        jobId: job.id,
        status: finalStatus,
        error: cloneError(error)
      }
      if (result !== undefined) completion.result = result
      job.resolveCompletion(completion)
    }
    job.waiters.splice(0).forEach((resolve) => resolve())
    this.drainPool(job.pool)
    this.trimHistory()
  }

  private releaseSlot(job: InternalJob, _drain: boolean): void {
    this.pools.get(job.pool)?.active.delete(job.id)
  }

  private removeFromQueues(jobId: string): void {
    for (const pool of this.pools.values()) {
      const index = pool.queue.indexOf(jobId)
      if (index >= 0) pool.queue.splice(index, 1)
    }
  }

  /* ------------------------------ 事件 ------------------------------ */

  private emitImmediate(job: InternalJob): void {
    this.discardProgressTimer(job)
    job.lastProgressEmitAt = this.now()
    this.emit({ snapshot: cloneSnapshot(job.snapshot) })
  }

  private scheduleProgressEmit(job: InternalJob): void {
    if (this.progressThrottleMs <= 0) {
      this.emitImmediate(job)
      return
    }
    job.pendingProgressEmit = true
    if (job.progressTimer) return
    const elapsed = this.now() - job.lastProgressEmitAt
    const delay = Math.max(0, this.progressThrottleMs - elapsed)
    job.progressTimer = setTimeout(() => {
      job.progressTimer = null
      if (!job.pendingProgressEmit) return
      job.pendingProgressEmit = false
      job.lastProgressEmitAt = this.now()
      this.emit({ snapshot: cloneSnapshot(job.snapshot) })
    }, delay)
    job.progressTimer.unref?.()
  }

  private discardProgressTimer(job: InternalJob): void {
    job.pendingProgressEmit = false
    if (job.progressTimer) {
      clearTimeout(job.progressTimer)
      job.progressTimer = null
    }
  }

  private trimHistory(): void {
    const terminal = [...this.jobs.values()]
      .filter((job) => isTerminalJobStatus(job.snapshot.status))
      .sort((a, b) => a.snapshot.finishedAt! - b.snapshot.finishedAt!)
    while (terminal.length > this.maxHistory) {
      const oldest = terminal.shift()
      if (oldest) this.jobs.delete(oldest.id)
    }
  }

  private requireJob(jobId: string): InternalJob {
    const job = this.jobs.get(jobId)
    if (!job) {
      throw new JobManagerError('not-found', `找不到任务：${jobId}`)
    }
    return job
  }

  private requireSnapshot(jobId: string): JobSnapshot {
    return cloneSnapshot(this.requireJob(jobId).snapshot)
  }
}

/** 纯命令入口：主进程 job-plane 与单测共用；非法命令形状在边界拒绝。 */
export async function handleJobCommand(
  manager: JobManager,
  input: unknown
): Promise<JobCommandResult> {
  const command: JobCommand | null = parseJobCommand(input)
  if (!command) {
    return {
      ok: false,
      status: 'failed',
      error: {
        code: 'invalid-request',
        message: '无效的 job 命令。',
        detail: null,
        retryable: false
      }
    }
  }
  return manager.command(command)
}