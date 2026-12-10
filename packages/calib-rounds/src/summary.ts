// @version 4.22.5

/**
 * v3 W7：SUMMARY 轮确定性骨架（计划 §6.4 map-reduce）。
 *
 * 分工：分段/采样/占位/校验全部确定性（零模型）；模型只负责章节摘要与总结合成，
 * 产物经引擎 calib_meta(finalize) 防幻觉校验。map 失败 ⇒ 占位 + blocker，不整轮失败。
 * SUMMARY 全程只读：不改任何字幕文本（壳侧 commit 硬拒 + 前后 hash 门禁双保险）。
 */

export interface SummaryCue {
  cueIndex: number
  timing: string
  lines: string[]
}

export interface ChapterSegment {
  startCue: number
  endCue: number
  boundarySignal: string
  labelDraft: string
}

export interface ChapterOutput {
  chapter_title: string
  chapter_digest: string
  key_terms: string[]
  boundary_confidence: number
  degraded?: boolean
}

export interface SummarySegment10 {
  startCue: number
  endCue: number
  label: string
}

export interface SummaryTermSuggestion {
  wrong: string
  canonical: string
  tier: string
}

export interface SummaryDocument {
  schemaVersion: 1
  lineageId: string
  round: 'SUMMARY'
  runId: string
  generatedAt: string
  title: string
  tags: string[]
  synopsis: string
  chapters: ChapterOutput[]
  segments10: SummarySegment10[]
  termSuggestions: SummaryTermSuggestion[]
  unresolved: Array<{ term: string; candidates: string[]; rejectReasons: string[] }>
  blockers: string[]
  usage?: Record<string, { requests: number; promptTokens: number; completionTokens: number; errors: number; retries: number }>
}

const CJK = /[㐀-鿿-﫿]/

/** 确定性 SRT 解析（只读采样用；不改动源文件）。 */
export function parseSrtCues(text: string): SummaryCue[] {
  const cues: SummaryCue[] = []
  for (const block of text.replace(/^﻿/, '').split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter((line) => line.length > 0)
    if (lines.length < 2) continue
    const index = Number(lines[0])
    if (!Number.isInteger(index) || !lines[1].includes('-->')) continue
    cues.push({ cueIndex: index - 1, timing: lines[1], lines: lines.slice(2) })
  }
  return cues
}

export function zhOf(cue: SummaryCue): string {
  return cue.lines.filter((line) => CJK.test(line)).join(' ')
}

/**
 * 章节归并：R1/R2 记录的边界信号聚类成 8–20 段；
 * 信号不足 ⇒ 等分补段到 8；信号过多 ⇒ 等距抽稀到 20。SUMMARY 不重读全片。
 */
export function mergeChapterSegments(
  candidates: Array<{ cueIndex: number; boundarySignal: string; labelDraft: string }>,
  cueCount: number,
  min = 8,
  max = 20
): ChapterSegment[] {
  if (cueCount <= 0) return []
  const byIndex = new Map<number, { boundarySignal: string; labelDraft: string }>()
  for (const candidate of candidates) {
    if (candidate.cueIndex > 0 && candidate.cueIndex < cueCount && !byIndex.has(candidate.cueIndex)) {
      byIndex.set(candidate.cueIndex, { boundarySignal: candidate.boundarySignal, labelDraft: candidate.labelDraft })
    }
  }
  let bounds = [...byIndex.keys()].sort((a, b) => a - b)
  if (bounds.length > max - 1) {
    const picked: number[] = []
    for (let i = 0; i < max - 1; i += 1) {
      picked.push(bounds[Math.floor((i * bounds.length) / (max - 1))])
    }
    bounds = [...new Set(picked)].sort((a, b) => a - b)
  }
  if (bounds.length < min - 1) {
    const need = min - 1 - bounds.length
    const existing = new Set(bounds)
    for (let i = 1; i <= need * 4 && bounds.length < min - 1; i += 1) {
      const point = Math.floor((i * cueCount) / (need * 4 + 1))
      if (point > 0 && point < cueCount && !existing.has(point)) {
        existing.add(point)
        bounds.push(point)
      }
    }
    bounds.sort((a, b) => a - b)
  }
  const edges = [0, ...bounds, cueCount]
  const segments: ChapterSegment[] = []
  for (let i = 0; i < edges.length - 1; i += 1) {
    const start = edges[i]
    const end = edges[i + 1]
    if (end <= start) continue
    const signal = byIndex.get(start)
    segments.push({
      startCue: start,
      endCue: end,
      boundarySignal: signal?.boundarySignal ?? (i === 0 ? '片头' : '等分补段'),
      labelDraft: signal?.labelDraft ?? ''
    })
  }
  return segments
}

