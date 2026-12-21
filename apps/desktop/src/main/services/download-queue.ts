/**
 * 主进程下载服务（JobManager 门面，ADR-110）。
 *
 * 调度真源已迁到 `services/jobs/job-manager.ts`（pool=download，默认 2，硬范围 1–6）：
 * 1. 并发上限：`downloads.maxConcurrent` 为主源，`VT_DL_MAX_CONCURRENT` 可覆盖；
 *    设置页改动经 config:set 热更新 `JobManager.setPoolLimit('download', n)`，
 *    调低不打断运行中的任务，空出的槽位按 FIFO 立即补位；
 * 2. 重复判定键 `url + '\0' + (formatId ?? '') + '\0' + (height ?? 0)`：
 *    在 queued / running / pausing / paused / resuming / canceling 中存在即拒
 *    `duplicate-queue`，不占槽；
 * 3. 暂停/恢复经 `download-pause` / `download-resume` 跨进程控制文件；
 *    下载进度遥测（speed / eta / stage）经 `ctx.report` 汇入 `job:event`；
 * 4. 旧入口 `start` / `cancel` / `cancelAll` / `setMaxConcurrent` / 计数 / 清理保持兼容：
 *    排队取消由 JobManager 直接终态（不 spawn），运行中取消由 runner.cancel 调
 *    `download-cancel` op 并由 `cancel` 等待最多 waitMs 收口。
 */
import fs from 'node:fs'
import path from 'node:path'

import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  DownloadCancelOptions,
  DownloadCancelResult,
  DownloadControlOptions,
  DownloadControlResult,
  DownloadControlState,
  DownloadRunResult,
  DownloadStartOptions
} from '../../shared/contracts/media'
import type { JobSnapshot } from '../../shared/job-contract'
import type { JobCompletion, JobRunner } from './jobs/job-manager'
import { JobManager } from './jobs/job-manager'
import {
  downloadCancel,
  downloadPause,
  downloadResume,
  downloadRun,
  type MediaAdapterDeps
} from './media-python'
import { getSettings } from './settings'

/** 并发上限的环境变量（测试用）。 */
export const DOWNLOAD_MAX_CONCURRENT_ENV = 'VT_DL_MAX_CONCURRENT'
export const DOWNLOAD_MAX_CONCURRENT_DEFAULT = 2
export const DOWNLOAD_MAX_CONCURRENT_MIN = 1
export const DOWNLOAD_MAX_CONCURRENT_MAX = 6

/** ADR §5.3：任务目录 TTL 24h。 */
export const MEDIA_JOBS_TTL_MS = 24 * 60 * 60 * 1000

/** 应用退出等待取消收口的上限（之后交给外部杀树）。 */
export const CANCEL_ALL_GRACE_MS = 5000

/** 并发上限硬范围钳制（1–6）。 */
export function clampConcurrency(value: number): number {
  const num = Math.floor(Number(value))
  if (!Number.isFinite(num)) return DOWNLOAD_MAX_CONCURRENT_DEFAULT
  return Math.max(DOWNLOAD_MAX_CONCURRENT_MIN, Math.min(DOWNLOAD_MAX_CONCURRENT_MAX, num))
}

/** 解析并发上限：未设置用默认 2；越界钳制到 1–6。 */
export function resolveMaxConcurrent(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env[DOWNLOAD_MAX_CONCURRENT_ENV] || '').trim()
  if (!raw) return DOWNLOAD_MAX_CONCURRENT_DEFAULT
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DOWNLOAD_MAX_CONCURRENT_DEFAULT
  return clampConcurrency(parsed)
}

/**
 * 初始并发上限：`VT_DL_MAX_CONCURRENT`（测试 / 显式覆盖）优先，
 * 其次 config.json 的 `downloads.maxConcurrent`，最后默认 2。
 */
