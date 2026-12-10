// @version 4.22.5

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cueAnchor } from '@vt/calib-memory'
import { lineageId, PLANNER_MAJOR } from './identity.js'
import {
  RegistryError,
  type Artifact,
  type ArtifactRole,
  type CueStructure,
  type Lineage,
  type LineageState,
  type PresetSnapshot,
  type RegistryEvent,
  type Reservation,
  type ResolveInput,
  type ResolveResult,
  type RoundKind,
  type RoundRecord
} from './types.js'

/** 手改判定：时间轴结构完全一致且文本差异不超过该比例，才挂为 human_edited 分支。 */
export const HUMAN_EDIT_MAX_DIFF = 0.5

const ROUND_ORDER: RoundKind[] = ['R1', 'R2', 'SUMMARY']
const STATE_RANK: Record<LineageState, number> = { NEW: 0, R1_DONE: 1, R2_DONE: 2, COMPLETE: 3 }

/** 分布式 Omit：保留判别联合的各自字段（普通 Omit 会把联合塌缩成公共字段）。 */
type EventInput = RegistryEvent extends infer T ? (T extends RegistryEvent ? Omit<T, 'seq' | 'ts'> : never) : never

function now(): string {
  return new Date().toISOString()
}

function structureEqual(a: CueStructure[], b: CueStructure[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].cueIndex !== b[i].cueIndex || a[i].start !== b[i].start || a[i].end !== b[i].end) return false
  }
  return true
}

function textDiffRatio(ledger: CueStructure[], cues: CueStructure[]): number {
  if (!ledger.length) return 1
  let diff = 0
  for (let i = 0; i < ledger.length; i += 1) {
    if (ledger[i].textHash !== cues[i].textHash) diff += 1
  }
  return diff / ledger.length
}

/**
 * 字幕谱系登记簿（v3 W1）。
 *
 * - JSONL 事件是事实源，SQLite 是可重建索引（与 agent-core EventStore 同构）；
 * - 一 lineage 同时只允许一个在途 run（互斥）；手改登记递增 revision，
 *   轮次 start 做竞态围栏（reservation.revision 必须等于当前 revision）；
 * - 重启后 running 轮不自动复活：markInterruptedOnRecovery() 显式标记 interrupted，
 *   由用户确认后续跑（dsh goal-round-driver 纪律）。
 */
export class CalibRegistry {
  private readonly jsonlPath: string
  private readonly db: DatabaseSync
  private seq = 0

  private readonly lineages = new Map<string, Lineage>()
  private readonly artifacts = new Map<string, Artifact>()
  private readonly rounds = new Map<string, RoundRecord>()
  private readonly ledgers = new Map<string, CueStructure[]>()
  private readonly humanEdited = new Map<string, Set<string>>()
  private readonly active = new Map<string, string>()