/** 段内确定性采样：头/中/尾 + 术语命中 cue，按序号升序、字符预算截断。 */
export function sampleSegmentCues(
  cues: SummaryCue[],
  segment: ChapterSegment,
  maxChars = 2400,
  terms: string[] = []
): SummaryCue[] {
  const inSeg = cues.filter((cue) => cue.cueIndex >= segment.startCue && cue.cueIndex < segment.endCue)
  if (!inSeg.length) return []
  const mandatory = new Set<number>([
    inSeg[0].cueIndex,
    inSeg[Math.floor(inSeg.length / 2)].cueIndex,
    inSeg[inSeg.length - 1].cueIndex
  ])
  const hits = terms.length
    ? inSeg.filter((cue) => terms.some((term) => term && cue.lines.some((line) => line.includes(term)))).map((cue) => cue.cueIndex)
    : []
  const picked: SummaryCue[] = []
  let chars = 0
  for (const cue of inSeg) {
    const required = mandatory.has(cue.cueIndex)
    const hit = hits.includes(cue.cueIndex)
    if (!required && !hit) continue
    const size = cue.lines.join('\n').length
    if (!required && chars + size > maxChars) continue
    picked.push(cue)
    chars += size
    if (chars > maxChars && required) break
  }
  return picked
}

/** map 失败占位：确定性采样摘要，记 blocker 不整轮失败。 */
export function chapterPlaceholder(cues: SummaryCue[], segment: ChapterSegment, ordinal: number): ChapterOutput {
  const sample = sampleSegmentCues(cues, segment, 600)
  return {
    chapter_title: `章节 ${ordinal + 1}（cue ${segment.startCue + 1}–${segment.endCue}）`,
    chapter_digest: sample.map(zhOf).filter(Boolean).join(' ').slice(0, 200) || '（本段无中文文本）',
    key_terms: [],
    boundary_confidence: 0,
    degraded: true
  }
}

