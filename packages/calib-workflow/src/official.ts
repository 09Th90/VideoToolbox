// @version 4.22.5

/**
 * 官方中文参考字幕（可选）。
 *
 * 用途：二校“以官方中文版本为依据”逐句核对。文件不强制存在；存在时按 cue 序号
 * 优先、时间轴重叠次之对齐到源字幕块。这里只解析文本，不参与时间轴重建。
 */

export interface OfficialCue {
  /** 源字幕的 cueIndex（解析时先用块序号，再按时间对齐覆盖）。 */
  cueIndex: number
  startMs: number
  endMs: number
  lines: string[]
}

export interface OfficialReference {
  path: string
  cues: OfficialCue[]
  /** 解析成功但无法对齐的 cue 数。 */
  unmatched: number
}

export interface OfficialChunkLine {
  cueIndex: number
  text: string
}

function parseTimestamp(value: string): number {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(value.trim())
  if (!match) return -1
  return (
    Number(match[1]) * 3_600_000 +
    Number(match[2]) * 60_000 +
    Number(match[3]) * 1_000 +
    Number(match[4])
  )
}

/** 解析 SRT；容忍无序号块、BOM、CRLF/LF。 */
export function parseOfficialSrt(text: string): OfficialCue[] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const blocks = normalized.split(/\n{2,}/)
  const cues: OfficialCue[] = []
  let sequence = 0
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim())
    if (!lines.length) continue
    const timingIndex = lines.findIndex((line) => /-->/.test(line))
    if (timingIndex < 0) continue
    const timing = /^(\d{1,2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{3})/.exec(lines[timingIndex])
    if (!timing) continue
    const startMs = parseTimestamp(timing[1])
    const endMs = parseTimestamp(timing[2])
    if (startMs < 0 || endMs <= startMs) continue
    const before = lines.slice(0, timingIndex).join(' ').trim()
    const explicit = /^\d+$/.test(before) ? Number(before) - 1 : -1
    const body = lines.slice(timingIndex + 1)
    if (!body.length) continue
    cues.push({
      cueIndex: explicit >= 0 ? explicit : sequence,
      startMs,
      endMs,
      lines: body
    })
    sequence += 1
  }
  return cues
}

function parseTiming(timing: string): { startMs: number; endMs: number } {
  const match = /(\d{1,2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{3})/.exec(timing)
  if (!match) return { startMs: -1, endMs: -1 }
  return { startMs: parseTimestamp(match[1]), endMs: parseTimestamp(match[2]) }
}

function overlapRatio(a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }): number {
  const start = Math.max(a.startMs, b.startMs)
  const end = Math.min(a.endMs, b.endMs)
  if (end <= start) return 0
  const shortest = Math.min(a.endMs - a.startMs, b.endMs - b.startMs)
  if (shortest <= 0) return 0
  return (end - start) / shortest
}

/**
 * 把一个官方参考对齐到某个源块：
 * - 先按 cue 序号直接取；
 * - 序号对不上时，按时间重叠 ≥80% 匹配；
 * - 都匹配不上就不注入，交给 KB/web 证据。
 */
export function officialForChunk(
  reference: OfficialReference | undefined,
  cues: Array<{ cueIndex: number; timing: string }>
): OfficialChunkLine[] {
  if (!reference?.cues.length) return []
  const byIndex = new Map(reference.cues.map((cue) => [cue.cueIndex, cue]))
  const matched: OfficialChunkLine[] = []
  const used = new Set<number>()
  for (const cue of cues) {
    const direct = byIndex.get(cue.cueIndex)
    const span = parseTiming(cue.timing)
    // 序号一致但时间完全对不上，说明不是同一版剪辑；不要拿错位的官方台词强行对照。
    if (direct && (span.startMs < 0 || overlapRatio(span, direct) >= 0.5)) {
      matched.push({ cueIndex: cue.cueIndex, text: direct.lines.join('\n') })
      used.add(direct.cueIndex)
      continue
    }
    if (span.startMs < 0) continue
    let best: { cue: OfficialCue; ratio: number } | null = null
    for (const candidate of reference.cues) {
      if (used.has(candidate.cueIndex)) continue
      const ratio = overlapRatio(span, candidate)
      if (ratio >= 0.8 && (!best || ratio > best.ratio)) best = { cue: candidate, ratio }
    }
    if (best) {
      matched.push({ cueIndex: cue.cueIndex, text: best.cue.lines.join('\n') })
      used.add(best.cue.cueIndex)
    }
  }
  return matched
}

/** 给 report 用的对齐统计（不改变 officialForChunk 的逐块结果）。 */
export function officialStats(reference: OfficialReference | undefined, cueCount: number): { total: number; matched: number } {
  if (!reference) return { total: 0, matched: 0 }
  return { total: reference.cues.length, matched: Math.max(0, Math.min(cueCount, reference.cues.length - reference.unmatched)) }
}
