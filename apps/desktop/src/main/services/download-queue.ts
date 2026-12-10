// @version 4.22.5

/**
 * 主进程下载队列（单例，按应用生命周期；ADR §7.1）。
 *
 * 页面只调用通道，不自己起 Python；队列负责：
 * 1. 并发上限：`downloads.maxConcurrent`（默认 2，硬范围 1–6）为主源，
 *    `VT_DL_MAX_CONCURRENT` 可覆盖；设置页改动经 config:set 热更新，
 *    调低不打断运行中的任务，空出的槽位按 FIFO 立即补位；
 * 2. 重复判定键 `url + '\0' + (formatId ?? '') + '\0' + (height ?? 0)`：
 *    在 queued / running 中存在即拒 `duplicate-queue`，不占槽；
 * 3. 排队取消 → 移出队列并直接 resolve `status=canceled` 的 DownloadRunResult，不 spawn；
 *    运行中取消 → 调 `download-cancel` op 等 waitMs，终态由 `download:start` 的 promise 收口；
 * 4. 应用退出：`cancelAll` 先取消排队任务，再对运行中任务发取消请求，最多等 5s
 *    （之后由外部杀进程树；不做“下次继续下载”）；
 * 5. 启动清理：`cleanupExpiredJobs` 删除 `<数据根>/data/media_jobs/` 下 24h 前的任务目录
 *    （数据根：VT_DATA_ROOT → 注入 provider → settings:get 快照 dirs.dataRoot）；
 * 6. 队列状态经 log / progress 事件透出（scope 固定 download，D11）；单任务事件一律带
 *    `[<jobId>] ` 前缀，渲染层据此把进度归属到任务行（ProgressPayload 无 jobId 字段）。
 */
import fs from 'node:fs'
import path from 'node:path'

import type {
  DownloadCancelOptions,
  DownloadCancelResult,
  DownloadRunResult,
  DownloadStartOptions,
  LogLevel,
  LogScope
} from '../../shared/types'
import {
  downloadCancel,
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
 *
 * 设置页把并发写进 config 后，必须让运行中的队列也吃这份值；
 * 否则界面显示 4、实际仍按 2 个槽位跑（本轮修复的根因）。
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
  state: QueueState
  readonly resolve: (result: DownloadRunResult) => void
}

export interface DownloadQueueDeps {
  /** 单任务执行器（生产 = 适配层 downloadRun；测试注入 fake）。 */
  runner?: (options: DownloadStartOptions, deps: MediaAdapterDeps) => Promise<DownloadRunResult>
  /** 取消执行器（生产 = 适配层 downloadCancel；测试注入 fake）。 */
  canceler?: (options: DownloadCancelOptions, deps: MediaAdapterDeps) => Promise<DownloadCancelResult>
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

export class DownloadQueueService {
  private readonly queue: QueueEntry[] = []
  private readonly entries = new Map<string, QueueEntry>()
  private readonly keys = new Map<string, string>()
  private maxConcurrent: number
  private readonly deps: DownloadQueueDeps

  constructor(deps: DownloadQueueDeps = {}) {
    this.deps = deps
    this.maxConcurrent = resolveInitialMaxConcurrent(
      deps.env ?? process.env,
      deps.configuredConcurrency
    )
  }

  /** 当前并发上限（1–6）。 */
  get concurrency(): number {
    return this.maxConcurrent
  }

  /** 排队中的任务数。 */
  get queuedCount(): number {
    return this.queue.length
  }

  /** 运行中的任务数。 */
  get runningCount(): number {
    let count = 0
    for (const entry of this.entries.values()) {
      if (entry.state === 'running') count += 1
    }
    return count
  }

  /** 只读快照（诊断 / 自检用）。 */
  snapshot(): Array<{ jobId: string; state: QueueState }> {
    return [...this.queue, ...this.entries.values()]
      .filter((entry, index, all) => all.findIndex((other) => other.jobId === entry.jobId) === index)
      .map((entry) => ({ jobId: entry.jobId, state: entry.state }))
  }

  /**
   * 运行时调整并发上限（1–6 钳制）。
   * 调低不打断运行中的任务；只影响下一次空槽补位。
   */
  setMaxConcurrent(value: number): void {
    const next = clampConcurrency(value)
    if (next === this.maxConcurrent) return
    const previous = this.maxConcurrent
    this.maxConcurrent = next
    this.onLog(
      'download',
      `[队列] 并发上限调整为 ${next}（原 ${previous}）；运行中的任务不受影响。`,
      'dim'
    )
    this.pump()
  }

