// @version 4.22.5

/**
 * v3 W8.1：显式 promote 筛选（引擎 _promote_session_canonicals 语义的 TS 侧前置闸）。
 *
 * 语义对齐：置信门槛 ≥0.85（high=0.9 过闸、medium=0.6 拒）、按 official+mode 去重、
 * 空词拒。真正的权威库原子写入 + 失败回滚在 Python adapter.promote_candidates。
 * 候选默认**不入库**；只有显式 promote RPC 携带本筛选结果才写库。
 */
import { confidenceScore, type KbCandidate } from './sediment.js'

export const PROMOTE_MIN_CONFIDENCE = 0.85

export interface PromoteEntry {
  term: string
  official: string
  mode: string
  confidence: number
  cue: number
  source: string
}

export function selectPromotable(
  candidates: KbCandidate[],
  minConfidence: number = PROMOTE_MIN_CONFIDENCE
): PromoteEntry[] {
  const seen = new Set<string>()
  const entries: PromoteEntry[] = []
  for (const candidate of candidates) {
    const term = candidate.term.trim()
    const official = candidate.official.trim()
    if (!term || !official || term === official) continue
    const confidence = confidenceScore(candidate)
    if (confidence < minConfidence) continue
    const key = `${candidate.mode}|${official}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({
      term,
      official,
      mode: candidate.mode || 'bi',
      confidence,
      cue: candidate.cue,
      source: candidate.source
    })
  }
  return entries
}