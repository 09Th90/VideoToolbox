
import { chunkBindingKey, cueAnchor, cueKey, parseTiming, sha256Hex, stableSubtitleId, textHash } from './identity.js'
import { emptyDigest, handoffDigest, type SemanticDigest } from './digest.js'
import { CalibMemoryStore, type MemoryRecord } from './store.js'

export interface RunIdentity {
  subtitleId: string
  /** v3 谱系：跨轮稳定（一校产物 subtitleId 变化但 lineageId 不变）。缺省走旧键语义。 */
  lineageId?: string
  runId: string
  parentRunId?: string
  sourceSha256: string
  mode: string
}

export interface SourceCue {
  cueIndex: number
  timing: string
  text: string
}

export interface ChunkBinding {
  chunkId: string
  textHash: string
  startIndex: number
  endIndex: number
  cueKeys: Record<number, string>
  /** v3：cueIndex → cueAnchor（时间轴锚定）。旧记录/无 timing 输入时缺省。 */
  cueAnchors?: Record<number, string>
}

export interface CommitChange {
  cueIndex: number
  text: string
}

export interface PreviousChange {
  cueKey: string
  cueAnchor?: string
  cueIndex: number
  text: string
  textHash: string
  runId: string
  chunkId: string
}

export interface RejectedPreviousChange {
  cueIndex: number
  cueKey: string
  reason: 'PREV_CHANGE_CONFLICT'
  expectedText: string
  proposedText: string
}

export interface ContextPackage {
  subtitleId: string
  lineageId?: string
  runId: string
  parentRunId?: string
  sourceCues: SourceCue[]
  chunks: ChunkBinding[]
  previousChanges: PreviousChange[]
  runDigest: string
  /** v3 W6：语义滚动 digest（L3 剧情层）。 */
  semanticDigest: SemanticDigest
}

export class MemoryScopeError extends Error {
  readonly code = 'SCOPE_MISMATCH'
  constructor(message: string) {
    super(message)
    this.name = 'MemoryScopeError'
  }
}

export class StaleContextError extends Error {
  readonly code = 'STALE_CONTEXT'
  constructor(message: string) {
    super(message)
    this.name = 'StaleContextError'
  }
}

export class UnknownChunkError extends Error {
  readonly code = 'UNKNOWN_CHUNK'
  constructor(message: string) {
    super(message)
    this.name = 'UnknownChunkError'
  }
}

function bindingKey(runId: string, chunkId: string): string {
  return chunkBindingKey(runId, chunkId)
}

export class CalibRunMemory {
  readonly identity: RunIdentity
  private readonly bindings = new Map<string, ChunkBinding>()

  constructor(
    private readonly store: CalibMemoryStore,
    identity: Omit<RunIdentity, 'subtitleId'> & { subtitleId?: string }
  ) {
    this.identity = {
      ...identity,
      subtitleId: identity.subtitleId ?? stableSubtitleId(identity.sourceSha256, identity.mode)
    }
  }

  begin(): void {
    this.store.write({
      key: `L1:${this.identity.subtitleId}:${this.identity.runId}`,
      layer: 'L1',
      subtitleId: this.identity.subtitleId,
      ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
      runId: this.identity.runId,
      payload: { ...this.identity, startedAt: new Date().toISOString() }
    })
  }

  recordSourceCues(cues: SourceCue[]): void {
    for (const cue of cues) {
      const key = cueKey(this.identity.subtitleId, cue.cueIndex, cue.text)
      const timing = parseTiming(cue.timing)
      const anchor =
        this.identity.lineageId && timing
          ? cueAnchor(this.identity.lineageId, cue.cueIndex, timing.start, timing.end)
          : undefined
      this.store.write({
        key: `L0:${this.identity.subtitleId}:${key}`,
        layer: 'L0',
        subtitleId: this.identity.subtitleId,
        ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
        cueKey: key,
        ...(anchor ? { cueAnchor: anchor } : {}),
        textHash: textHash(cue.text),
        payload: { ...cue, cueKey: key, ...(anchor ? { cueAnchor: anchor } : {}) }
      })
    }
  }

