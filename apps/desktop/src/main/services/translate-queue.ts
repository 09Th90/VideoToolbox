
/**
 * 字幕翻译队列：受控并发池，所有 translate:run 都从这里走。
 *
 * 设计要点：
 * - 受控并发池：默认并发 2（VT_TRANSLATE_BATCH_CONCURRENCY，1–4）；
 *   单文件任务（high）优先于批量任务；多个批次可并行推进，但同一批次
 *   仍按原顺序、单批内同时只跑 1 个文件；
 * - 全局 RPM 预算按并发槽静态切分：slotRpm = max(1, floor(RPM / concurrency))，
 *   随翻译请求传给 Python（内部参数，不读渲染层限流字段）；
 * - 批量扫描串行（setupChain），保证多批同时拖入时按拖入顺序入队；
 * - 去重键 = 绝对路径（Windows 小写），排队/运行中/退避等待中的文件不重复入队；
 * - 任务级重试：仅可重试且无产物的整单失败（进程启动失败、超时、引擎不可用、
 *   非半成品的限流/网络失败），抖动指数退避后重新排队；保留原有去重、批量暂停/
 *   恢复、取消、连续引擎错误熔断语义；
 * - 进度/日志复用 translate scope，不新增 IPC 通道。
 */
import path from 'node:path'

import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  AppConfig,
  TranslateConfig
} from '../../shared/contracts/settings'
import type {
  CueDto,
  TranslateBatchItemResult,
  TranslateRunOptions,
  TranslateRunResult
} from '../../shared/contracts/subtitle'
import { getConfig } from './config'
import { collectSubtitleSources } from './subtitle-scan'
import {
  resolveTranslatePlan,
  translateSubtitle,
  type SubtitleAdapterDeps
} from './subtitle-python'

type EntryState = 'queued' | 'running' | 'done' | 'failed' | 'skipped' | 'canceled'

type EntryOrigin = 'file' | 'dir' | 'single'

interface QueueEntry {
  id: string
  src: string
  origin: EntryOrigin
  options: Partial<TranslateConfig>
  out?: string
  wantCues: boolean
  index: number
  state: EntryState
  batch: BatchContext
  controller?: AbortController
  chunkPct: number
  startedAt: number
  /** 是否持有 keys 里的去重键；重复单文件被拒时不能删掉别人的键。 */
  ownsKey: boolean
  /** 就绪标记：任务级重试退避期间为 false，队列保留原位置但跳过派发。 */
  ready: boolean
  /** 已安排的重试次数（0 表示尚未重试）。 */
  attempt: number
  /** 当前失败已安排退避重试，finally 不得释放去重键、不得结算。 */
  pendingRetry: boolean
}

interface BatchContext {
  id: string
  appConfig: AppConfig
  target: string
  wantCues: boolean
  totalFiles: number
  runnable: number
  pending: number
  completed: number
  skipped: number
  ignored: number
  succeeded: number
  failed: number
  totalCues: number
  failedCues: number
  items: Array<TranslateBatchItemResult | null>
  representativeSrc: string
  representativeCues?: CueDto[]
  consecutiveEngineErrors: number
  circuitReason?: string
  fatalError?: string
  canceled: boolean
  cancelReason?: string
  /** 批量暂停：当前运行中的文件继续跑完，之后不再派发该批次新文件。 */
  paused: boolean
  startedAt: number
  lastProgressAt: number
  lastPct: number
  activeSrc: string
  activeChunkPct: number
  promise: Promise<TranslateRunResult>
  resolve: (result: TranslateRunResult) => void
  resolved: boolean
  scanController?: AbortController
}

export interface TranslateQueueDeps {
  runner?: (options: TranslateRunOptions, deps: SubtitleAdapterDeps) => Promise<TranslateRunResult>
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  getConfig?: () => AppConfig
  env?: NodeJS.ProcessEnv
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** 重试退避抖动源（默认 Math.random；单测注入固定值）。 */
  random?: () => number
}

const ENGINE_ERROR_CODES = new Set([
  'engine-error',
  'engine-unavailable',
  'secret-missing',
  'settings-not-ready',
  'ai-not-configured'
])

const CHUNK_DONE_RE = /^\[(\d+)\/(\d+)\]\s*块完成\s*$/

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const num = Math.floor(Number(value))
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, num))
}

