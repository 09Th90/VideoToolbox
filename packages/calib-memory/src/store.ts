// @version 4.22.5

import fs from 'node:fs'
import path from 'node:path'

export type MemoryLayer = 'L0' | 'L1' | 'L2' | 'L3' | 'L4'

export interface MemoryRecord<T = unknown> {
  key: string
  layer: MemoryLayer
  subtitleId: string
  /** v3 谱系身份：跨轮（一校产物是新 subtitleId）仍属同一 lineage。旧记录可缺省。 */
  lineageId?: string
  runId?: string
  chunkId?: string
  cueKey?: string
  /** v3 cue 锚（时间轴锚定）；与 cueKey 双键并存。 */
  cueAnchor?: string
  textHash?: string
  payload: T
  createdAt: string
}

export interface MemoryQuery {
  layer?: MemoryLayer
  subtitleId?: string
  lineageId?: string
  runId?: string
  chunkId?: string
  cueKey?: string
  cueAnchor?: string
}

/**
 * 分层记忆存储：L0 源 cue / L1 run / L2 chunk 提议 / L3 已提交变更 / L4 全局学习。
 * 记录键包含 subtitleId + runId + chunkId + cueKey，天然按 run 隔离。
 */
export class CalibMemoryStore {
  private readonly records = new Map<string, MemoryRecord>()

  write<T>(record: Omit<MemoryRecord<T>, 'createdAt'> & { createdAt?: string }): MemoryRecord<T> {
    const full: MemoryRecord<T> = { ...record, createdAt: record.createdAt ?? new Date().toISOString() }
    this.records.set(full.key, full as MemoryRecord)
    return full
  }

  get<T = unknown>(key: string): MemoryRecord<T> | undefined {
    return this.records.get(key) as MemoryRecord<T> | undefined
  }

  query<T = unknown>(query: MemoryQuery = {}): Array<MemoryRecord<T>> {
    return [...this.records.values()].filter((record) => {
      if (query.layer && record.layer !== query.layer) return false
      if (query.subtitleId && record.subtitleId !== query.subtitleId) return false
      if (query.lineageId && record.lineageId !== query.lineageId) return false
      if (query.runId && record.runId !== query.runId) return false
      if (query.chunkId && record.chunkId !== query.chunkId) return false
      if (query.cueKey && record.cueKey !== query.cueKey) return false
      if (query.cueAnchor && record.cueAnchor !== query.cueAnchor) return false
      return true
    }) as Array<MemoryRecord<T>>
  }

  layers(): Record<MemoryLayer, number> {
    const counts: Record<MemoryLayer, number> = { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0 }
    for (const record of this.records.values()) counts[record.layer] += 1
    return counts
  }

  save(filePath: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const lines = [...this.records.values()].map((record) => JSON.stringify(record))
    fs.writeFileSync(filePath, `${lines.join('\n')}${lines.length ? '\n' : ''}`, 'utf8')
  }

  load(filePath: string): void {
    if (!fs.existsSync(filePath)) return
    for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      const record = JSON.parse(line) as MemoryRecord
      this.records.set(record.key, record)
    }
  }
}