export function resolveInitialMaxConcurrent(
  env: NodeJS.ProcessEnv = process.env,
  configured?: number
): number {
  if ((env[DOWNLOAD_MAX_CONCURRENT_ENV] || '').trim()) return resolveMaxConcurrent(env)
  if (configured !== undefined) return clampConcurrency(configured)
  return DOWNLOAD_MAX_CONCURRENT_DEFAULT
}

/** 重复判定键（ADR §7.1 逐字口径）。 */
export function duplicateKeyOf(
  options: Pick<DownloadStartOptions, 'url' | 'formatId' | 'height'>
): string {
  const formatId = typeof options.formatId === 'string' ? options.formatId : ''
  const height =
    typeof options.height === 'number' && Number.isFinite(options.height) ? options.height : 0
  return `${options.url}\u0000${formatId}\u0000${height}`
}

/** 数据根（环境变量口径，与 Python VT_DATA_ROOT 语义一致）。 */
export function mediaDataRootFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.VT_DATA_ROOT || '').trim()
  return raw || null
}

/**
 * 解析媒体任务目录根 `<数据根>/data/media_jobs`：
 * 注入 provider → `VT_DATA_ROOT` → settings:get 快照 dirs.dataRoot（异步兜底）。
 */
export async function resolveMediaJobsRoot(options: {
  env?: NodeJS.ProcessEnv
  dataRoot?: () => string | null
} = {}): Promise<string | null> {
  const injected = options.dataRoot?.()
  const root = injected || mediaDataRootFromEnv(options.env ?? process.env)
  if (root) return path.join(root, 'data', 'media_jobs')
  try {
    const snapshot = await getSettings()
    const fallback = snapshot.snapshot?.dirs?.dataRoot?.trim()
    if (fallback) return path.join(fallback, 'data', 'media_jobs')
  } catch {
    /* 设置服务不可用：跳过清理，不阻塞启动 */
  }
  return null
}

type QueueState = 'queued' | 'running'

interface QueueEntry {
  readonly jobId: string
  readonly options: DownloadStartOptions
  readonly key: string
}

