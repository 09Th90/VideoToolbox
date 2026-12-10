// @version 4.22.5

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AgentEvent, AgentEventType } from './types.js'

export interface EventInput {
  runId: string
  type: AgentEventType
  data?: unknown
  ts?: string
}

/**
 * 事件存储：JSONL 是事实源，SQLite 是可重建索引。
 *
 * - `append` 先追加 JSONL（fsync 由操作系统保证），再写索引；
 * - 索引损坏可 `rebuildIndex()` 从 JSONL 全量重建；
 * - `seq` 按 run 从 1 递增，进程重启后由 JSONL 恢复最大值。
 */
export class EventStore {
  private readonly jsonlPath: string
  private readonly dbPath: string
  private db: DatabaseSync
  private readonly lastSeq = new Map<string, number>()

  constructor(basePath: string) {
    const resolved = path.resolve(basePath)
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    this.jsonlPath = resolved.endsWith('.jsonl') ? resolved : `${resolved}.jsonl`
    this.dbPath = this.jsonlPath.replace(/\.jsonl$/, '.sqlite')
    fs.mkdirSync(path.dirname(this.jsonlPath), { recursive: true })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        ts TEXT NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      )
    `)
    this.loadSequences()
  }

  private loadSequences(): void {
    if (!fs.existsSync(this.jsonlPath)) return
    for (const line of fs.readFileSync(this.jsonlPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line) as AgentEvent
        if (!event.runId || typeof event.seq !== 'number') continue
        this.lastSeq.set(event.runId, Math.max(this.lastSeq.get(event.runId) ?? 0, event.seq))
      } catch {
        /* 坏行由 rebuildIndex 报告，append 不因历史坏行中断 */
      }
    }
  }

  append(input: EventInput): AgentEvent {
    const seq = (this.lastSeq.get(input.runId) ?? 0) + 1
    const event: AgentEvent = {
      runId: input.runId,
      seq,
      ts: input.ts ?? new Date().toISOString(),
      type: input.type,
      ...(input.data === undefined ? {} : { data: input.data })
    }
    fs.appendFileSync(this.jsonlPath, `${JSON.stringify(event)}\n`, 'utf8')
    this.db
      .prepare('INSERT OR REPLACE INTO events (run_id, seq, type, ts, json) VALUES (?, ?, ?, ?, ?)')
      .run(event.runId, event.seq, event.type, event.ts, JSON.stringify(event))
    this.lastSeq.set(input.runId, seq)
    return event
  }

  list(runId: string): AgentEvent[] {
    const rows = this.db
      .prepare('SELECT json FROM events WHERE run_id = ? ORDER BY seq ASC')
      .all(runId) as Array<{ json: string }>
    return rows.map((row) => JSON.parse(row.json) as AgentEvent)
  }

  /** 从 JSONL 重建索引；返回事件数与坏行数。 */
  rebuildIndex(): { events: number; badLines: number } {
    this.db.exec('DELETE FROM events')
    this.lastSeq.clear()
    if (!fs.existsSync(this.jsonlPath)) return { events: 0, badLines: 0 }
    let events = 0
    let badLines = 0
    const insert = this.db.prepare(
      'INSERT OR REPLACE INTO events (run_id, seq, type, ts, json) VALUES (?, ?, ?, ?, ?)'
    )
    for (const line of fs.readFileSync(this.jsonlPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line) as AgentEvent
        if (!event.runId || typeof event.seq !== 'number' || !event.type) throw new Error('shape')
        insert.run(event.runId, event.seq, event.type, event.ts, JSON.stringify(event))
        this.lastSeq.set(event.runId, Math.max(this.lastSeq.get(event.runId) ?? 0, event.seq))
        events += 1
      } catch {
        badLines += 1
      }
    }
    return { events, badLines }
  }

  close(): void {
    this.db.close()
  }
}