  recordChunk(
    chunk: Omit<ChunkBinding, 'cueKeys' | 'cueAnchors'> & {
      cues: Array<{ cueIndex: number; text: string; timing?: string }>
    }
  ): ChunkBinding {
    const cueKeys: Record<number, string> = {}
    const cueAnchors: Record<number, string> = {}
    for (const cue of chunk.cues) {
      cueKeys[cue.cueIndex] = cueKey(this.identity.subtitleId, cue.cueIndex, cue.text)
      const timing = cue.timing ? parseTiming(cue.timing) : undefined
      if (this.identity.lineageId && timing) {
        cueAnchors[cue.cueIndex] = cueAnchor(this.identity.lineageId, cue.cueIndex, timing.start, timing.end)
      }
    }
    const binding: ChunkBinding = {
      chunkId: chunk.chunkId,
      textHash: chunk.textHash,
      startIndex: chunk.startIndex,
      endIndex: chunk.endIndex,
      cueKeys,
      ...(Object.keys(cueAnchors).length ? { cueAnchors } : {})
    }
    this.bindings.set(bindingKey(this.identity.runId, chunk.chunkId), binding)
    this.store.write({
      key: `L2:${this.identity.subtitleId}:${this.identity.runId}:${chunk.chunkId}`,
      layer: 'L2',
      subtitleId: this.identity.subtitleId,
      ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
      runId: this.identity.runId,
      chunkId: chunk.chunkId,
      textHash: chunk.textHash,
      payload: binding
    })
    return binding
  }

  recordProposal(chunkId: string, round: number, changes: CommitChange[]): void {
    this.store.write({
      key: `L2:${this.identity.subtitleId}:${this.identity.runId}:${chunkId}:proposal:${round}:${sha256Hex(JSON.stringify(changes)).slice(0, 12)}`,
      layer: 'L2',
      subtitleId: this.identity.subtitleId,
      ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
      runId: this.identity.runId,
      chunkId,
      payload: { round, changes }
    })
  }

  assertCommit(input: { subtitleId: string; runId: string; chunkId: string; textHash: string }): ChunkBinding {
    if (input.subtitleId !== this.identity.subtitleId || input.runId !== this.identity.runId) {
      throw new MemoryScopeError(`提交作用域不匹配：${input.subtitleId}/${input.runId}`)
    }
    const binding = this.bindings.get(bindingKey(input.runId, input.chunkId))
    if (!binding) throw new UnknownChunkError(`未知 chunk：${input.runId}/${input.chunkId}`)
    if (binding.textHash !== input.textHash) {
      throw new StaleContextError(`旧 text_hash：${input.chunkId} 期望 ${binding.textHash}，收到 ${input.textHash}`)
    }
    return binding
  }

  recordCommit(input: { chunkId: string; textHash: string; changes: CommitChange[] }): number {
    const binding = this.assertCommit({ ...this.identity, ...input })
    let written = 0
    for (const change of input.changes) {
      const key = binding.cueKeys[change.cueIndex]
      if (!key) throw new StaleContextError(`cue ${change.cueIndex} 不属于 ${input.chunkId}`)
      const anchor = binding.cueAnchors?.[change.cueIndex]
      this.store.write({
        key: `L3:${this.identity.subtitleId}:${this.identity.runId}:${input.chunkId}:${key}`,
        layer: 'L3',
        subtitleId: this.identity.subtitleId,
        ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
        runId: this.identity.runId,
        chunkId: input.chunkId,
        cueKey: key,
        ...(anchor ? { cueAnchor: anchor } : {}),
        textHash: textHash(change.text),
        payload: { cueIndex: change.cueIndex, text: change.text, ...(anchor ? { cueAnchor: anchor } : {}) }
      })
      written += 1
    }
    return written
  }

  /** 同一字幕历史 run 的已采纳变更；按 cueKey 取最新一条。 */
  previousChanges(cueKeys?: string[]): PreviousChange[] {
    const wanted = cueKeys ? new Set(cueKeys) : undefined
    const records = this.store
      .query<{ cueIndex: number; text: string }>({ layer: 'L3', subtitleId: this.identity.subtitleId })
      .filter((record) => record.runId !== this.identity.runId && record.cueKey && (!wanted || wanted.has(record.cueKey)))
    const latest = new Map<string, MemoryRecord<{ cueIndex: number; text: string }>>()
    for (const record of records) {
      const previous = latest.get(record.cueKey!)
      if (!previous || record.createdAt >= previous.createdAt) latest.set(record.cueKey!, record)
    }
    return [...latest.values()].map((record) => ({
      cueKey: record.cueKey!,
      ...(record.cueAnchor ? { cueAnchor: record.cueAnchor } : {}),
      cueIndex: record.payload.cueIndex,
      text: record.payload.text,
      textHash: record.textHash ?? textHash(record.payload.text),
      runId: record.runId!,
      chunkId: record.chunkId!
    }))
  }