export interface DownloadQueueDeps {
  /** 统一 JobManager；缺省用全局单例（生产），测试可注入隔离实例。 */
  manager?: JobManager
  /** 单任务执行器（生产 = 适配层 downloadRun；测试注入 fake）。 */
  runner?: (options: DownloadStartOptions, deps: MediaAdapterDeps) => Promise<DownloadRunResult>
  /** 取消执行器（生产 = 适配层 downloadCancel；测试注入 fake）。 */
  canceler?: (options: DownloadCancelOptions, deps: MediaAdapterDeps) => Promise<DownloadCancelResult>
  /** 暂停 / 恢复执行器（生产 = 适配层 downloadPause / downloadResume）。 */
  pauser?: (options: DownloadControlOptions, deps: MediaAdapterDeps) => Promise<DownloadControlResult>
  resumer?: (options: DownloadControlOptions, deps: MediaAdapterDeps) => Promise<DownloadControlResult>
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  /** 并发上限来源；缺省读 process.env 的 VT_DL_MAX_CONCURRENT。 */
  env?: NodeJS.ProcessEnv
  /** config.json 的 downloads.maxConcurrent（env 未设置时生效）。 */
  configuredConcurrency?: number
  /** 数据根 provider（清理任务目录用）；缺省走 VT_DATA_ROOT / settings 快照。 */
  dataRoot?: () => string | null
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

function canceledRunResult(jobId: string, message: string): DownloadRunResult {
  return {
    ok: false,
    status: 'canceled',
    jobId,
    error: { code: 'canceled', message, detail: null, retryable: false }
  }
}

function failedRunResult(jobId: string, code: string, message: string): DownloadRunResult {
  return {
    ok: false,
    status: 'failed',
    jobId,
    error: { code, message, detail: null, retryable: false }
  }
}

function controlFailure(jobId: string, code: string, message: string): DownloadControlResult {
  return {
    ok: false,
    status: 'failed',
    jobId,
    error: { code, message, detail: null, retryable: false }
  }
}

function controlStateOfSnapshot(snapshot: JobSnapshot): DownloadControlState {
  switch (snapshot.status) {
    case 'queued':
    case 'running':
    case 'pausing':
    case 'paused':
    case 'resuming':
    case 'canceling':
    case 'succeeded':
    case 'failed':
    case 'canceled':
      return snapshot.status === 'succeeded'
        ? 'completed'
        : snapshot.status === 'canceled'
          ? 'cancelled'
          : snapshot.status === 'canceling'
            ? 'cancelling'
            : snapshot.status
  }
  return 'not-running'
}

function cancelStateOfSnapshot(snapshot: JobSnapshot): DownloadCancelResult & { ok: true } {
  const state =
    snapshot.status === 'canceled'
      ? 'cancelled'
      : snapshot.status === 'succeeded'
        ? 'completed'
        : snapshot.status === 'failed'
          ? 'failed'
          : snapshot.status === 'canceling'
            ? 'cancelling'
            : 'cancelling'
  return { ok: true, jobId: snapshot.id, accepted: true, state, error: null }
}

function completionResult(jobId: string, completion: JobCompletion): DownloadRunResult {
  const raw = completion.result as DownloadRunResult | undefined
  if (completion.status === 'canceled') {
    if (raw && raw.ok === false && raw.status === 'canceled') return { ...raw, jobId: raw.jobId || jobId }
    return canceledRunResult(jobId, completion.error?.message || '任务已取消。')
  }
  if (completion.status === 'succeeded') {
    if (raw && raw.ok) return raw
    return {
      ok: true,
      status: 'ok',
      jobId,
      title: '',
      durationSec: null,
      dir: '',
      video: '',
      nFiles: 0,
      error: null
    }
  }
  if (raw && raw.ok === false) {
    return { ...raw, jobId: raw.jobId || jobId }
  }
  const error = completion.error ?? {
    code: 'internal',
    message: '下载任务失败。',
    detail: null,
    retryable: false
  }
  if (error.code === 'timeout') {
    return { ok: false, status: 'timeout', jobId, error }
  }
  return { ok: false, status: 'failed', jobId, error }
}

export class DownloadQueueService {
  private readonly deps: DownloadQueueDeps
  private readonly manager: JobManager
  private readonly ownsManager: boolean
  private readonly entries = new Map<string, QueueEntry>()
  private readonly keys = new Map<string, string>()
  private maxConcurrent: number

  constructor(deps: DownloadQueueDeps = {}) {
    this.deps = deps
    this.maxConcurrent = resolveInitialMaxConcurrent(
      deps.env ?? process.env,
      deps.configuredConcurrency
    )
    this.ownsManager = !deps.manager
    this.manager =
      deps.manager ??
      new JobManager({
        pools: { download: this.maxConcurrent },
        onError: (message, error) => {
          this.onLog('download', `[队列] ${message}：${error instanceof Error ? error.message : String(error)}`, 'warn')
        }
      })
    this.manager.setPoolLimit('download', this.maxConcurrent)
  }

  /** 当前并发上限（1–6）。 */
  get concurrency(): number {
    return this.maxConcurrent
  }

  /** 排队中的任务数（含暂停后等待恢复的任务）。 */
  get queuedCount(): number {
    return this.downloadSnapshots().filter(
      (job) => job.status === 'queued' || job.status === 'paused' || job.status === 'resuming'
    ).length
  }

  /** 运行中的任务数（占槽状态：running / pausing / canceling）。 */
  get runningCount(): number {
    return this.downloadSnapshots().filter(
      (job) => job.status === 'running' || job.status === 'pausing' || job.status === 'canceling'
    ).length
  }