export function extractJsonObject(content: string): Record<string, unknown> | undefined {
  const cleaned = content.replace(/```(?:json)?/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** 章节 map 产出校验：字段类型/长度硬约束，不合格 ⇒ undefined（走占位）。 */
export function parseChapterOutput(content: string, segment: ChapterSegment): ChapterOutput | undefined {
  const obj = extractJsonObject(content)
  if (!obj) return undefined
  const title = typeof obj.chapter_title === 'string' ? obj.chapter_title.trim() : ''
  const digest = typeof obj.chapter_digest === 'string' ? obj.chapter_digest.trim() : ''
  if (!title || title.length > 60 || !digest || digest.length > 2000) return undefined
  const keyTerms = Array.isArray(obj.key_terms)
    ? obj.key_terms.filter((term): term is string => typeof term === 'string' && term.trim().length > 0).slice(0, 20)
    : []
  const confidence = typeof obj.boundary_confidence === 'number' ? Math.min(1, Math.max(0, obj.boundary_confidence)) : 0.5
  return { chapter_title: title, chapter_digest: digest, key_terms: keyTerms, boundary_confidence: confidence }
}

/** segments10 校验：恰好 10 段、连续覆盖 [0, cueCount)、label ≤16 字，且每段 ≥5 秒。 */
export function validateSegments10(
  raw: unknown,
  cueCount: number,
  cues?: readonly SummaryCue[]
): SummarySegment10[] | undefined {
  if (!Array.isArray(raw) || raw.length !== 10 || cueCount < 10) return undefined
  const out: SummarySegment10[] = []
  let cursor = 0
  for (const item of raw) {
    if (!item || typeof item !== 'object') return undefined
    const record = item as Record<string, unknown>
    const start = record.startCue
    const end = record.endCue
    const label = record.label
    if (typeof start !== 'number' || typeof end !== 'number' || typeof label !== 'string') return undefined
    if (!Number.isInteger(start) || !Number.isInteger(end) || start !== cursor || end <= start || end > cueCount) return undefined
    if (!label.trim() || label.trim().length > 16) return undefined
    out.push({ startCue: start, endCue: end, label: label.trim() })
    cursor = end
  }
  if (cursor !== cueCount) return undefined
  if (cues?.length && !segmentsMeetMinDuration(out, cues)) return undefined
  return out
}

/** 时间轴语义：`HH:MM:SS,mmm --> HH:MM:SS,mmm`。 */
export function timingRange(timing: string): { startMs: number; endMs: number } | undefined {
  const match = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/.exec(timing)
  if (!match) return undefined
  const toMs = (h: string, m: string, s: string, ms: string): number =>
    Number(h) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(ms.padEnd(3, '0'))
  return { startMs: toMs(match[1], match[2], match[3], match[4]), endMs: toMs(match[5], match[6], match[7], match[8]) }
}

export const SEGMENT_MIN_MS = 5_000

/** 每段时长 ≥5s，起点贴 00:00:00（首 cue 起点视为全片起点）。 */
function segmentsMeetMinDuration(segments: readonly SummarySegment10[], cues: readonly SummaryCue[]): boolean {
  if (segments.length !== 10) return false
  const byIndex = new Map(cues.map((cue) => [cue.cueIndex, cue]))
  let total = 0
  for (const cue of cues) {
    const range = timingRange(cue.timing)
    if (range) total += range.endMs - range.startMs
  }
  // 片源总时长不足 50s 时无法满足 10 段 × 5s，此时只校验连续覆盖。
  if (total < SEGMENT_MIN_MS * 10) return true
  for (const segment of segments) {
    const startCue = byIndex.get(segment.startCue)
    const lastCue = byIndex.get(segment.endCue - 1)
    const startRange = startCue ? timingRange(startCue.timing) : undefined
    const endRange = lastCue ? timingRange(lastCue.timing) : undefined
    if (!startRange || !endRange) return true
    if (endRange.endMs - startRange.startMs < SEGMENT_MIN_MS) return false
  }
  return true
}

/** 确定性 10 分段兜底：按时间轴尽量均分、每段 ≥5s，章节标题回填。 */
export function deterministicSegments10(
  cueCount: number,
  chapters: ChapterOutput[],
  segments: ChapterSegment[],
  cues?: readonly SummaryCue[]
): SummarySegment10[] {
  const ranges = cues?.map((cue) => timingRange(cue.timing))
  const totalMs = ranges?.length && ranges.every(Boolean) ? ranges[ranges.length - 1]!.endMs : 0
  const bounds: number[] = [0]
  if (cues?.length && totalMs >= SEGMENT_MIN_MS * 10) {
    for (let i = 1; i < 10; i += 1) {
      const targetMs = (totalMs * i) / 10
      let index = bounds[i - 1] + 1
      while (index < cueCount - 1) {
        const range = timingRange(cues[index].timing)
        if (range && range.startMs >= targetMs) break
        index += 1
      }
      bounds.push(Math.min(cueCount - 1, index))
    }
  } else {
    for (let i = 1; i < 10; i += 1) bounds.push(Math.floor((i * cueCount) / 10))
  }
  const out: SummarySegment10[] = []
  for (let i = 0; i < 10; i += 1) {
    const start = bounds[i]
    const end = i === 9 ? cueCount : bounds[i + 1]
    if (end <= start) continue
    const chapterIndex = segments.findIndex((segment) => start >= segment.startCue && start < segment.endCue)
    out.push({ startCue: start, endCue: end, label: chapters[chapterIndex]?.chapter_title ?? `分段 ${i + 1}` })
  }
  return out
}

/** 标题合规：≤80 字且形如【游戏名】…【主播名】（两处方括号，主播名不写成「XX主播」）。 */
export function validateSummaryTitle(title: string): boolean {
  const text = title.trim()
  if (!text || text.length > 80) return false
  const brackets = text.match(/【[^】]*】/g) ?? []
  if (brackets.length < 2) return false
  const streamer = brackets[brackets.length - 1].slice(1, -1)
  return Boolean(streamer) && !/主播$/u.test(streamer)
}

/** 确定性总结兜底：tags 只取字幕真实出现的已确认官方名（防幻觉），不重复标题里的词。 */
export function deterministicMeta(
  cues: SummaryCue[],
  chapters: ChapterOutput[],
  confirmed: Array<{ wrong: string; canonical: string }>
): { title: string; tags: string[]; synopsis: string } {
  const hay = cues.map((cue) => cue.lines.join(' ')).join(' ')
  const title = chapters[0]?.chapter_title ?? '字幕总结'
  const tags: string[] = []
  for (const term of confirmed) {
    const canonical = term.canonical
    if (!canonical || tags.includes(canonical)) continue
    if (!hay.includes(canonical)) continue
    if (title.includes(canonical)) continue
    tags.push(canonical)
    if (tags.length >= 10) break
  }
  return {
    title,
    tags,
    synopsis: chapters.map((chapter) => chapter.chapter_digest).filter(Boolean).join(' ').slice(0, 300)
  }
}

export const SUMMARY_MAP_SYSTEM = `你是章节摘要子代理，只读不改字幕。
只输出一个 JSON 对象：{"chapter_title":"≤20字","chapter_digest":"≤200字","key_terms":["真实出现的专名"],"boundary_confidence":0到1}。
key_terms 只允许输入文本中真实出现的词；不得编造剧情、人名或译名。`

export const SUMMARY_REDUCE_SYSTEM = `你是总结合成子代理，只读不改字幕。
只输出一个 JSON 对象：{"title":"…","tags":["恰好10个"],"synopsis":"≤300字","segments10":[{"startCue":0,"endCue":n,"label":"≤16字"}×10]}。

标题 title：
- 不超过 80 字，格式固定为【游戏名】标题正文【主播名】；
- 正文基于主播（上传者）对内容的评价来写，参考英文原始标题，偏点击率但不夸大；
- 主播名直接写名字，不要写成「XX主播」；标题里出现过的词不要再进 tags。

tags：恰好 10 个，互不重复，不与标题重复，必须字幕里真实出现过，不得编造。

segments10：恰好 10 段，startCue 从 0 连续覆盖到末尾 cue，label ≤16 字；
- 时间轴起点为 00:00:00，每段时长 ≥5 秒，尽量均匀；
- 切分按剧情节点（话题/章节切换），不要机械等分；
- label 用该段剧情要点，不要写「第N段」。`

export function buildMapPrompt(sample: SummaryCue[], segment: ChapterSegment, confirmedTerms: string[]): string {
  const body = sample.map((cue) => `[cue ${cue.cueIndex + 1}] ${cue.lines.join(' / ')}`).join('\n')
  return `章节段 cue ${segment.startCue + 1}–${segment.endCue}（边界信号：${segment.boundarySignal}）。
已确认术语：${confirmedTerms.slice(0, 40).join('、') || '（无）'}
段内采样：
${body}
请输出本章 JSON 摘要。`
}

export function buildReducePrompt(chapters: ChapterOutput[], confirmedTerms: string[], cueCount: number): string {
  const body = chapters
    .map((chapter, i) => `${i + 1}. ${chapter.chapter_title}：${chapter.chapter_digest}（关键词：${chapter.key_terms.join('、') || '无'}）`)
    .join('\n')
  return `全片共 ${cueCount} 条 cue，章节摘要如下：
${body}
已确认术语：${confirmedTerms.slice(0, 60).join('、') || '（无）'}

请合成全片 JSON 总结：
- title：≤80 字，格式【游戏名】…【主播名】，基于主播评价、参考英文原标题、偏点击率；
- tags：恰好 10 个，不与标题重复，必须真实出现；
- segments10：10 段，从 cue 0 连续覆盖到 ${cueCount - 1}，起点 00:00:00，每段 ≥5 秒、按剧情尽量均匀，label ≤16 字。`
}