function canonicalKey(input: string): string {
  const resolved = path.resolve(input)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function basename(input: string): string {
  return path.basename(input) || input
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  return m > 0 ? `${m}m${String(s).padStart(2, '0')}s` : `${s}s`
}

export class TranslateQueueService {
  private readonly runner: NonNullable<TranslateQueueDeps['runner']>
  private readonly onLog: NonNullable<TranslateQueueDeps['onLog']> | undefined
  private readonly onProgress: NonNullable<TranslateQueueDeps['onProgress']> | undefined
  private readonly getConfig: () => AppConfig
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number
  private readonly concurrency: number
  private readonly rpm: number
  private readonly maxRetries: number
  private readonly slotRpm: number
  private readonly maxFiles: number
  private readonly maxDepth: number
  private readonly gapMs: number
  private readonly maxQueue: number
  private readonly batchEnabled: boolean

  private running = 0
  private high: QueueEntry[] = []
  private normal: QueueEntry[] = []
  private readonly keys = new Set<string>()
  private readonly contexts = new Set<BatchContext>()
  private readonly runningEntries = new Set<QueueEntry>()
  private setupChain: Promise<void> = Promise.resolve()
  private seq = 0
  private batchSeq = 0

  constructor(deps: TranslateQueueDeps = {}) {
    const env = deps.env ?? process.env
    this.runner = deps.runner ?? translateSubtitle
    this.onLog = deps.onLog
    this.onProgress = deps.onProgress
    this.getConfig = deps.getConfig ?? getConfig
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.random = deps.random ?? Math.random
    this.concurrency = clampInt(env.VT_TRANSLATE_BATCH_CONCURRENCY, 2, 1, 4)
    this.rpm = clampInt(env.VT_TRANSLATE_RPM, 60, 1, 600)
    this.maxRetries = clampInt(env.VT_TRANSLATE_MAX_RETRIES, 2, 0, 5)
    this.slotRpm = Math.max(1, Math.floor(this.rpm / this.concurrency))
    this.maxFiles = clampInt(env.VT_TRANSLATE_BATCH_MAX_FILES, 1000, 1, 5000)
    this.maxDepth = clampInt(env.VT_TRANSLATE_BATCH_DEPTH, 8, 1, 32)
    this.gapMs = clampInt(env.VT_TRANSLATE_BATCH_GAP_MS, 250, 0, 5000)
    this.maxQueue = clampInt(env.VT_TRANSLATE_QUEUE_MAX, 3000, 1, 10000)
    this.batchEnabled = (env.VT_TRANSLATE_BATCH || 'on').trim().toLowerCase() !== 'off'
  }

  /** 所有 translate:run 的唯一入口。 */
  async run(options: TranslateRunOptions): Promise<TranslateRunResult> {
    let appConfig: AppConfig
    try {
      appConfig = this.getConfig()
    } catch (error) {
      return { ok: false, error: `读取配置失败：${errorText(error)}` }
    }

    const planned = resolveTranslatePlan(options, appConfig)
    if (!planned.ok) return { ok: false, error: planned.error }

    const paths = (options.paths || []).map((item) => (item || '').trim()).filter(Boolean)
    if (paths.length === 0) {
      return this.runSingle(options, appConfig, planned.plan.target)
    }
    if (!this.batchEnabled) {
      return { ok: false, error: '批量翻译已关闭（VT_TRANSLATE_BATCH=off）。' }
    }
    return this.runBatch(options, appConfig, planned.plan.target, paths)
  }

  /** 运行中快照：不包含 options / 密钥。 */
  snapshot(): { queued: number; running: number; batches: number } {
    return {
      queued: this.high.length + this.normal.length,
      running: this.running,
      batches: this.contexts.size
    }
  }

  /** 暂停指定批次：当前文件继续跑完，之后不再派发该批次新文件。 */
  pauseBatch(batchId: string): boolean {
    for (const ctx of this.contexts) {
      if (ctx.id === batchId) {
        ctx.paused = true
        return true
      }
    }
    return false
  }

  /** 恢复指定批次并立即尝试派发。 */
  resumeBatch(batchId: string): boolean {
    for (const ctx of this.contexts) {
      if (ctx.id === batchId) {
        ctx.paused = false
        this.pump()
        return true
      }
    }
    return false
  }

  /** 暂停全部批量上下文（单文件任务不受影响）；返回暂停的批次数。 */
  pauseAllBatches(): number {
    let count = 0
    for (const ctx of this.contexts) {
      if (!ctx.wantCues && !ctx.paused) {
        ctx.paused = true
        count += 1
      }
    }
    return count
  }

  /** 恢复全部批量上下文；返回恢复的批次数。 */
  resumeAllBatches(): number {
    let count = 0
    for (const ctx of this.contexts) {
      if (!ctx.wantCues && ctx.paused) {
        ctx.paused = false
        count += 1
      }
    }
    if (count > 0) this.pump()
    return count
  }

  /** 退出收口：清空排队、abort 运行中，最多等 5s。 */
  async cancelAll(reason: string): Promise<void> {
    const contexts = [...this.contexts]
    for (const ctx of contexts) {
      ctx.canceled = true
      ctx.cancelReason = reason
      ctx.scanController?.abort()
    }

    const queued = [...this.high, ...this.normal]
    this.high = []
    this.normal = []
    for (const entry of queued) this.markSkipped(entry, reason)

    for (const entry of this.runningEntries) entry.controller?.abort()

    if (contexts.length === 0) return
    await Promise.race([
      Promise.allSettled(contexts.map((ctx) => ctx.promise)),
      this.sleep(5000)
    ])
  }

  private runSingle(
    options: TranslateRunOptions,
    appConfig: AppConfig,
    target: string
  ): Promise<TranslateRunResult> {
    if (this.queueDepth() >= this.maxQueue) {
      return Promise.resolve({ ok: false, error: '翻译队列已满，请稍后再试。' })
    }
    const ctx = this.createContext(appConfig, target, true, options.src || '')
    const entry: QueueEntry = {
      id: this.nextId('T'),
      src: (options.src || '').trim(),
      origin: 'single',
      options: options.options || {},
      out: options.out,
      wantCues: true,
      index: 0,
      state: 'queued',
      batch: ctx,
      chunkPct: 0,
      startedAt: 0,
      ownsKey: false,
      ready: true,
      attempt: 0,
      pendingRetry: false
    }
    ctx.totalFiles = 1
    ctx.items = [null]
    ctx.runnable = 1
    ctx.pending = 1

    const key = canonicalKey(entry.src)
    if (this.keys.has(key)) {
      this.markSkipped(entry, '该字幕已在翻译队列中')
      return ctx.promise
    }

    this.keys.add(key)
    entry.ownsKey = true
    this.high.push(entry)
    this.pump()
    return ctx.promise
  }

  private runBatch(
    options: TranslateRunOptions,
    appConfig: AppConfig,
    target: string,
    paths: string[]
  ): Promise<TranslateRunResult> {
    const ctx = this.createContext(appConfig, target, false, paths[0] || '')
    this.setupChain = this.setupChain
      .then(() => this.setupBatch(ctx, options, paths))
      .catch((error) => {
        this.failContext(ctx, `扫描字幕失败：${errorText(error)}`)
      })
    return ctx.promise
  }

  private async setupBatch(
    ctx: BatchContext,
    options: TranslateRunOptions,
    paths: string[]
  ): Promise<void> {
    if (ctx.canceled) {
      this.finishContext(ctx)
      return
    }

    const scanController = new AbortController()
    ctx.scanController = scanController
    const scan = await collectSubtitleSources({
      paths,
      target: ctx.target,
      recursive: options.recursive !== false,
      maxFiles: this.maxFiles,
      maxDepth: this.maxDepth,
      signal: scanController.signal
    })
    ctx.scanController = undefined

    ctx.ignored = scan.ignored
    for (const warning of scan.warnings) this.log(`[批次 ${ctx.id}] ${warning}`, 'warn')

    if (ctx.canceled) {
      this.finishContext(ctx)
      return
    }
    if (scan.error) {
      this.failContext(ctx, scan.error)
      return
    }
    if (scan.truncated) {
      this.failContext(ctx, `单次最多 ${this.maxFiles} 个字幕，请缩小文件夹或分批拖入。`)
      return
    }

    const skipped = scan.skipped
    const total = skipped.length + scan.files.length
    if (total === 0) {
      this.failContext(ctx, '没有找到可翻译的 .srt 文件。')
      return
    }
    if (this.queueDepth() + scan.files.length > this.maxQueue) {
      this.failContext(ctx, `翻译队列已满（上限 ${this.maxQueue} 个），请稍后再试。`)
      return
    }

    ctx.totalFiles = total
    ctx.items = new Array(total).fill(null)
    let index = 0
    for (const item of skipped) {
      ctx.items[index] = {
        src: item.path,
        ok: false,
        total: 0,
        errors: 0,
        skipped: true,
        reason: item.reason
      }
      index += 1
      ctx.skipped += 1
    }

    let enqueued = 0
    for (const item of scan.files) {
      const key = canonicalKey(item.src)
      if (this.keys.has(key)) {
        ctx.items[index] = {
          src: item.src,
          ok: false,
          total: 0,
          errors: 0,
          skipped: true,
          reason: '已在队列中'
        }
        index += 1
        ctx.skipped += 1
        continue
      }
      this.keys.add(key)
      const entry: QueueEntry = {
        id: this.nextId('B'),
        src: item.src,
        origin: item.origin,
        options: options.options || {},
        wantCues: false,
        index,
        state: 'queued',
        batch: ctx,
        chunkPct: 0,
        startedAt: 0,
        ownsKey: true,
        ready: true,
        attempt: 0,
        pendingRetry: false
      }
      index += 1
      enqueued += 1
      this.normal.push(entry)
    }

    ctx.runnable = enqueued
    ctx.pending = enqueued
    if (enqueued === 0) {
      this.finishContext(ctx)
      return
    }

    this.log(
      `[批次 ${ctx.id}] 发现 ${total} 个字幕（跳过 ${ctx.skipped} 个，待翻译 ${enqueued} 个` +
        `${ctx.ignored ? `，忽略 ${ctx.ignored} 个非字幕/目录` : ''}），并发 ${this.concurrency}，目标 ${ctx.target}`,
      'info'
    )
    this.emitProgress(ctx, true)
    this.pump()
  }

  private createContext(
    appConfig: AppConfig,
    target: string,
    wantCues: boolean,
    representativeSrc: string
  ): BatchContext {
    let resolveResult!: (result: TranslateRunResult) => void
    const promise = new Promise<TranslateRunResult>((resolve) => {
      resolveResult = resolve
    })
    const startedAt = this.now()
    const ctx: BatchContext = {
      id: `B${(this.batchSeq += 1)}`,
      appConfig,
      target,
      wantCues,
      totalFiles: 0,
      runnable: 0,
      pending: 0,
      completed: 0,
      skipped: 0,
      ignored: 0,
      succeeded: 0,
      failed: 0,
      totalCues: 0,
      failedCues: 0,
      items: [],
      representativeSrc,
      consecutiveEngineErrors: 0,
      canceled: false,
      paused: false,
      startedAt,
      lastProgressAt: 0,
      lastPct: -1,
      activeSrc: '',
      activeChunkPct: 0,
      promise,
      resolve: resolveResult,
      resolved: false
    }
    this.contexts.add(ctx)
    return ctx
  }

  private pump(): void {
    while (this.running < this.concurrency) {
      const entry = this.takeNext()
      if (!entry) break
      if (entry.batch.canceled) {
        this.markSkipped(entry, entry.batch.cancelReason || '已取消')
        continue
      }
      entry.state = 'running'
      entry.startedAt = this.now()
      this.running += 1
      this.runningEntries.add(entry)
      void this.runEntry(entry)
    }
  }

  private takeNext(): QueueEntry | undefined {
    // 1) 单文件任务（high）：按 FIFO 取第一个就绪的；退避等待中的跳过。
    for (let i = 0; i < this.high.length; i += 1) {
      const entry = this.high[i]
      if (entry.state !== 'queued' || entry.batch.paused || !entry.ready) continue
      this.high.splice(i, 1)
      return entry
    }
    // 2) 批量任务（normal）：同一批次同时只跑 1 个，且只取该批次队首；
    //    队首在退避等待 / 批次暂停 / 已有运行中文件时整批跳过，让其他批次并行。
    const busy = new Set<BatchContext>()
    for (const running of this.runningEntries) busy.add(running.batch)
    const blocked = new Set<BatchContext>()
    for (let i = 0; i < this.normal.length; i += 1) {
      const entry = this.normal[i]
      if (entry.state !== 'queued') continue
      if (blocked.has(entry.batch)) continue
      if (entry.batch.paused || busy.has(entry.batch)) {
        blocked.add(entry.batch)
        continue
      }
      // 到达该批次在队列里的第一条待派发文件；未就绪则整批等待，保序。
      if (!entry.ready) {
        blocked.add(entry.batch)
        continue
      }
      this.normal.splice(i, 1)
      return entry
    }
    return undefined
  }

  private async runEntry(entry: QueueEntry): Promise<void> {
    const ctx = entry.batch
    entry.pendingRetry = false
    entry.ready = true
    const controller = new AbortController()
    entry.controller = controller

    if (!ctx.wantCues) {
      this.log(
        `[批次 ${ctx.id} · ${Math.min(ctx.completed + 1, ctx.runnable)}/${ctx.runnable}] 开始 ${basename(entry.src)}` +
          (entry.attempt > 0 ? `（第 ${entry.attempt}/${this.maxRetries} 次重试）` : ''),
        'info'
      )
    }
    ctx.activeSrc = entry.src
    ctx.activeChunkPct = 0
    this.emitProgress(ctx, true)

    let result: TranslateRunResult
    try {
      result = await this.runner(
        { src: entry.src, out: entry.out, options: entry.options },
        {
          onLog: (scope, text, level) => this.handleAdapterLog(entry, scope, text, level),
          onProgress: (_scope, _label, pct) => this.handleAdapterProgress(entry, pct),
          getConfig: () => ctx.appConfig,
          signal: controller.signal,
          translateRpm: this.slotRpm,
          translateMaxRetries: this.maxRetries
        }
      )
    } catch (error) {
      result = controller.signal.aborted
        ? { ok: false, error: '已取消', errorCode: 'canceled' }
        : { ok: false, error: `翻译调用失败：${errorText(error)}`, errorCode: 'internal' }
    }

    try {
      if (controller.signal.aborted) {
        this.settleEntry(entry, {
          ...result,
          ok: false,
          error: result.error || '已取消',
          errorCode: result.errorCode || 'canceled'
        })
        return
      }
      if (this.shouldRetryEntry(entry, result)) {
        this.scheduleRetry(entry, result)
        return
      }
      this.settleEntry(entry, result)
    } finally {
      this.running -= 1
      this.runningEntries.delete(entry)
      if (!entry.pendingRetry && entry.ownsKey) {
        this.keys.delete(canonicalKey(entry.src))
        entry.ownsKey = false
      }
      if (!entry.pendingRetry && this.gapMs > 0 && (this.high.length > 0 || this.normal.length > 0)) {
        await this.sleep(this.gapMs)
      }
      this.pump()
    }
  }

  /** 任务级重试判定：仅可重试且无产物的整单失败，且未取消/未超过重试上限。 */
  private shouldRetryEntry(entry: QueueEntry, result: TranslateRunResult): boolean {
    if (entry.attempt >= this.maxRetries) return false
    if (entry.controller?.signal.aborted || entry.batch.canceled) return false
    if (result.ok === true) return false
    const hasPartial =
      result.partialOutput === true || Boolean(result.out)
    if (hasPartial) return false
    const code = (result.errorCode || '').toLowerCase()
    if (
      code === 'internal' ||
      code === 'timeout' ||
      code === 'engine-unavailable' ||
      code === 'rate-limited' ||
      code === 'network-error'
    ) {
      return true
    }
    const text = (result.error || '').toLowerCase()
    const retryableText =
      /spawn|启动失败|timeout|超时|429|rate[ -]?limit|too many requests|限流|econn|连接|network|socket|http 5\d\d|5\d\d /.test(
        text
      )
    if (code === 'engine-error' || code === '') return retryableText
    return false
  }

  /** 安排一次退避重试：释放并发槽、保留队列原位置，等待结束后原子就绪并唤醒派发。 */
  private scheduleRetry(entry: QueueEntry, result: TranslateRunResult): void {
    entry.attempt += 1
    const delay = this.retryDelayMs(entry.attempt)
    entry.pendingRetry = true
    entry.ready = false
    entry.state = 'queued'
    entry.controller = undefined
    if (entry.wantCues || entry.origin === 'single') {
      this.high.push(entry)
    } else {
      // 插回同批次下一条待派发文件之前，保持批内原顺序（重试成功前不跑后续文件）。
      const at = this.normal.findIndex((other) => other.batch === entry.batch)
      if (at >= 0) this.normal.splice(at, 0, entry)
      else this.normal.push(entry)
    }
    this.log(
      `[重试] ${entry.id} 第 ${entry.attempt}/${this.maxRetries} 次重试，${delay}ms 后重新排队：` +
        `${basename(entry.src)} — ${result.error || result.errorCode || '未知错误'}`,
      'warn'
    )
    void this.sleep(delay).then(() => {
      if (entry.state !== 'queued') return
      entry.pendingRetry = false
      entry.ready = true
      this.pump()
    })
  }

  private retryDelayMs(attempt: number): number {
    const ceiling = Math.min(8000, 1000 * 2 ** Math.max(0, attempt - 1))
    const jitter = Math.max(0, Math.min(1, this.random()))
    return Math.round(ceiling * (0.5 + 0.5 * jitter))
  }

  private settleEntry(entry: QueueEntry, result: TranslateRunResult): void {
    const ctx = entry.batch
    if (entry.state === 'done' || entry.state === 'failed' || entry.state === 'skipped') return

    const ok = result.ok === true
    entry.state = ok ? 'done' : 'failed'
    ctx.pending = Math.max(0, ctx.pending - 1)
    ctx.completed += 1
    if (ok) {
      ctx.succeeded += 1
      if (ctx.wantCues && entry.wantCues) ctx.representativeCues = result.cues
    } else {
      ctx.failed += 1
    }
    ctx.totalCues += result.total ?? 0
    ctx.failedCues += result.errors ?? 0
    ctx.activeChunkPct = 0
    ctx.items[entry.index] = {
      src: entry.src,
      out: result.out,
      ok,
      total: result.total ?? 0,
      errors: result.errors ?? 0,
      ...(result.error ? { error: result.error } : {}),
      ...(result.errorCode ? { errorCode: result.errorCode } : {})
    }

    if (!ctx.wantCues) {
      if (ok) {
        if (ctx.totalFiles <= 50 || entry.index % 10 === 0) {
          this.log(
            `[批次 ${ctx.id} · ${Math.min(ctx.completed, ctx.runnable)}/${ctx.runnable}] 完成 → ${
              result.out ? basename(result.out) : basename(entry.src)
            }`,
            'dim'
          )
        }
      } else {
        this.log(
          `[批次 ${ctx.id} · ${Math.min(ctx.completed, ctx.runnable)}/${ctx.runnable}] 失败${
            result.errorCode ? `（${result.errorCode}）` : ''
          }：${basename(entry.src)} — ${result.error || '未知错误'}`,
          'warn'
        )
      }
    }

    if (!ok && result.errorCode && ENGINE_ERROR_CODES.has(result.errorCode)) {
      ctx.consecutiveEngineErrors += 1
      if (ctx.consecutiveEngineErrors >= 3 && !ctx.circuitReason) {
        const remaining = this.countQueued(ctx)
        ctx.circuitReason = `翻译引擎连续失败 3 次，已停止剩余 ${remaining} 个任务；请检查引擎设置后重试。`
        this.log(`[批次 ${ctx.id}] ${ctx.circuitReason}`, 'err')
        this.dropQueuedFor(ctx)
      }
    } else if (ok) {
      ctx.consecutiveEngineErrors = 0
    } else {
      ctx.consecutiveEngineErrors = 0
    }

    this.emitProgress(ctx, true)
    if (ctx.pending === 0) this.finishContext(ctx)
  }

  private markSkipped(entry: QueueEntry, reason: string): void {
    if (entry.state !== 'queued') return
    const ctx = entry.batch
    entry.state = 'skipped'
    ctx.pending = Math.max(0, ctx.pending - 1)
    ctx.skipped += 1
    ctx.runnable = Math.max(0, ctx.runnable - 1)
    ctx.items[entry.index] = {
      src: entry.src,
      ok: false,
      total: 0,
      errors: 0,
      skipped: true,
      reason
    }
    if (entry.ownsKey) {
      this.keys.delete(canonicalKey(entry.src))
      entry.ownsKey = false
    }
    this.emitProgress(ctx, true)
    if (ctx.pending === 0) this.finishContext(ctx)
  }

  private dropQueuedFor(ctx: BatchContext): void {
    const drop = (queue: QueueEntry[]): QueueEntry[] => {
      const keep: QueueEntry[] = []
      for (const entry of queue) {
        if (entry.batch === ctx) this.markSkipped(entry, ctx.circuitReason || '引擎连续失败')
        else keep.push(entry)
      }
      return keep
    }
    this.high = drop(this.high)
    this.normal = drop(this.normal)
  }

  private countQueued(ctx: BatchContext): number {
    return this.high.filter((entry) => entry.batch === ctx).length +
      this.normal.filter((entry) => entry.batch === ctx).length
  }

  private queueDepth(): number {
    return this.running + this.high.length + this.normal.length
  }

  private failContext(ctx: BatchContext, error: string): void {
    ctx.fatalError = error
    const drop = (queue: QueueEntry[]): QueueEntry[] => {
      const keep: QueueEntry[] = []
      for (const entry of queue) {
        if (entry.batch === ctx) this.markSkipped(entry, error)
        else keep.push(entry)
      }
      return keep
    }
    this.high = drop(this.high)
    this.normal = drop(this.normal)
    if (ctx.pending === 0) this.finishContext(ctx)
  }

  private finishContext(ctx: BatchContext): void {
    if (ctx.resolved) return
    ctx.resolved = true
    this.contexts.delete(ctx)

    if (ctx.wantCues) {
      ctx.resolve(this.toRunResult(ctx))
      return
    }

    const result = this.toRunResult(ctx)
    const failedItems = ctx.items.filter(
      (item): item is TranslateBatchItemResult => item !== null && !item.ok && !item.skipped && Boolean(item.error)
    )
    this.log(
      `[批次 ${ctx.id}] 完成：成功 ${ctx.succeeded} / 失败 ${ctx.failed} / 跳过 ${ctx.skipped}` +
        `${ctx.ignored ? ` / 忽略 ${ctx.ignored}` : ''}；共 ${ctx.totalCues} 条，未译出 ${ctx.failedCues} 条；耗时 ${formatDuration(
          (this.now() - ctx.startedAt) / 1000
        )}`,
      result.ok ? 'ok' : 'warn'
    )
    for (const item of failedItems.slice(0, 10)) {
      this.log(`[批次 ${ctx.id}] 失败：${basename(item.src)} — ${item.error}`, 'warn')
    }
    if (failedItems.length > 10) {
      this.log(`[批次 ${ctx.id}] …另有 ${failedItems.length - 10} 个失败项`, 'warn')
    }
    if (ctx.circuitReason) this.log(`[批次 ${ctx.id}] ${ctx.circuitReason}`, 'err')
    if (ctx.canceled) this.log(`[批次 ${ctx.id}] 已取消：${ctx.cancelReason || '应用退出'}`, 'warn')
    if (ctx.fatalError) this.log(`[批次 ${ctx.id}] ${ctx.fatalError}`, 'err')

    this.onProgress?.('translate', `批量结束 ${ctx.succeeded}/${ctx.totalFiles}`, 100)
    ctx.resolve(result)
  }

  private toRunResult(ctx: BatchContext): TranslateRunResult {
    const items = ctx.items.filter((item): item is TranslateBatchItemResult => item !== null)

    if (ctx.wantCues) {
      const item = items[0]
      return {
        ok: item?.ok === true,
        ...(item?.ok ? {} : { error: item?.reason || item?.error || ctx.fatalError || ctx.cancelReason || '翻译失败' }),
        ...(item?.errorCode ? { errorCode: item.errorCode } : {}),
        ...(item?.out ? { out: item.out } : {}),
        errors: item?.errors ?? 0,
        total: item?.total ?? 0,
        cues: ctx.representativeCues
      }
    }

    const firstOutput = items.find((item) => item.ok && item.out)?.out
    const firstError = items.find((item) => !item.ok && !item.skipped && item.error)?.error
    const skippedItems = items.filter((item) => item.skipped)
    const firstSkipReason = skippedItems[0]?.reason
    const allSkipped = ctx.totalFiles > 0 && ctx.skipped === ctx.totalFiles
    const allExisting =
      skippedItems.length > 0 &&
      skippedItems.every((item) => (item.reason || '').startsWith('已有译文'))
    const allQueued =
      skippedItems.length > 0 &&
      skippedItems.every((item) => (item.reason || '').startsWith('已在队列'))
    const error =
      ctx.fatalError ||
      ctx.circuitReason ||
      (ctx.canceled ? (ctx.cancelReason || '已取消') : undefined) ||
      (ctx.failed > 0
        ? `批量完成：成功 ${ctx.succeeded} / 失败 ${ctx.failed}${firstError ? `（首个错误：${firstError}）` : ''}`
        : allSkipped
          ? allExisting
            ? `全部已有译文，已跳过 ${ctx.skipped} 个`
            : allQueued
              ? `已在翻译队列中，跳过 ${ctx.skipped} 个`
              : `没有可翻译的 .srt：${firstSkipReason || `已跳过 ${ctx.skipped} 个`}`
          : undefined)

    return {
      ok: ctx.failed === 0 && !ctx.circuitReason && !ctx.canceled && !ctx.fatalError,
      ...(error ? { error } : {}),
      ...(firstOutput ? { out: firstOutput } : {}),
      total: ctx.totalCues,
      errors: ctx.failedCues,
      batch: {
        totalFiles: ctx.totalFiles,
        succeeded: ctx.succeeded,
        failed: ctx.failed,
        skipped: ctx.skipped,
        ignored: ctx.ignored,
        totalCues: ctx.totalCues,
        failedCues: ctx.failedCues,
        seconds: Math.max(0, Math.round((this.now() - ctx.startedAt) / 1000)),
        items
      }
    }
  }

  private handleAdapterLog(entry: QueueEntry, scope: LogScope, text: string, level: LogLevel): void {
    const chunk = CHUNK_DONE_RE.exec(text.trim())
    if (chunk) {
      const current = Number(chunk[1])
      const total = Number(chunk[2])
      if (Number.isFinite(current) && Number.isFinite(total) && total > 0) {
        entry.chunkPct = Math.max(0, Math.min(99, Math.round((current / total) * 100)))
        entry.batch.activeChunkPct = entry.chunkPct
        this.emitProgress(entry.batch)
      }
      return
    }

    if (entry.batch.wantCues) {
      this.onLog?.(scope, text, level)
      return
    }
    if (level === 'warn' || level === 'err') {
      this.log(`[批次 ${entry.batch.id}] ${text}`, level)
      return
    }
    if (entry.batch.totalFiles <= 20) {
      this.log(`[批次 ${entry.batch.id} · ${Math.min(entry.batch.completed + 1, entry.batch.runnable)}/${entry.batch.runnable}] ${text}`, level)
    }
  }

  private handleAdapterProgress(entry: QueueEntry, pct: number): void {
    entry.chunkPct = Math.max(0, Math.min(99, Math.round(pct)))
    entry.batch.activeChunkPct = entry.chunkPct
    this.emitProgress(entry.batch)
  }

  private emitProgress(ctx: BatchContext, force = false): void {
    if (!this.onProgress) return
    const now = this.now()
    const runnable = Math.max(1, ctx.runnable)
    const pct = Math.max(0, Math.min(99, Math.floor(((ctx.completed + ctx.activeChunkPct / 100) / runnable) * 100)))
    if (!force && now - ctx.lastProgressAt < 250) return
    if (!force && pct === ctx.lastPct) return
    ctx.lastProgressAt = now
    ctx.lastPct = pct
    const current = ctx.activeSrc ? basename(ctx.activeSrc) : '准备中'
    const label = ctx.wantCues
      ? `翻译 · ${current}`
      : `批量 ${Math.min(ctx.completed + 1, runnable)}/${runnable} · ${pct}% · ${current}`
    this.onProgress('translate', label, pct)
  }

  private log(text: string, level: LogLevel): void {
    this.onLog?.('translate', text, level)
  }

  private nextId(prefix: string): string {
    this.seq += 1
    return `${prefix}${this.seq}`
  }
}