  /** 只读快照（诊断 / 自检用）。 */
  snapshot(): Array<{ jobId: string; state: QueueState }> {
    return this.downloadSnapshots()
      .filter((job) => !['succeeded', 'failed', 'canceled'].includes(job.status))
      .map((job) => ({
        jobId: job.id,
        state: job.status === 'queued' || job.status === 'paused' || job.status === 'resuming'
          ? 'queued'
          : 'running'
      }))
  }

  /** 运行时调整并发上限（1–6 钳制）；调低不打断运行中任务，空槽后按新上限补位。 */
  setMaxConcurrent(value: number): void {
    const next = clampConcurrency(value)
    if (next === this.maxConcurrent) return
    const previous = this.maxConcurrent
    this.maxConcurrent = next
    this.manager.setPoolLimit('download', next)
    this.onLog(
      'download',
      `[队列] 并发上限调整为 ${next}（原 ${previous}）；运行中的任务不受影响。`,
      'dim'
    )
  }

  /**
   * 入队一个下载任务。Promise 只在首轮终态 resolve（重试通过 job:event 观察）：
   * 成功 / 失败 / 超时来自适配层；排队取消直接 resolve canceled，不 spawn。
   */
  start(options: DownloadStartOptions): Promise<DownloadRunResult> {
    const jobId = (options?.jobId || '').trim()
    const url = (options?.url || '').trim()
    if (!jobId || !url) {
      return Promise.resolve(
        failedRunResult(jobId, 'invalid-request', '下载任务缺少 jobId 或 url。')
      )
    }

    const key = duplicateKeyOf({
      url,
      formatId: options.formatId ?? null,
      height: options.height ?? null
    })
    if (this.keys.has(key)) {
      this.onLog('download', `[${jobId}] 拒绝重复任务：相同链接与画质的任务已在队列中。`, 'warn')
      return Promise.resolve(
        failedRunResult(jobId, 'duplicate-queue', '相同链接与画质的任务已在队列中，请等待完成或先取消。')
      )
    }

    const entry: QueueEntry = { jobId, options, key }
    this.entries.set(jobId, entry)
    this.keys.set(key, jobId)
    this.onLog('download', `[${jobId}] 已入队（并发上限 ${this.maxConcurrent}）`, 'dim')
    this.onProgress('download', `[${jobId}] 排队中`, 0)

    let completion: Promise<JobCompletion>
    try {
      const handle = this.manager.submit<DownloadRunResult>({
        id: jobId,
        kind: 'download',
        title: url,
        pool: 'download',
        maxAttempts: 2,
        capabilities: { cancel: true, pause: true, resume: true, retry: true },
        createRunner: () => this.createDownloadRunner(entry)
      })
      completion = handle.completion
    } catch (error) {
      this.entries.delete(jobId)
      this.keys.delete(key)
      const message = error instanceof Error ? error.message : '下载任务提交失败。'
      const code =
        error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
          ? String((error as { code?: string }).code)
          : 'internal'
      this.onLog('download', `[${jobId}] 任务提交失败：${message}`, 'err')
      return Promise.resolve(failedRunResult(jobId, code, message))
    }

    return completion.then((done) => {
      const result = completionResult(jobId, done)
      if (this.entries.get(jobId) === entry) {
        this.entries.delete(jobId)
        this.keys.delete(entry.key)
      }
      this.onLog(
        'download',
        result.ok
          ? `[${jobId}] 已完成（${result.nFiles} 个文件）。`
          : `[${jobId}] 任务结束（${result.status}）。`,
        result.ok ? 'ok' : result.status === 'canceled' ? 'info' : 'err'
      )
      return result
    })
  }