  constructor(basePath: string) {
    const resolved = path.resolve(basePath)
    this.jsonlPath = resolved.endsWith('.jsonl') ? resolved : `${resolved}.jsonl`
    fs.mkdirSync(path.dirname(this.jsonlPath), { recursive: true })
    this.db = new DatabaseSync(this.jsonlPath.replace(/\.jsonl$/, '.sqlite'))
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY,
        ts TEXT NOT NULL,
        type TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lineages (
        id TEXT PRIMARY KEY,
        anchor_sha256 TEXT NOT NULL,
        mode TEXT NOT NULL,
        planner_major TEXT NOT NULL,
        state TEXT NOT NULL,
        revision INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS artifacts (
        sha256 TEXT PRIMARY KEY,
        lineage_id TEXT NOT NULL,
        role TEXT NOT NULL,
        path TEXT,
        produced_by_run TEXT,
        registered_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rounds (
        reservation_id TEXT PRIMARY KEY,
        lineage_id TEXT NOT NULL,
        round TEXT NOT NULL,
        status TEXT NOT NULL,
        run_id TEXT,
        revision INTEGER NOT NULL,
        forced INTEGER NOT NULL,
        preset_json TEXT,
        out_sha256 TEXT,
        out_path TEXT,
        blocker_code TEXT,
        reserved_at TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT
      );
      CREATE TABLE IF NOT EXISTS cue_ledger (
        lineage_id TEXT NOT NULL,
        cue_index INTEGER NOT NULL,
        start TEXT NOT NULL,
        end TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        human_edited INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (lineage_id, cue_index)
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_lineage ON artifacts(lineage_id);
      CREATE INDEX IF NOT EXISTS idx_rounds_lineage ON rounds(lineage_id);
    `)
    this.replay()
    this.syncStateTables()
  }

  // ---------- 查询 ----------

  getLineage(id: string): Lineage | undefined {
    return this.lineages.get(id)
  }

  getArtifact(sha256: string): Artifact | undefined {
    return this.artifacts.get(sha256)
  }

  listLineages(): Lineage[] {
    return [...this.lineages.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  roundsOf(lineageId: string): RoundRecord[] {
    return [...this.rounds.values()]
      .filter((round) => round.lineageId === lineageId)
      .sort((a, b) => a.reservedAt.localeCompare(b.reservedAt))
  }

  activeRun(lineageId: string): string | undefined {
    return this.active.get(lineageId)
  }

  cueLedger(lineageId: string): CueStructure[] {
    return this.ledgers.get(lineageId) ?? []
  }

  humanEditedAnchors(lineageId: string): string[] {
    return [...(this.humanEdited.get(lineageId) ?? [])]
  }

  nextPending(lineageId: string): RoundKind | 'NONE' {
    const done = new Set(
      this.roundsOf(lineageId)
        .filter((round) => round.status === 'done')
        .map((round) => round.round)
    )
    for (const round of ROUND_ORDER) {
      if (!done.has(round)) return round
    }
    return 'NONE'
  }

  // ---------- 谱系与工件 ----------

  createLineage(anchorSha256: string, mode: string, plannerMajor: string = PLANNER_MAJOR): Lineage {
    const id = lineageId(anchorSha256, mode, plannerMajor)
    const existing = this.lineages.get(id)
    if (existing) return existing
    const lineage: Lineage = {
      id,
      anchorSha256,
      mode,
      plannerMajor,
      state: 'NEW',
      revision: 0,
      createdAt: now(),
      updatedAt: now()
    }
    this.append({ type: 'lineage/created', lineage })
    return lineage
  }

  registerArtifact(input: {
    sha256: string
    lineageId: string
    role: ArtifactRole
    path?: string
    producedByRun?: string
  }): Artifact {
    const existing = this.artifacts.get(input.sha256)
    if (existing) return existing
    if (!this.lineages.has(input.lineageId)) {
      throw new RegistryError('UNKNOWN_LINEAGE', `未知谱系：${input.lineageId}`)
    }
    const artifact: Artifact = { ...input, registeredAt: now() }
    this.append({ type: 'artifact/registered', artifact })
    if (input.role === 'human_edited') {
      const lineage = this.lineages.get(input.lineageId) as Lineage
      this.append({
        type: 'lineage/revision',
        lineageId: input.lineageId,
        revision: lineage.revision + 1,
        reason: 'human_edited'
      })
    }
    return artifact
  }

  recordCueLedger(lineageId: string, cues: CueStructure[], humanEditedAnchors?: string[]): void {
    if (!this.lineages.has(lineageId)) throw new RegistryError('UNKNOWN_LINEAGE', `未知谱系：${lineageId}`)
    this.append({ type: 'cue/ledger', lineageId, cues, ...(humanEditedAnchors ? { humanEditedAnchors } : {}) })
  }

  // ---------- 放入文件解析 ----------

  resolve(input: ResolveInput): ResolveResult {
    const known = this.artifacts.get(input.sha256)
    if (known) {
      const lineage = this.lineages.get(known.lineageId) as Lineage
      return {
        kind: 'known',
        lineage,
        artifact: known,
        next: this.nextPending(lineage.id),
        rounds: this.roundsOf(lineage.id)
      }
    }

    if (input.cues?.length) {
      for (const lineage of this.lineages.values()) {
        if (lineage.mode !== input.mode) continue
        const ledger = this.ledgers.get(lineage.id)
        if (!ledger?.length) continue
        if (!structureEqual(ledger, input.cues)) continue
        if (textDiffRatio(ledger, input.cues) > HUMAN_EDIT_MAX_DIFF) continue
        const artifact = this.registerArtifact({
          sha256: input.sha256,
          lineageId: lineage.id,
          role: 'human_edited',
          path: input.path
        })
        const changed = input.cues
          .filter((cue, i) => ledger[i].textHash !== cue.textHash)
          .map((cue) => cueAnchor(lineage.id, cue.cueIndex, cue.start, cue.end))
        this.recordCueLedger(lineage.id, input.cues, changed)
        return {
          kind: 'human-edited',
          lineage: this.lineages.get(lineage.id) as Lineage,
          artifact,
          next: this.nextPending(lineage.id),
          rounds: this.roundsOf(lineage.id)
        }
      }
    }

    const lineage = this.createLineage(input.sha256, input.mode, input.plannerMajor)
    if (input.cues?.length) this.recordCueLedger(lineage.id, input.cues)
    const artifact = this.registerArtifact({
      sha256: input.sha256,
      lineageId: lineage.id,
      role: 'source',
      path: input.path
    })
    return { kind: 'new', lineage, artifact, next: 'R1', rounds: this.roundsOf(lineage.id) }
  }

  // ---------- 轮次生命周期 ----------

  reserve(lineageId: string, round: RoundKind, opts: { forced?: boolean } = {}): Reservation {
    const lineage = this.lineages.get(lineageId)
    if (!lineage) throw new RegistryError('UNKNOWN_LINEAGE', `未知谱系：${lineageId}`)
    if (this.active.has(lineageId)) {
      throw new RegistryError('LINEAGE_BUSY', `谱系 ${lineageId} 已有在途 run：${this.active.get(lineageId)}`)
    }
    const forced = opts.forced === true
    if (!forced && this.nextPending(lineageId) !== round) {
      throw new RegistryError('ROUND_NOT_PENDING', `轮次 ${round} 不是谱系 ${lineageId} 的下一待办轮`)
    }
    const reservation: Reservation = {
      id: crypto.randomUUID(),
      lineageId,
      round,
      revision: lineage.revision,
      forced,
      createdAt: now()
    }
    this.append({ type: 'round/reserved', reservation })
    return reservation
  }

  start(reservationId: string, runId: string, preset: PresetSnapshot): RoundRecord {
    const record = this.rounds.get(reservationId)
    if (!record) throw new RegistryError('UNKNOWN_RESERVATION', `未知预约：${reservationId}`)
    if (record.status !== 'reserved') {
      throw new RegistryError('INVALID_TRANSITION', `预约 ${reservationId} 状态 ${record.status}，不可 start`)
    }
    const lineage = this.lineages.get(record.lineageId) as Lineage
    if (record.revision !== lineage.revision) {
      throw new RegistryError('REVISION_FENCE', `谱系修订已变化：预约 rev${record.revision}，当前 rev${lineage.revision}`)
    }
    if (this.active.has(record.lineageId)) {
      throw new RegistryError('LINEAGE_BUSY', `谱系 ${record.lineageId} 已有在途 run`)
    }
    this.append({ type: 'round/started', lineageId: record.lineageId, reservationId, runId, preset })
    return this.rounds.get(reservationId) as RoundRecord
  }

  settle(
    runId: string,
    result: { outSha256?: string; outPath?: string }
  ): RoundRecord {
    const record = this.runningByRun(runId)
    const artifactRole: ArtifactRole | undefined =
      record.round === 'R1' ? 'r1_out' : record.round === 'R2' ? 'r2_out' : record.round === 'SUMMARY' ? 'summary' : undefined
    this.append({
      type: 'round/settled',
      lineageId: record.lineageId,
      reservationId: record.reservationId,
      runId,
      ...(result.outSha256 ? { outSha256: result.outSha256 } : {}),
      ...(result.outPath ? { outPath: result.outPath } : {}),
      ...(artifactRole ? { artifactRole } : {})
    })
    if (artifactRole && result.outSha256) {
      this.registerArtifact({
        sha256: result.outSha256,
        lineageId: record.lineageId,
        role: artifactRole,
        path: result.outPath,
        producedByRun: runId
      })
    }
    this.advanceState(record.lineageId)
    return this.rounds.get(record.reservationId) as RoundRecord
  }

  fail(runId: string, blockerCode?: string): RoundRecord {
    return this.endRunning(runId, 'failed', blockerCode)
  }

  cancel(runId: string): RoundRecord {
    return this.endRunning(runId, 'cancelled')
  }

  interrupt(runId: string): RoundRecord {
    return this.endRunning(runId, 'interrupted')
  }

  /** 重启恢复：所有 running 轮标 interrupted，不自动复活；返回标记数。 */
  markInterruptedOnRecovery(): number {
    let count = 0
    for (const record of [...this.rounds.values()]) {
      if (record.status === 'running' && record.runId) {
        this.endRunning(record.runId, 'interrupted', 'HOST_RESTART')
        count += 1
      }
    }
    return count
  }

  /** 持久化检查点：排队下一轮之前调用（WAL checkpoint；JSONL 已 appendFileSync 落盘）。 */
  flush(): void {
    this.db.exec('PRAGMA wal_checkpoint(FULL)')
  }

  rebuildIndex(): { events: number; badLines: number } {
    this.db.exec('DELETE FROM events')
    this.resetState()
    const result = this.replay()
    this.syncStateTables()
    return result
  }

  close(): void {
    this.db.close()
  }

  // ---------- 内部 ----------

  private runningByRun(runId: string): RoundRecord {
    const record = [...this.rounds.values()].find((item) => item.runId === runId && item.status === 'running')
    if (!record) throw new RegistryError('UNKNOWN_RUN', `无在途 run：${runId}`)
    return record
  }

  private endRunning(runId: string, status: 'failed' | 'cancelled' | 'interrupted', blockerCode?: string): RoundRecord {
    const record = this.runningByRun(runId)
    this.append({
      type: 'round/ended',
      lineageId: record.lineageId,
      reservationId: record.reservationId,
      runId,
      status,
      ...(blockerCode ? { blockerCode } : {})
    })
    return this.rounds.get(record.reservationId) as RoundRecord
  }

  private advanceState(lineageId: string): void {
    const done = new Set(
      this.roundsOf(lineageId)
        .filter((round) => round.status === 'done')
        .map((round) => round.round)
    )
    let state: LineageState = 'NEW'
    if (done.has('R1')) state = 'R1_DONE'
    if (done.has('R1') && done.has('R2')) state = 'R2_DONE'
    if (done.has('R1') && done.has('R2') && done.has('SUMMARY')) state = 'COMPLETE'
    const lineage = this.lineages.get(lineageId) as Lineage
    if (STATE_RANK[state] > STATE_RANK[lineage.state]) {
      this.append({ type: 'lineage/state', lineageId, state })
    }
  }

  private append(event: EventInput): RegistryEvent {
    const full = { ...event, seq: this.seq + 1, ts: now() } as RegistryEvent
    fs.appendFileSync(this.jsonlPath, `${JSON.stringify(full)}\n`, 'utf8')
    this.db
      .prepare('INSERT OR REPLACE INTO events (seq, ts, type, json) VALUES (?, ?, ?, ?)')
      .run(full.seq, full.ts, full.type, JSON.stringify(full))
    this.seq = full.seq
    this.apply(full)
    this.syncEventRow(full)
    return full
  }

  private resetState(): void {
    this.seq = 0
    this.lineages.clear()
    this.artifacts.clear()
    this.rounds.clear()
    this.ledgers.clear()
    this.humanEdited.clear()
    this.active.clear()
  }

  private replay(): { events: number; badLines: number } {
    this.resetState()
    if (!fs.existsSync(this.jsonlPath)) return { events: 0, badLines: 0 }
    let events = 0
    let badLines = 0
    for (const line of fs.readFileSync(this.jsonlPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line) as RegistryEvent
        if (typeof event.seq !== 'number' || !event.type) throw new Error('shape')
        this.seq = Math.max(this.seq, event.seq)
        this.apply(event)
        events += 1
      } catch {
        badLines += 1
      }
    }
    return { events, badLines }
  }

  private apply(event: RegistryEvent): void {
    switch (event.type) {
      case 'lineage/created':
        this.lineages.set(event.lineage.id, event.lineage)
        break
      case 'artifact/registered':
        this.artifacts.set(event.artifact.sha256, event.artifact)
        break
      case 'lineage/revision': {
        const lineage = this.lineages.get(event.lineageId)
        if (lineage) {
          lineage.revision = event.revision
          lineage.updatedAt = event.ts
        }
        break
      }
      case 'cue/ledger': {
        this.ledgers.set(event.lineageId, event.cues)
        const set = this.humanEdited.get(event.lineageId) ?? new Set<string>()
        for (const anchor of event.humanEditedAnchors ?? []) set.add(anchor)
        this.humanEdited.set(event.lineageId, set)
        break
      }
      case 'round/reserved': {
        const r = event.reservation
        this.rounds.set(r.id, {
          lineageId: r.lineageId,
          round: r.round,
          status: 'reserved',
          reservationId: r.id,
          revision: r.revision,
          forced: r.forced,
          reservedAt: r.createdAt
        })
        break
      }
      case 'round/started': {
        const record = this.rounds.get(event.reservationId)
        if (record) {
          record.status = 'running'
          record.runId = event.runId
          record.preset = event.preset
          record.startedAt = event.ts
          this.active.set(event.lineageId, event.runId)
        }
        break
      }
      case 'round/settled': {
        const record = this.rounds.get(event.reservationId)
        if (record) {
          record.status = 'done'
          record.outSha256 = event.outSha256
          record.outPath = event.outPath
          record.endedAt = event.ts
          this.active.delete(event.lineageId)
        }
        break
      }
      case 'round/ended': {
        const record = this.rounds.get(event.reservationId)
        if (record) {
          record.status = event.status
          record.blockerCode = event.blockerCode
          record.endedAt = event.ts
          this.active.delete(event.lineageId)
        }
        break
      }
      case 'lineage/state': {
        const lineage = this.lineages.get(event.lineageId)
        if (lineage) {
          lineage.state = event.state
          lineage.updatedAt = event.ts
        }
        break
      }
    }
  }

  private syncEventRow(event: RegistryEvent): void {
    switch (event.type) {
      case 'lineage/created':
      case 'lineage/revision':
      case 'lineage/state': {
        const id = event.type === 'lineage/created' ? event.lineage.id : event.lineageId
        const lineage = this.lineages.get(id)
        if (lineage) this.upsertLineage(lineage)
        break
      }
      case 'artifact/registered':
        this.db
          .prepare(
            'INSERT OR REPLACE INTO artifacts (sha256, lineage_id, role, path, produced_by_run, registered_at) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .run(
            event.artifact.sha256,
            event.artifact.lineageId,
            event.artifact.role,
            event.artifact.path ?? null,
            event.artifact.producedByRun ?? null,
            event.artifact.registeredAt
          )
        break
      case 'cue/ledger': {
        const del = this.db.prepare('DELETE FROM cue_ledger WHERE lineage_id = ?')
        del.run(event.lineageId)
        const insert = this.db.prepare(
          'INSERT OR REPLACE INTO cue_ledger (lineage_id, cue_index, start, end, text_hash, human_edited) VALUES (?, ?, ?, ?, ?, ?)'
        )
        const edited = this.humanEdited.get(event.lineageId) ?? new Set<string>()
        for (const cue of event.cues) {
          const anchor = cueAnchor(event.lineageId, cue.cueIndex, cue.start, cue.end)
          insert.run(event.lineageId, cue.cueIndex, cue.start, cue.end, cue.textHash, edited.has(anchor) ? 1 : 0)
        }
        break
      }
      case 'round/reserved':
      case 'round/started':
      case 'round/settled':
      case 'round/ended': {
        const id = event.type === 'round/reserved' ? event.reservation.id : event.reservationId
        const record = this.rounds.get(id)
        if (record) this.upsertRound(record)
        break
      }
    }
  }

  private upsertLineage(lineage: Lineage): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO lineages (id, anchor_sha256, mode, planner_major, state, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        lineage.id,
        lineage.anchorSha256,
        lineage.mode,
        lineage.plannerMajor,
        lineage.state,
        lineage.revision,
        lineage.createdAt,
        lineage.updatedAt
      )
  }

  private upsertRound(record: RoundRecord): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO rounds (reservation_id, lineage_id, round, status, run_id, revision, forced, preset_json, out_sha256, out_path, blocker_code, reserved_at, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        record.reservationId,
        record.lineageId,
        record.round,
        record.status,
        record.runId ?? null,
        record.revision,
        record.forced ? 1 : 0,
        record.preset ? JSON.stringify(record.preset) : null,
        record.outSha256 ?? null,
        record.outPath ?? null,
        record.blockerCode ?? null,
        record.reservedAt,
        record.startedAt ?? null,
        record.endedAt ?? null
      )
  }

  private syncStateTables(): void {
    this.db.exec('DELETE FROM lineages; DELETE FROM artifacts; DELETE FROM rounds; DELETE FROM cue_ledger')
    for (const lineage of this.lineages.values()) this.upsertLineage(lineage)
    for (const artifact of this.artifacts.values()) {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO artifacts (sha256, lineage_id, role, path, produced_by_run, registered_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(
          artifact.sha256,
          artifact.lineageId,
          artifact.role,
          artifact.path ?? null,
          artifact.producedByRun ?? null,
          artifact.registeredAt
        )
    }
    for (const record of this.rounds.values()) this.upsertRound(record)
    const insert = this.db.prepare(
      'INSERT OR REPLACE INTO cue_ledger (lineage_id, cue_index, start, end, text_hash, human_edited) VALUES (?, ?, ?, ?, ?, ?)'
    )
    for (const [lineageId, cues] of this.ledgers) {
      const edited = this.humanEdited.get(lineageId) ?? new Set<string>()
      for (const cue of cues) {
        const anchor = cueAnchor(lineageId, cue.cueIndex, cue.start, cue.end)
        insert.run(lineageId, cue.cueIndex, cue.start, cue.end, cue.textHash, edited.has(anchor) ? 1 : 0)
      }
    }
  }
}