  /**
   * 入队一个下载任务。Promise 只在任务终态 resolve：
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

    let resolve!: (result: DownloadRunResult) => void
    const promise = new Promise<DownloadRunResult>((res) => {
      resolve = res
    })
    const entry: QueueEntry = { jobId, options, key, state: 'queued', resolve }
    this.queue.push(entry)
    this.entries.set(jobId, entry)
    this.keys.set(key, jobId)
    // 渲染层按 jobId 前缀归属进度行（ProgressPayload 无独立 jobId 字段，R5 集成约定）。
    this.onLog(
      'download',
      `[${jobId}] 已入队（排队 ${this.queue.length}，并发 ${this.maxConcurrent}）`,
      'dim'
    )
    this.onProgress('download', `[${jobId}] 排队中`, 0)
    queueMicrotask(() => this.pump())
    return promise
  }

  /**
   * 取消任务：排队 → 移出队列直接 resolve canceled（不 spawn、不占槽）；
   * 运行中 → 调 download-cancel op 等 waitMs，终态由 start 的 promise 收口；
   * 不在队列 → 直调适配层（幂等，not-running 不报错）。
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
    if (entry && entry.state === 'queued') {
      const index = this.queue.indexOf(entry)
      if (index >= 0) this.queue.splice(index, 1)
      this.entries.delete(jobId)
      this.keys.delete(entry.key)
      this.onLog('download', `[${jobId}] 已取消（排队阶段，未开始下载）。`, 'info')
      entry.resolve(canceledRunResult(jobId, '任务已取消（排队阶段），未开始下载。'))
      return { ok: true, jobId, accepted: true, state: 'cancelled', error: null }
    }

    return this.cancelRunning(options)
  }

  /**
   * 应用退出：先取消全部排队任务（直接 resolve），再对运行中任务发取消请求，
   * 最多等 5s；超时后由外部杀进程树。
   */
  async cancelAll(reason = '应用退出'): Promise<void> {
    const queued = this.queue.splice(0, this.queue.length)
    for (const entry of queued) {
      this.entries.delete(entry.jobId)
      this.keys.delete(entry.key)
      entry.resolve(canceledRunResult(entry.jobId, `应用正在退出，任务已取消（${reason}）。`))
    }

    const running = [...this.entries.values()].filter((entry) => entry.state === 'running')
    if (!running.length) return
    this.onLog('download', `[队列] ${reason}：取消 ${running.length} 个运行中任务。`, 'warn')

    const requests = running.map((entry) =>
      this.invokeCanceler(
        { jobId: entry.jobId, waitMs: CANCEL_ALL_GRACE_MS, timeoutMs: 30000 },
        entry
      ).catch(() => null)
    )
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)))
    await Promise.race([Promise.allSettled(requests), sleep(CANCEL_ALL_GRACE_MS)])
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

  /** FIFO 空槽补位：并发上限调低后不再补位，运行中的任务不受影响。 */
  private pump(): void {
    while (this.runningCount < this.maxConcurrent && this.queue.length > 0) {
      const entry = this.queue.shift()
      if (!entry) break
      entry.state = 'running'
      this.onLog(
        'download',
        `[${entry.jobId}] 开始下载（运行 ${this.runningCount}/${this.maxConcurrent}）`,
        'dim'
      )
      this.onProgress('download', `[${entry.jobId}] 下载中`, 0)
      void this.runEntry(entry)
    }
  }

  private async runEntry(entry: QueueEntry): Promise<void> {
    let result: DownloadRunResult
    try {
      const runner = this.deps.runner ?? ((options, deps) => downloadRun(options, deps))
      result = await runner(entry.options, this.adapterDepsFor(entry.jobId))
    } catch (error) {
      const message = error instanceof Error ? error.message : '下载队列执行异常。'
      result = failedRunResult(entry.jobId, 'internal', message)
    }
    this.entries.delete(entry.jobId)
    this.keys.delete(entry.key)
    this.onLog(
      'download',
      result.ok
        ? `[${entry.jobId}] 已完成（${result.nFiles} 个文件）。`
        : `[${entry.jobId}] 任务结束（${result.status}）。`,
      result.ok ? 'ok' : result.status === 'canceled' ? 'info' : 'err'
    )
    entry.resolve(result)
    this.pump()
  }

  private async cancelRunning(options: DownloadCancelOptions): Promise<DownloadCancelResult> {
    const entry = this.entries.get(options.jobId)
    try {
      const result = await this.invokeCanceler(
        {
          jobId: options.jobId,
          waitMs: options.waitMs ?? 5000,
          timeoutMs: options.timeoutMs ?? 30000
        },
        entry
      )
      if (result.ok && result.state === 'cancelling') {
        this.onLog(
          'download',
          `[${options.jobId}] 取消请求已受理；终态由下载任务的 Promise 收口。`,
          'dim'
        )
      }
      return result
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

  private invokeCanceler(
    options: DownloadCancelOptions,
    entry?: QueueEntry
  ): Promise<DownloadCancelResult> {
    if (entry && entry.state === 'queued') {
      // 竞态兜底：cancel 期间任务刚好被调度时，按排队取消处理。
      const index = this.queue.indexOf(entry)
      if (index >= 0) this.queue.splice(index, 1)
      this.entries.delete(entry.jobId)
      this.keys.delete(entry.key)
      entry.resolve(canceledRunResult(entry.jobId, '任务已取消（排队阶段），未开始下载。'))
      return Promise.resolve({ ok: true, jobId: entry.jobId, accepted: true, state: 'cancelled', error: null })
    }
    const canceler =
      this.deps.canceler ?? ((opts: DownloadCancelOptions, deps: MediaAdapterDeps) => downloadCancel(opts, deps))
    return canceler(options, this.adapterDepsFor(options.jobId))
  }

  /**
   * 单任务适配层事件：log / progress 一律加 `[<jobId>] ` 前缀（R5 集成约定——
   * ProgressPayload / LogPayload 没有独立 jobId 字段，渲染层靠前缀归属任务行）。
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