  /**
   * 取消任务（兼容旧入口）：
   * 排队 / 未启动 → JobManager 直接终态；运行中 / 暂停中 → 经 runner.cancel 调
   * download-cancel op，并最多等 waitMs 看是否收口为终态；不在队列 → 直调适配层（幂等）。
   */
  async cancel(options: DownloadCancelOptions): Promise<DownloadCancelResult> {
    const jobId = (options?.jobId || '').trim()
    if (!jobId) {
      return {
        ok: false,
        status: 'failed',
        jobId: '',
        error: { code: 'invalid-request', message: '取消请求缺少 jobId。', detail: null, retryable: false }
      }
    }

    const entry = this.entries.get(jobId)
    if (!entry) {
      return this.cancelUnknown(options)
    }

    const snapshot = this.manager.getSnapshot(jobId)
    if (!snapshot) {
      this.entries.delete(jobId)
      this.keys.delete(entry.key)
      return this.cancelUnknown(options)
    }
    if (snapshot.status === 'canceled' || snapshot.status === 'succeeded' || snapshot.status === 'failed') {
      return { ...cancelStateOfSnapshot(snapshot), accepted: false }
    }

    try {
      await this.manager.cancel(jobId)
    } catch (error) {
      const message = error instanceof Error ? error.message : '取消任务执行异常。'
      return {
        ok: false,
        status: 'failed',
        jobId,
        error: { code: 'internal', message, detail: null, retryable: false }
      }
    }

    const waitMs = Math.max(0, Math.min(30000, Math.floor(options.waitMs ?? 5000)))
    const deadline = Date.now() + waitMs
    let current = this.manager.getSnapshot(jobId)
    while (
      current &&
      current.status !== 'canceled' &&
      current.status !== 'succeeded' &&
      current.status !== 'failed' &&
      Date.now() < deadline
    ) {
      await this.sleep(50)
      current = this.manager.getSnapshot(jobId)
    }
    if (!current) {
      return { ok: true, jobId, accepted: true, state: 'cancelled', error: null }
    }
    if (current.status === 'canceling' || current.status === 'pausing' || current.status === 'resuming' || current.status === 'paused' || current.status === 'running' || current.status === 'queued') {
      return { ok: true, jobId, accepted: true, state: 'cancelling', error: null }
    }
    return cancelStateOfSnapshot(current)
  }

  /**
   * 暂停 / 恢复（渲染层一般直接走 job:command；此处给旧调用方与单测用）。
   */
  async pause(jobId: string): Promise<DownloadControlResult> {
    const id = (jobId || '').trim()
    if (!id) return controlFailure('', 'invalid-request', '暂停请求缺少 jobId。')
    if (!this.manager.hasJob(id)) return controlFailure(id, 'not-found', '任务不存在。')
    try {
      const snapshot = await this.manager.pause(id)
      return {
        ok: true,
        jobId: id,
        accepted: true,
        state: controlStateOfSnapshot(snapshot),
        error: null
      }
    } catch (error) {
      const record = error as { code?: unknown; message?: unknown }
      return controlFailure(
        id,
        typeof record?.code === 'string' ? record.code : 'internal',
        typeof record?.message === 'string' ? record.message : '暂停失败。'
      )
    }
  }

  async resume(jobId: string): Promise<DownloadControlResult> {
    const id = (jobId || '').trim()
    if (!id) return controlFailure('', 'invalid-request', '恢复请求缺少 jobId。')
    if (!this.manager.hasJob(id)) return controlFailure(id, 'not-found', '任务不存在。')
    try {
      const snapshot = await this.manager.resume(id)
      return {
        ok: true,
        jobId: id,
        accepted: true,
        state: controlStateOfSnapshot(snapshot),
        error: null
      }
    } catch (error) {
      const record = error as { code?: unknown; message?: unknown }
      return controlFailure(
        id,
        typeof record?.code === 'string' ? record.code : 'internal',
        typeof record?.message === 'string' ? record.message : '恢复失败。'
      )
    }
  }

