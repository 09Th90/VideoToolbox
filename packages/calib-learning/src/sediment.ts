// @version 4.22.5

/**
 * v3 W8.1：轮尾术语沉淀（确定性子代理逻辑，零 LLM）。
 *
 * 判据与权威引擎 adapter.kb_candidates 同源：已采纳改动相对源文本的差异片段，
 * 新片段必须 literally 命中 canonicals（官方名台账）才产候选；**只产出、不入库**。
 * 游标调度：只处理 cueIndex > cursor 的已采纳改动，重复轮尾不重复产候选。
 */

export interface KbCandidate {
  term: string
  official: string
  mode: string
  cue: number
  confidence: 'high' | 'medium'
  evidence: string
  source: 'session' | 'sediment'
  count: number
}

export interface SedimentInput {
  mode: string
  sourceCues: Array<{ cueIndex: number; text: string }>
  commits: Array<{ cueIndex: number; text: string }>
  canonicals: string[]
  /** 上次沉淀处理到的 cueIndex（-1 表示从未沉淀）。 */
  cursor: number
}

export interface SedimentResult {
  candidates: KbCandidate[]
  nextCursor: number
  processed: number
}

/** 行级差异片段：去掉公共前后缀后的最小改动段（与引擎 _diff_segments 同判据的确定性近似）。 */
export function diffSegment(oldLine: string, newLine: string): { oldSeg: string; newSeg: string } | null {
  if (oldLine === newLine) return null
  let start = 0
  const maxStart = Math.min(oldLine.length, newLine.length)
  while (start < maxStart && oldLine[start] === newLine[start]) start += 1
  let oldEnd = oldLine.length
  let newEnd = newLine.length
  while (oldEnd > start && newEnd > start && oldLine[oldEnd - 1] === newLine[newEnd - 1]) {
    oldEnd -= 1
    newEnd -= 1
  }
  const oldSeg = oldLine.slice(start, oldEnd).trim()
  const newSeg = newLine.slice(start, newEnd).trim()
  if (!newSeg) return null
  // 纯插入（官方名补全，如 帕弥什→战双帕弥什 / 深红→深红之渊）：退回到插入点一侧的整段，保证 literally 接地。
  if (!oldSeg) {
    const leftOld = oldLine.slice(0, oldEnd).trim()
    const rightOld = oldLine.slice(start).trim()
    const atTail = oldEnd === oldLine.length
    const atHead = start === 0
    const useLeft = atTail ? true : atHead ? false : leftOld.length > rightOld.length
    const wholeOld = useLeft ? leftOld : rightOld
    const wholeNew = (useLeft ? newLine.slice(0, newEnd) : newLine.slice(start)).trim()
    if (!wholeOld || wholeOld === wholeNew) return null
    return { oldSeg: wholeOld, newSeg: wholeNew }
  }
  if (oldSeg === newSeg) return null
  return { oldSeg, newSeg }
}

export function sedimentTerms(input: SedimentInput): SedimentResult {
  const sourceByIndex = new Map(input.sourceCues.map((cue) => [cue.cueIndex, cue.text]))
  const canon = [...new Set(input.canonicals.filter((term) => term.length >= 2))].sort(
    (a, b) => b.length - a.length
  )
  const pending = input.commits
    .filter((commit) => commit.cueIndex > input.cursor)
    .sort((a, b) => a.cueIndex - b.cueIndex)
  const byKey = new Map<string, KbCandidate>()
  let nextCursor = input.cursor
  for (const commit of pending) {
    nextCursor = Math.max(nextCursor, commit.cueIndex)
    const old = sourceByIndex.get(commit.cueIndex)
    if (old === undefined || old === commit.text) continue
    const oldLines = old.split('\n')
    const newLines = commit.text.split('\n')
    if (oldLines.length !== newLines.length) continue
    for (let i = 0; i < oldLines.length; i += 1) {
      const seg = diffSegment(oldLines[i], newLines[i])
      if (!seg) continue
      const hit = canon.find((term) => seg.newSeg.includes(term))
      if (!hit) continue
      const key = `${input.mode}|${seg.oldSeg}|${seg.newSeg}`
      const existing = byKey.get(key)
      if (existing) {
        existing.count += 1
        continue
      }
      byKey.set(key, {
        term: seg.oldSeg,
        official: seg.newSeg,
        mode: input.mode,
        cue: commit.cueIndex,
        confidence: 'high',
        evidence: hit,
        source: 'sediment',
        count: 1
      })
    }
  }
  return { candidates: [...byKey.values()], nextCursor, processed: pending.length }
}

/** 跨轮候选合并：同 (mode|term|official) 计数累加、置信取高、证据保留首条。 */
export function mergeCandidates(existing: KbCandidate[], incoming: KbCandidate[]): KbCandidate[] {
  const byKey = new Map<string, KbCandidate>()
  for (const candidate of [...existing, ...incoming]) {
    const key = `${candidate.mode}|${candidate.term}|${candidate.official}`
    const prior = byKey.get(key)
    if (!prior) {
      byKey.set(key, { ...candidate })
      continue
    }
    prior.count += candidate.count
    if (candidate.confidence === 'high') prior.confidence = 'high'
  }
  return [...byKey.values()]
}

export function confidenceScore(candidate: KbCandidate): number {
  return candidate.confidence === 'high' ? 0.9 : 0.6
}