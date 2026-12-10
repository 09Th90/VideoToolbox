// @version 4.22.5

export type RoundKind = 'R1' | 'R2' | 'SUMMARY'
export type RoundStatus = 'reserved' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'
export type LineageState = 'NEW' | 'R1_DONE' | 'R2_DONE' | 'COMPLETE'
export type ArtifactRole = 'source' | 'r1_out' | 'r2_out' | 'human_edited' | 'summary'

export interface Lineage {
  id: string
  anchorSha256: string
  mode: string
  plannerMajor: string
  state: LineageState
  /** 修订号：手改工件登记即递增；轮次准入做竞态围栏（dsh goal-round-driver 模式）。 */
  revision: number
  createdAt: string
  updatedAt: string
}

export interface Artifact {
  sha256: string
  lineageId: string
  role: ArtifactRole
  path?: string
  producedByRun?: string
  registeredAt: string
}

export interface PresetSnapshot {
  presetVersion: string
  promptVersion?: string
  rulesVersion?: string
  modelConfigHash?: string
  /** 本 run 实际分块策略：resume 必须按它重放，不能读当前代码默认值。 */
  chunkPolicy?: { maxCues: number; maxChars: number; sentenceAware?: boolean }
}

export interface RoundRecord {
  lineageId: string
  round: RoundKind
  status: RoundStatus
  reservationId: string
  runId?: string
  revision: number
  forced: boolean
  preset?: PresetSnapshot
  outSha256?: string
  outPath?: string
  blockerCode?: string
  reservedAt: string
  startedAt?: string
  endedAt?: string
}

/** cue 结构指纹：序号 + 时间轴 + 文本哈希。手改检测用，registry 不解析 SRT。 */
export interface CueStructure {
  cueIndex: number
  start: string
  end: string
  textHash: string
}

export interface ResolveInput {
  sha256: string
  mode: string
  path?: string
  cues?: CueStructure[]
  plannerMajor?: string
}

export interface ResolveResult {
  kind: 'known' | 'human-edited' | 'new'
  lineage: Lineage
  artifact: Artifact
  next: RoundKind | 'NONE'
  rounds: RoundRecord[]
}

export interface Reservation {
  id: string
  lineageId: string
  round: RoundKind
  revision: number
  forced: boolean
  createdAt: string
}

export type RegistryEvent =
  | { type: 'lineage/created'; seq: number; ts: string; lineage: Lineage }
  | { type: 'artifact/registered'; seq: number; ts: string; artifact: Artifact }
  | { type: 'lineage/revision'; seq: number; ts: string; lineageId: string; revision: number; reason: string }
  | { type: 'cue/ledger'; seq: number; ts: string; lineageId: string; cues: CueStructure[]; humanEditedAnchors?: string[] }
  | { type: 'round/reserved'; seq: number; ts: string; reservation: Reservation }
  | { type: 'round/started'; seq: number; ts: string; lineageId: string; reservationId: string; runId: string; preset: PresetSnapshot }
  | {
      type: 'round/settled'
      seq: number
      ts: string
      lineageId: string
      reservationId: string
      runId: string
      outSha256?: string
      outPath?: string
      artifactRole?: ArtifactRole
    }
  | {
      type: 'round/ended'
      seq: number
      ts: string
      lineageId: string
      reservationId: string
      runId: string
      status: 'failed' | 'cancelled' | 'interrupted'
      blockerCode?: string
    }
  | { type: 'lineage/state'; seq: number; ts: string; lineageId: string; state: LineageState }

export class RegistryError extends Error {
  constructor(
    readonly code:
      | 'UNKNOWN_LINEAGE'
      | 'UNKNOWN_RESERVATION'
      | 'UNKNOWN_RUN'
      | 'LINEAGE_BUSY'
      | 'REVISION_FENCE'
      | 'ROUND_NOT_PENDING'
      | 'INVALID_TRANSITION',
    message: string
  ) {
    super(message)
    this.name = 'RegistryError'
  }
}