  /**
   * 应用退出：取消全部下载任务并等待终态（最多 5s；之后由外部杀进程树）。
   */
  async cancelAll(reason = '应用退出'): Promise<void> {
    const active = this.downloadSnapshots().filter(
      (job) => !['succeeded', 'failed', 'canceled'].includes(job.status)
    )
    if (!active.length) return
    const running = active.filter((job) => job.status !== 'queued').length
    if (running > 0) {
      this.onLog('download', `[队列] ${reason}：取消 ${running} 个运行中任务。`, 'warn')
    }
    await this.manager.cancelAll(reason, CANCEL_ALL_GRACE_MS, (job) => job.kind === 'download')
  }

  /** 启动清理：删除 `<数据根>/data/media_jobs/` 下 24h 前的任务目录。返回删除数。 */
  async cleanupExpiredJobs(maxAgeMs = MEDIA_JOBS_TTL_MS): Promise<number> {
    const root = await resolveMediaJobsRoot({ env: this.deps.env, dataRoot: this.deps.dataRoot })
    if (!root) {
      this.onLog('download', '[队列] 未解析到数据根，跳过媒体任务目录清理。', 'dim')
      return 0
    }

    let names: string[] = []
    try {
      names = fs.readdirSync(root)
    } catch {
      return 0
    }

    const now = this.deps.now ? this.deps.now() : Date.now()
    let removed = 0
    for (const name of names) {
      const dir = path.join(root, name)
      let mtimeMs = 0
      try {
        mtimeMs = fs.statSync(dir).mtimeMs
      } catch {
        continue
      }
      if (now - mtimeMs >= maxAgeMs) {
        try {
          fs.rmSync(dir, { recursive: true, force: true })
          removed += 1
        } catch {
          /* 单个目录清理失败不影响其它目录 */
        }
      }
    }
    if (removed > 0) {
      this.onLog('download', `[队列] 已清理 ${removed} 个 24h 前的媒体任务目录。`, 'dim')
    }
    return removed
  }

  /** 仅测试 / 诊断：内部 JobManager。 */
  get jobManager(): JobManager {
    return this.manager
  }

  /** 释放内部自建 JobManager（测试收尾）。 */
  dispose(): void {
    if (this.ownsManager) this.manager.dispose()
    this.entries.clear()
    this.keys.clear()
  }

  private downloadSnapshots(): JobSnapshot[] {
    return this.manager.listSnapshots().filter((job) => job.kind === 'download')
  }

