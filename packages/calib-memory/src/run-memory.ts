import { chunkBindingKey, cueKey, sha256Hex, stableSubtitleId, textHash } from './identity'
import { CalibMemoryStore, type MemoryRecord } from './store'

export interface RunIdentity {
  subtitleId: string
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
}

export interface CommitChange {
  cueIndex: number
  text: string
}

export interface PreviousChange {
  cueKey: string
  cueIndex: number
  text: string
  textHash: string
  runId: string
  chunkId: string
}

export interface RejectedPreviousChange {
  cueKey: string
  reason: 'PREV_CHANGE_CONFLICT'
  expectedText: string
  proposedText: string
}

export interface ContextPackage {
  subtitleId: string
  runId: string
  parentRunId?: string
  sourceCues: SourceCue[]
  chunks: ChunkBinding[]
  previousChanges: PreviousChange[]
  runDigest: string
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
      runId: this.identity.runId,
      payload: { ...this.identity, startedAt: new Date().toISOString() }
    })
  }

  recordSourceCues(cues: SourceCue[]): void {
    for (const cue of cues) {
      const key = cueKey(this.identity.subtitleId, cue.cueIndex, cue.text)
      this.store.write({
        key: `L0:${this.identity.subtitleId}:${key}`,
        layer: 'L0',
        subtitleId: this.identity.subtitleId,
        cueKey: key,
        textHash: textHash(cue.text),
        payload: { ...cue, cueKey: key }
      })
    }
  }

  recordChunk(chunk: Omit<ChunkBinding, 'cueKeys'> & { cues: Array<{ cueIndex: number; text: string }> }): ChunkBinding {
    const cueKeys: Record<number, string> = {}
    for (const cue of chunk.cues) {
      cueKeys[cue.cueIndex] = cueKey(this.identity.subtitleId, cue.cueIndex, cue.text)
    }
    const binding: ChunkBinding = {
      chunkId: chunk.chunkId,
      textHash: chunk.textHash,
      startIndex: chunk.startIndex,
      endIndex: chunk.endIndex,
      cueKeys
    }
    this.bindings.set(bindingKey(this.identity.runId, chunk.chunkId), binding)
    this.store.write({
      key: `L2:${this.identity.subtitleId}:${this.identity.runId}:${chunk.chunkId}`,
      layer: 'L2',
      subtitleId: this.identity.subtitleId,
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
      this.store.write({
        key: `L3:${this.identity.subtitleId}:${this.identity.runId}:${input.chunkId}:${key}`,
        layer: 'L3',
        subtitleId: this.identity.subtitleId,
        runId: this.identity.runId,
        chunkId: input.chunkId,
        cueKey: key,
        textHash: textHash(change.text),
        payload: { cueIndex: change.cueIndex, text: change.text }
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
      cueIndex: record.payload.cueIndex,
      text: record.payload.text,
      textHash: record.textHash ?? textHash(record.payload.text),
      runId: record.runId!,
      chunkId: record.chunkId!
    }))
  }

  /** 多轮提案不得覆盖/回退已采纳文本；相同文本视为无操作。 */
  filterPreviousChanges(changes: Array<{ cueKey: string; text: string }>): {
    allowed: Array<{ cueKey: string; text: string }>
    rejected: RejectedPreviousChange[]
  } {
    const previous = new Map(this.previousChanges(changes.map((change) => change.cueKey)).map((item) => [item.cueKey, item]))
    const allowed: Array<{ cueKey: string; text: string }> = []
    const rejected: RejectedPreviousChange[] = []
    for (const change of changes) {
      const prior = previous.get(change.cueKey)
      if (prior && prior.text !== change.text) {
        rejected.push({
          cueKey: change.cueKey,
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

  runDigest(): string {
    const records = this.store
      .query({ subtitleId: this.identity.subtitleId, runId: this.identity.runId })
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((record) => ({ key: record.key, layer: record.layer, textHash: record.textHash, payload: record.payload }))
    return sha256Hex(JSON.stringify(records))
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
      runId: this.identity.runId,
      parentRunId: this.identity.parentRunId,
      sourceCues,
      chunks,
      previousChanges: this.previousChanges(),
      runDigest: this.runDigest()
    }
  }
}
