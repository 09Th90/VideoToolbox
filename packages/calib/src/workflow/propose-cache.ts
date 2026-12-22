
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ProposeInput, ProposedChange } from './proposer.js'

/**
 * 块级结果缓存（v4.26 优化 · 文档 §4.5）。
 *
 * 未变更且上下文（词表 / 规则 / 官方参考 / 前序改动 / digest）完全一致的块，
 * 再次提议（崩溃续跑、跳过块重试、同一工作目录重跑）直接命中哈希缓存跳过 LLM。
 *
 * 安全边界：
 * - 只缓存 round=0、无反馈的首次提议；被校验拒绝的缓存条目会被显式删除后重提；
 * - 模型 / 提示词变化通过 salt 隔离（默认读 VT_CALIB_CACHE_SALT 或 VT_CALIB_MODEL_LABEL）；
 * - 缓存命中结果仍要经过权威引擎 validate + commit，不绕过任何不变量校验；
 * - 缓存文件损坏/不可写时静默降级为未命中，不影响校准主流程。
 */

export const PROPOSE_CACHE_VERSION = 2
export const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_MAX_CACHE_ENTRIES = 2000
export const DEFAULT_FLUSH_DELAY_MS = 300
/** 攒够这么多条脏数据就不等去抖计时器，立即落盘。 */
const IMMEDIATE_FLUSH_DIRTY_COUNT = 20

interface CacheEntry {
  changes: ProposedChange[]
  savedAt: number
}

interface CacheFile {
  version: number
  entries: Record<string, CacheEntry>
}

export interface ProposeCacheOptions {
  /** 模型 / 提示词版本等隔离盐值。 */
  salt?: string
  ttlMs?: number
  maxEntries?: number
  /** 测试注入时钟。 */
  now?: () => number
  /**
   * 落盘去抖延迟（毫秒）。默认 300；`0` 表示每次 set/delete 同步直写（旧行为）。
   * 进程结束处必须调用 `close()` / `flush()` 兜底，避免尾部条目只留在内存。
   */
  flushDelayMs?: number
}

function stable(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => stable(item))
  const record = value as Record<string, unknown>
  return Object.keys(record)
    .sort()
    .map((key) => [key, stable(record[key])] as const)
    .filter(([, item]) => item !== undefined)
    .reduce<Record<string, unknown>>((acc, [key, item]) => {
      acc[key] = item
      return acc
    }, {})
}

/** 稳定缓存键：块文本 + 词表/规则 + 官方参考 + digest + 前序改动 + 片源线索 + 盐值。 */
export function proposeCacheKey(input: ProposeInput, salt = ''): string {
  const chunk = input.chunk
  const payload = {
    v: PROPOSE_CACHE_VERSION,
    salt,
    mode: input.mode,
    calibRound: input.calibRound ?? 1,
    round: input.round,
    sourceName: input.sourceName ?? '',
    resumeFrom: input.resumeFrom ?? '',
    engine: chunk.engine ?? 'legacy',
    style: chunk.style ?? '',
    styleEffective: chunk.styleEffective ?? '',
    cues: chunk.cues.map((cue) => [cue.cueIndex, cue.timing, cue.lines]),
    glossary: chunk.glossary ?? [],
    rulesText: chunk.rulesText ?? '',
    prevChanges: (chunk.prevChanges ?? []).map((item) => [item.cueIndex, item.text]),
    official: (input.official ?? []).map((item) => [item.cueIndex, item.text]),
    previousChanges: [...(input.previousChanges ?? [])]
      .map((item) => [item.cueKey, item.cueIndex, item.text, item.textHash])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || Number(a[1]) - Number(b[1])),
    digest: input.digest ?? null,
    feedback: input.feedback ?? [],
    // 2026-12-22：全文前缀与全局证据表会改变提示词输入，纳入键避免跨形态误复用。
    prefixHash: input.fullContext?.prefixHash ?? '',
    globalEvidenceHash: input.globalEvidenceText
      ? createHash('sha256').update(input.globalEvidenceText).digest('hex').slice(0, 16)
      : ''
  }
  return createHash('sha256').update(JSON.stringify(stable(payload))).digest('hex')
}

export class ProposeCache {
  private readonly entries = new Map<string, CacheEntry>()
  private readonly salt: string
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly now: () => number
  private readonly flushDelayMs: number
  private loaded = false
  private dirty = false
  private dirtyCount = 0
  private flushTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly filePath: string,
    options: ProposeCacheOptions = {}
  ) {
    this.salt = options.salt ?? ''
    this.ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES)
    this.now = options.now ?? (() => Date.now())
    this.flushDelayMs = Math.max(0, options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS)
  }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    if (!fs.existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<CacheFile>
      if (parsed.version !== PROPOSE_CACHE_VERSION || !parsed.entries || typeof parsed.entries !== 'object') return
      for (const [key, entry] of Object.entries(parsed.entries)) {
        if (!entry || !Array.isArray(entry.changes) || typeof entry.savedAt !== 'number') continue
        const changes = entry.changes.filter(
          (item) =>
            item &&
            typeof item.cueIndex === 'number' &&
            Number.isInteger(item.cueIndex) &&
            typeof item.text === 'string'
        )
        if (changes.length !== entry.changes.length) continue
        this.entries.set(key, { changes, savedAt: entry.savedAt })
      }
    } catch {
      // 损坏缓存直接忽视，按未命中处理。
      this.entries.clear()
    }
  }

  keyFor(input: ProposeInput): string {
    return proposeCacheKey(input, this.salt)
  }

  get(key: string): ProposedChange[] | undefined {
    this.load()
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (this.now() - entry.savedAt > this.ttlMs) {
      this.entries.delete(key)
      this.markDirty()
      return undefined
    }
    // 真正的 LRU：命中即刷新 Map 插入顺序（仅内存重排，不触发落盘）。
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.changes.map((item) => ({ ...item }))
  }

  set(key: string, changes: readonly ProposedChange[]): void {
    this.load()
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.delete(key)
    this.entries.set(key, {
      changes: changes.map((item) => ({ cueIndex: item.cueIndex, text: item.text })),
      savedAt: this.now()
    })
    this.markDirty()
  }

  delete(key: string): boolean {
    this.load()
    const removed = this.entries.delete(key)
    if (removed) this.markDirty()
    return removed
  }

  /** 立即落盘（清掉去抖计时器；无脏数据时为空操作）。 */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (!this.dirty) return
    this.dirty = false
    this.dirtyCount = 0
    this.persist()
  }

  /** 进程结束 / 作业收尾调用：落盘并清计时器。 */
  close(): void {
    this.flush()
  }

  private markDirty(): void {
    this.dirty = true
    this.dirtyCount += 1
    if (this.flushDelayMs <= 0 || this.dirtyCount >= IMMEDIATE_FLUSH_DIRTY_COUNT) {
      this.flush()
      return
    }
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, this.flushDelayMs)
    this.flushTimer.unref?.()
  }

  size(): number {
    this.load()
    return this.entries.size
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      const payload: CacheFile = {
        version: PROPOSE_CACHE_VERSION,
        entries: Object.fromEntries(this.entries)
      }
      const tmp = `${this.filePath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(payload)}\n`, 'utf8')
      fs.renameSync(tmp, this.filePath)
    } catch {
      // 缓存写失败不影响主流程。
    }
  }
}