  private createRunner(entry: QueueEntry): JobRunner<DownloadRunResult> {
    const { jobId } = entry
    return {
      start: async (ctx) => {
        this.onProgress('download', `[${jobId}] 下载中`, 0)
        this.onLog('download', `[${jobId}] 开始下载`, 'dim')
        const base = this.adapterDepsFor(jobId)
        const deps: MediaAdapterDeps = {
          onLog: base.onLog,
          onProgress: (scope, label, pct, meta) => {
            base.onProgress?.(scope, label, pct)
            ctx.report({
              stage: meta?.stage ?? 'download',
              progress: pct,
              speed: meta && 'speed' in meta ? meta.speed ?? null : null,
              eta: meta && 'eta' in meta ? meta.eta ?? null : null
            })
          }
        }
        const runner = this.deps.runner ?? ((options, adapterDeps) => downloadRun(options, adapterDeps))
        try {
          return await runner(entry.options, deps)
        } catch (error) {
          const message = error instanceof Error ? error.message : '下载队列执行异常。'
          return failedRunResult(jobId, 'internal', message)
        }
      },
      cancel: async () => {
        const canceler =
          this.deps.canceler ?? ((opts: DownloadCancelOptions, adapterDeps) => downloadCancel(opts, adapterDeps))
        const result = await canceler(
          { jobId, waitMs: 5000, timeoutMs: 30000 },
          this.adapterDepsFor(jobId)
        )
        if (!result.ok) {
          throw Object.assign(new Error(result.error?.message || '取消请求失败。'), {
            code: 'cancel-failed'
          })
        }
      },
      pause: async () => {
        const pauser =
          this.deps.pauser ?? ((opts: DownloadControlOptions, adapterDeps) => downloadPause(opts, adapterDeps))
        const result = await pauser({ jobId, waitMs: 10000, timeoutMs: 30000 }, this.adapterDepsFor(jobId))
        if (!result.ok) {
          throw Object.assign(new Error(result.error?.message || '暂停失败。'), {
            code: 'pause-failed',
            retryable: true
          })
        }
        if (result.state !== 'paused' && result.state !== 'pausing') {
          throw Object.assign(new Error(`任务当前状态为 ${result.state}，无法暂停。`), {
            code: 'pause-failed'
          })
        }
      },
      resume: async () => {
        const resumer =
          this.deps.resumer ?? ((opts: DownloadControlOptions, adapterDeps) => downloadResume(opts, adapterDeps))
        const result = await resumer({ jobId, waitMs: 10000, timeoutMs: 30000 }, this.adapterDepsFor(jobId))
        if (!result.ok) {
          throw Object.assign(new Error(result.error?.message || '恢复失败。'), {
            code: 'resume-failed',
            retryable: true
          })
        }
        if (result.state !== 'running' && result.state !== 'resuming') {
          throw Object.assign(new Error(`恢复失败（当前状态 ${result.state}）。`), {
            code: 'resume-failed'
          })
        }
      },
      outcome: (result) => {
        if (result.ok) {
          return { status: 'succeeded', summary: result.dir || result.title || undefined }
        }
        if (result.status === 'canceled') {
          return {
            status: 'canceled',
            error: result.error ?? {
              code: 'canceled',
              message: '任务已取消。',
              detail: null,
              retryable: false
            }
          }
        }
        return {
          status: result.status === 'timeout' ? 'timeout' : 'failed',
          error: result.error ?? {
            code: 'download-failed',
            message: '下载失败。',
            detail: null,
            retryable: true
          }
        }
      },
      errorOutcome: (error) => {
        const message = error instanceof Error ? error.message : '下载任务异常。'
        return {
          status: 'failed',
          error: { code: 'internal', message, detail: null, retryable: true }
        }
      }
    }
  }

  private createDownloadRunner(entry: QueueEntry): JobRunner<DownloadRunResult> {
    return this.createRunner(entry)
  }

  private async cancelUnknown(options: DownloadCancelOptions): Promise<DownloadCancelResult> {
    try {
      const canceler =
        this.deps.canceler ?? ((opts: DownloadCancelOptions, adapterDeps) => downloadCancel(opts, adapterDeps))
      return await canceler(
        {
          jobId: options.jobId,
          waitMs: options.waitMs ?? 5000,
          timeoutMs: options.timeoutMs ?? 30000
        },
        this.adapterDepsFor(options.jobId)
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : '取消任务执行异常。'
      return {
        ok: false,
        status: 'failed',
        jobId: options.jobId,
        error: { code: 'internal', message, detail: null, retryable: false }
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    if (this.deps.sleep) return this.deps.sleep(ms)
    return new Promise<void>((resolve) => setTimeout(resolve, ms))
  }

  /**
   * 单任务适配层事件：log / progress 一律加 `[<jobId>] ` 前缀（R5 集成约定）。
   */
  private adapterDepsFor(jobId: string): MediaAdapterDeps {
    const prefix = `[${jobId}] `
    return {
      onLog: (scope, text, level) => this.onLog(scope, prefix + text, level),
      onProgress: (scope, label, pct) => this.onProgress(scope, prefix + label, pct)
    }
  }

  private onLog(scope: LogScope, text: string, level: LogLevel): void {
    this.deps.onLog?.(scope, text, level)
  }

  private onProgress(scope: LogScope, label: string, pct: number): void {
    this.deps.onProgress?.(scope, label, pct)
  }
}