  /**
   * v3 跨轮采纳查询：按 lineageId + cueAnchor 匹配。一校产物的 subtitleId 已变、
   * 旧 cueKey 含文本哈希会断裂；时间轴锚跨轮稳定，二校防回退一律走这里。
   */
  previousChangesByAnchor(cueAnchors?: string[]): PreviousChange[] {
    if (!this.identity.lineageId) return []
    const wanted = cueAnchors ? new Set(cueAnchors) : undefined
    const records = this.store
      .query<{ cueIndex: number; text: string }>({ layer: 'L3', lineageId: this.identity.lineageId })
      .filter(
        (record) =>
          record.runId !== this.identity.runId &&
          record.cueAnchor &&
          (!wanted || wanted.has(record.cueAnchor))
      )
    const latest = new Map<string, MemoryRecord<{ cueIndex: number; text: string }>>()
    for (const record of records) {
      const anchor = record.cueAnchor as string
      const previous = latest.get(anchor)
      if (!previous || record.createdAt >= previous.createdAt) latest.set(anchor, record)
    }
    return [...latest.values()].map((record) => ({
      cueKey: record.cueKey ?? '',
      cueAnchor: record.cueAnchor,
      cueIndex: record.payload.cueIndex,
      text: record.payload.text,
      textHash: record.textHash ?? textHash(record.payload.text),
      runId: record.runId ?? '',
      chunkId: record.chunkId ?? ''
    }))
  }

  /**
   * 多轮提案不得覆盖/回退已采纳文本；相同文本视为无操作。
   * 传入 baselineByCueIndex 时，仅当历史采纳文本与当前基线一致才视为有效定稿：
   * 谱系记忆里可能残留旧一校尝试/被取代 run 的 L3 记录，那些文本不在当前基线中，
   * 不能拿来拒绝二校对基线的正常修正。
   */
  filterPreviousChanges(
    changes: Array<{ cueIndex?: number; cueKey?: string; cueAnchor?: string; text: string }>,
    baselineByCueIndex?: Map<number, string>
  ): {
    allowed: Array<{ cueIndex?: number; cueKey?: string; cueAnchor?: string; text: string }>
    rejected: RejectedPreviousChange[]
  } {
    // 只有续跑（parentRunId 存在）才受历史定稿约束；全新一轮校准允许重新翻译。
    if (!this.identity.parentRunId) return { allowed: changes, rejected: [] }
    const anchorWanted = changes.map((change) => change.cueAnchor).filter((value): value is string => Boolean(value))
    const byAnchor = new Map(
      this.previousChangesByAnchor(anchorWanted.length ? anchorWanted : undefined)
        .filter((item) => item.cueAnchor)
        .map((item) => [item.cueAnchor as string, item])
    )
    const keyWanted = changes.map((change) => change.cueKey).filter((value): value is string => Boolean(value))
    const byKey = new Map(
      this.previousChanges(keyWanted.length ? keyWanted : undefined).map((item) => [item.cueKey, item])
    )
    const allowed: Array<{ cueIndex?: number; cueKey?: string; cueAnchor?: string; text: string }> = []
    const rejected: RejectedPreviousChange[] = []
    for (const change of changes) {
      const prior =
        (change.cueAnchor ? byAnchor.get(change.cueAnchor) : undefined) ??
        (change.cueKey ? byKey.get(change.cueKey) : undefined)
      const baseline =
        change.cueIndex !== undefined && baselineByCueIndex ? baselineByCueIndex.get(change.cueIndex) : undefined
      const staleMemory = prior !== undefined && baseline !== undefined && baseline !== prior.text
      if (prior && !staleMemory && prior.text !== change.text) {
        rejected.push({
          cueIndex: change.cueIndex ?? prior.cueIndex,
          cueKey: change.cueKey ?? prior.cueKey,
          reason: 'PREV_CHANGE_CONFLICT',
          expectedText: prior.text,
          proposedText: change.text
        })
      } else {
        allowed.push(change)
      }
    }
    return { allowed, rejected }
  }

  /** 本 run 已采纳改动（cueIndex 升序）；W8 轮尾沉淀用。 */
  committedChanges(): CommitChange[] {
    return this.store
      .query<{ cueIndex: number; text: string }>({
        layer: 'L3',
        subtitleId: this.identity.subtitleId,
        runId: this.identity.runId
      })
      .filter((record) => record.chunkId && !record.key.endsWith(':digest'))
      .sort((a, b) => a.payload.cueIndex - b.payload.cueIndex)
      .map((record) => ({ cueIndex: record.payload.cueIndex, text: record.payload.text }))
  }

