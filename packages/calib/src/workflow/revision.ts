/**
 * v1.3 修订账本（Ledger）共享类型定义。
 * 与 python/calib_ledger.py 保持契约一致。
 */

export type LedgerTxKind = 'commit' | 'replaceChunk' | 'skip' | 'rollback' | 'repair'

export type CommitMode = 'merge' | 'replaceChunk'

export type ChunkLedgerStatus = 'pending' | 'committed' | 'skipped' | 'rolledBack' | 'stale'

export interface LedgerChunkSummary {
  status: ChunkLedgerStatus
  rev: number
  contentHash?: string
}

export type RollbackScope =
  | { kind: 'chunk'; chunkId: string }
  | { kind: 'range'; startCue: number; endCue: number }
  | { kind: 'revision'; targetRev: number }
  | { kind: 'source' }

export interface RollbackRequest {
  scope: RollbackScope
  strategy?: 'safe' | 'force'
  resumeAfter?: boolean
  dryRun?: boolean
  previewHash?: string
  reason?: string
}

export interface RollbackConflict {
  cueIndex: number
  currentText: string
  targetText: string
  latestTxId: string
  latestChunkId: string
}

export interface RollbackResult {
  ok: boolean
  dryRun: boolean
  txId?: string
  revertedCues: number
  conflicts: RollbackConflict[]
  affectedChunks: string[]
  staleChunks: string[]
  previewHash: string
  revision: number
  errors?: string[]
}

export interface RevisionLogEntry {
  rev: number
  txId: string
  kind: LedgerTxKind
  chunkId: string
  writeCount: number
  reason?: string | null
  at?: string
  runId?: string
  mode?: CommitMode | null
  strategy?: 'safe' | 'force' | null
  supersededBy?: number | null
}

export interface MaterializeResult {
  sessionId: string
  revision: number
  sha256: string
  changedCues: number
  outputPath: string | null
  text: string | null
}

export interface Backref {
  cueIndex: number
  expectedTextHash: string
  suggestedText: string
  reason: string
  evidence: string
  confidence: number
  kind: 'term' | 'omission' | 'consistency'
}
