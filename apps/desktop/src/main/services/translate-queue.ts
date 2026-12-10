// @version 4.22.5

/**
 * 字幕翻译队列：单例 FIFO，所有 translate:run 都从这里走。
 *
 * 设计要点：
 * - 默认并发 1：同一时刻只有一个 Python 进程，内部再用 threads 并行；
 * - 单文件走 high 队列，批量走 normal 队列，避免大批次堵住交互；
 * - 批量扫描串行（setupChain），保证多批同时拖入时按拖入顺序入队；
 * - 去重键 = 绝对路径（Windows 小写），排队/运行中的文件不会重复入队；
 * - 单文件失败继续、连续引擎错误熔断、退出可取消；
 * - 进度/日志复用 translate scope，不新增 IPC 通道。
 */
import path from 'node:path'

import type {
  AppConfig,
  CueDto,
  LogLevel,
  LogScope,
  TranslateBatchItemResult,
  TranslateConfig,
  TranslateRunOptions,
  TranslateRunResult
} from '../../shared/types'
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
  private readonly concurrency: number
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
    this.concurrency = clampInt(env.VT_TRANSLATE_BATCH_CONCURRENCY, 1, 1, 4)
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
      ownsKey: false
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
        ownsKey: true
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
    return this.high.shift() ?? this.normal.shift()
  }

  private async runEntry(entry: QueueEntry): Promise<void> {
    const ctx = entry.batch
    entry.controller = new AbortController()

    if (!ctx.wantCues) {
      this.log(
        `[批次 ${ctx.id} · ${Math.min(ctx.completed + 1, ctx.runnable)}/${ctx.runnable}] 开始 ${basename(entry.src)}`,
        'info'
      )
    }
    ctx.activeSrc = entry.src
    ctx.activeChunkPct = 0
    this.emitProgress(ctx, true)

    try {
      const result = await this.runner(
        { src: entry.src, out: entry.out, options: entry.options },
        {
          onLog: (scope, text, level) => this.handleAdapterLog(entry, scope, text, level),
          onProgress: (_scope, _label, pct) => this.handleAdapterProgress(entry, pct),
          getConfig: () => ctx.appConfig,
          signal: entry.controller.signal
        }
      )
      if (entry.controller.signal.aborted) {
        this.settleEntry(entry, {
          ...result,
          ok: false,
          error: result.error || '已取消',
          errorCode: result.errorCode || 'canceled'
        })
      } else {
        this.settleEntry(entry, result)
      }
    } catch (error) {
      this.settleEntry(entry, { ok: false, error: `翻译调用失败：${errorText(error)}` })
    } finally {
      this.running -= 1
      this.runningEntries.delete(entry)
      if (entry.ownsKey) {
        this.keys.delete(canonicalKey(entry.src))
        entry.ownsKey = false
      }
      if (this.gapMs > 0 && (this.high.length > 0 || this.normal.length > 0)) {
        await this.sleep(this.gapMs)
      }
      this.pump()
    }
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