  /** v3 W8.1：沉淀游标（lineage 优先）；-1 表示从未沉淀。 */
  kbCursor(): number {
    const scope = this.identity.lineageId
      ? { layer: 'L3' as const, lineageId: this.identity.lineageId }
      : { layer: 'L3' as const, subtitleId: this.identity.subtitleId }
    const record = this.store.query<{ cursor: number }>(scope).filter((item) => item.key.endsWith(':kb-cursor')).pop()
    return record?.payload.cursor ?? -1
  }

  recordKbCursor(cursor: number): void {
    const owner = this.identity.lineageId ?? this.identity.subtitleId
    this.store.write({
      key: `L3:${owner}:kb-cursor`,
      layer: 'L3',
      subtitleId: this.identity.subtitleId,
      ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
      runId: this.identity.runId,
      payload: { cursor }
    })
  }

  /** v3 W8.1：谱系级 KB 候选台账（只产出、不入库）；无记录返回空。 */
  kbCandidates(): Array<Record<string, unknown>> {
    const scope = this.identity.lineageId
      ? { layer: 'L3' as const, lineageId: this.identity.lineageId }
      : { layer: 'L3' as const, subtitleId: this.identity.subtitleId }
    const record = this.store
      .query<{ candidates: Array<Record<string, unknown>> }>(scope)
      .filter((item) => item.key.endsWith(':kb-candidates'))
      .pop()
    return record?.payload.candidates ?? []
  }

  recordKbCandidates(candidates: Array<Record<string, unknown>>): void {
    const owner = this.identity.lineageId ?? this.identity.subtitleId
    this.store.write({
      key: `L3:${owner}:kb-candidates`,
      layer: 'L3',
      subtitleId: this.identity.subtitleId,
      ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
      runId: this.identity.runId,
      payload: { candidates }
    })
  }

  runDigest(): string {
    const records = this.store
      .query({ subtitleId: this.identity.subtitleId, runId: this.identity.runId })
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((record) => ({ key: record.key, layer: record.layer, textHash: record.textHash, payload: record.payload }))
    return sha256Hex(JSON.stringify(records))
  }

  // ---------- v3 W6：语义滚动 digest ----------

  recordDigest(digest: SemanticDigest): void {
    this.store.write({
      key: `L3:${this.identity.subtitleId}:${this.identity.runId}:digest`,
      layer: 'L3',
      subtitleId: this.identity.subtitleId,
      ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
      runId: this.identity.runId,
      payload: digest
    })
  }

  /** 本 run 最新语义 digest；无记录时返回空 digest。 */
  semanticDigest(): SemanticDigest {
    const records = this.store.query<SemanticDigest>({
      layer: 'L3',
      subtitleId: this.identity.subtitleId,
      runId: this.identity.runId
    })
    const latest = records.filter((record) => record.key.endsWith(':digest')).pop()
    return latest?.payload ?? emptyDigest()
  }

  /** 跨轮交接：同 lineage 上一 run 的 digest（R2/SUMMARY 起点注入）。 */
  lineageDigest(target: 'R2' | 'SUMMARY'): SemanticDigest | undefined {
    if (!this.identity.lineageId) return undefined
    const records = this.store.query<SemanticDigest>({ layer: 'L3', lineageId: this.identity.lineageId })
    const latest = records
      .filter((record) => record.key.endsWith(':digest') && record.runId !== this.identity.runId)
      .pop()
    return latest ? handoffDigest(latest.payload, target) : undefined
  }

  contextPackage(): ContextPackage {
    const sourceCues = this.store
      .query<SourceCue & { cueKey: string }>({ layer: 'L0', subtitleId: this.identity.subtitleId })
      .sort((a, b) => a.payload.cueIndex - b.payload.cueIndex)
      .map((record) => record.payload)
    const chunks = this.store
      .query<ChunkBinding>({ layer: 'L2', subtitleId: this.identity.subtitleId, runId: this.identity.runId })
      .filter((record) => !record.key.includes(':proposal:'))
      .sort((a, b) => a.payload.startIndex - b.payload.startIndex)
      .map((record) => record.payload)
    return {
      subtitleId: this.identity.subtitleId,
      ...(this.identity.lineageId ? { lineageId: this.identity.lineageId } : {}),
      runId: this.identity.runId,
      parentRunId: this.identity.parentRunId,
      sourceCues,
      chunks,
      previousChanges: this.identity.lineageId
        ? this.previousChangesByAnchor()
        : this.previousChanges(),
      runDigest: this.runDigest(),
      semanticDigest: this.semanticDigest()
    }
  }
}
