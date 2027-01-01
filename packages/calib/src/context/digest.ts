
import { parseTiming } from '../util/text.js'

/**
 * v3 W6：语义滚动 digest（计划 §6.2，替换哈希 runDigest 的语义层）。
 * 确定性抽取器，零模型调用；每块 COMMIT 后滚动更新。
 *
 * 保真铁律：confirmedTerms 表与 unresolved 队列是跨块/跨轮一致性的命脉，
 * microcompact 只压叙述层（章节草稿/风格注记），绝不压这两张表。
 */

export interface ConfirmedTerm {
  wrong: string
  canonical: string
  tier: 'official' | 'wiki'
  evidenceRef?: string
  cueAnchor?: string
}

export interface UnresolvedTerm {
  term: string
  candidates: string[]
  lastSeenCue: number
  rejectReasons: string[]
}

export interface RecurringError {
  pattern: string
  count: number
}

export interface ChapterCandidate {
  cueIndex: number
  boundarySignal: string
  labelDraft: string
}

export interface DigestStats {
  chunksDone: number
  chunksTotal: number
  accepted: number
  rejected: number
}

export interface SemanticDigest {
  confirmedTerms: ConfirmedTerm[]
  unresolved: UnresolvedTerm[]
  recurringErrors: RecurringError[]
  chapterCandidates: ChapterCandidate[]
  styleNotes: string[]
  stats: DigestStats
}

export interface DigestCue {
  cueIndex: number
  timing: string
  lines: string[]
}

export interface CommitDigestInput {
  chunkId: string
  cues: DigestCue[]
  accepted: Array<{ cueIndex: number; text: string }>
  rejected: Array<{ cueIndex: number; reason: string }>
  /** 引擎块级热规则（「错形 → 官方名」行）。 */
  glossary: string[]
  cueAnchors?: Record<number, string>
  chunksTotal?: number
}

const CJK = /[㐀-鿿豈-﫿]/

/** 确定性 token 估算：CJK 1 字 ≈ 1 token，其余 4 字符 ≈ 1 token。 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (CJK.test(ch)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 4)
}

export function emptyDigest(chunksTotal = 0): SemanticDigest {
  return {
    confirmedTerms: [],
    unresolved: [],
    recurringErrors: [],
    chapterCandidates: [],
    styleNotes: ['说话人标记保留', '口语感保留', '只改中文行，时间轴/序号/空行零改动'],
    stats: { chunksDone: 0, chunksTotal, accepted: 0, rejected: 0 }
  }
}

function zhOf(lines: string[]): string {
  return lines.filter((line) => CJK.test(line)).join('\n')
}

/** 最长公共前后缀剥离后的差异片段（名词级候选）。 */
function diffSegment(oldText: string, newText: string): { old: string; new: string } {
  let start = 0
  while (start < oldText.length && start < newText.length && oldText[start] === newText[start]) start += 1
  let endOld = oldText.length
  let endNew = newText.length
  while (endOld > start && endNew > start && oldText[endOld - 1] === newText[endNew - 1]) {
    endOld -= 1
    endNew -= 1
  }
  return { old: oldText.slice(start, endOld), new: newText.slice(start, endNew) }
}

const SPEAKER = /^\s*>>+\s*(\S+)/

function toMs(value: string): number | undefined {
  const match = /^(\d+):(\d+):(\d+)[,.](\d+)$/.exec(value.trim())
  if (!match) return undefined
  return ((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4])
}

/** 章节边界信号：长时间静默 / 说话人切换（确定性，SUMMARY 只归并不重读全片）。 */
export function chapterSignals(cues: DigestCue[]): ChapterCandidate[] {
  const out: ChapterCandidate[] = []
  let prevEnd: number | undefined
  let prevSpeaker: string | undefined
  for (const cue of cues) {
    const timing = parseTiming(cue.timing)
    const start = timing ? toMs(timing.start) : undefined
    const end = timing ? toMs(timing.end) : undefined
    const zh = zhOf(cue.lines)
    const speaker = cue.lines.map((line) => SPEAKER.exec(line)?.[1]).find(Boolean)
    if (prevEnd !== undefined && start !== undefined && start - prevEnd > 4000) {
      out.push({ cueIndex: cue.cueIndex, boundarySignal: '长时间静默', labelDraft: zh.slice(0, 12) })
    } else if (speaker && prevSpeaker && speaker !== prevSpeaker) {
      out.push({ cueIndex: cue.cueIndex, boundarySignal: '说话人切换', labelDraft: zh.slice(0, 12) })
    }
    if (end !== undefined) prevEnd = end
    if (speaker) prevSpeaker = speaker
  }
  return out
}

export function updateDigest(digest: SemanticDigest, input: CommitDigestInput): SemanticDigest {
  const next: SemanticDigest = {
    confirmedTerms: [...digest.confirmedTerms],
    unresolved: [...digest.unresolved],
    recurringErrors: [...digest.recurringErrors],
    chapterCandidates: [...digest.chapterCandidates, ...chapterSignals(input.cues)],
    styleNotes: [...digest.styleNotes],
    stats: { ...digest.stats }
  }
  const rules = input.glossary
    .map((line) => line.split(' → '))
    .filter((pair): pair is [string, string] => pair.length === 2 && Boolean(pair[0]) && Boolean(pair[1]))
  const byIndex = new Map(input.cues.map((cue) => [cue.cueIndex, cue]))

  for (const change of input.accepted) {
    const cue = byIndex.get(change.cueIndex)
    if (!cue) continue
    const oldZh = zhOf(cue.lines)
    const newZh = zhOf(change.text.split('\n'))
    const segment = diffSegment(oldZh, newZh)
    const anchor = input.cueAnchors?.[change.cueIndex]
    for (const [wrong, canonical] of rules) {
      if (wrong && canonical && oldZh.includes(wrong) && newZh.includes(canonical) && !newZh.includes(wrong)) {
        if (!next.confirmedTerms.some((term) => term.wrong === wrong && term.canonical === canonical)) {
          next.confirmedTerms.push({
            wrong,
            canonical,
            tier: 'official',
            ...(anchor ? { cueAnchor: anchor } : {})
          })
        }
      }
    }
    // 非规则解释的采纳（rewrite 口径）：记入 unresolved 的候选佐证队列之外，不污染 confirmed。
    if (segment.new && !rules.some(([w, c]) => oldZh.includes(w) && newZh.includes(c))) {
      const existing = next.unresolved.find((item) => item.term === segment.old)
      if (existing) {
        existing.candidates = [...new Set([...existing.candidates, segment.new])].slice(0, 6)
        existing.lastSeenCue = change.cueIndex
      }
    }
  }

  for (const reject of input.rejected) {
    const cue = byIndex.get(reject.cueIndex)
    const term = cue ? zhOf(cue.lines).slice(0, 24) : `cue${reject.cueIndex}`
    const existing = next.unresolved.find((item) => item.term === term)
    if (existing) {
      existing.lastSeenCue = reject.cueIndex
      existing.rejectReasons = [...new Set([...existing.rejectReasons, reject.reason])].slice(0, 5)
    } else {
      next.unresolved.push({ term, candidates: [], lastSeenCue: reject.cueIndex, rejectReasons: [reject.reason] })
    }
    const pattern = reject.reason.split('：')[0].slice(0, 40)
    const recurring = next.recurringErrors.find((item) => item.pattern === pattern)
    if (recurring) recurring.count += 1
    else next.recurringErrors.push({ pattern, count: 1 })
  }

  next.stats.chunksDone += 1
  next.stats.accepted += input.accepted.length
  next.stats.rejected += input.rejected.length
  if (input.chunksTotal) next.stats.chunksTotal = input.chunksTotal
  next.unresolved = next.unresolved.slice(-200)
  next.recurringErrors = next.recurringErrors.sort((a, b) => b.count - a.count).slice(0, 40)
  next.chapterCandidates = next.chapterCandidates.slice(-400)
  return next
}

/**
 * microcompact（Z7）：超预算时只压叙述层。confirmedTerms / unresolved 保真不压。
 * 压缩后由调用方重注入铁律提醒（post-reminders）。
 */
export function microcompact(digest: SemanticDigest, budgetTokens: number): SemanticDigest {
  const size = (value: SemanticDigest): number => estimateTokens(JSON.stringify(value))
  if (size(digest) <= budgetTokens) return digest
  const next: SemanticDigest = {
    ...digest,
    chapterCandidates: digest.chapterCandidates.map((candidate) => ({ ...candidate, labelDraft: candidate.labelDraft.slice(0, 6) })),
    styleNotes: [...new Set(digest.styleNotes)].slice(0, 4)
  }
  if (size(next) <= budgetTokens) return next
  next.chapterCandidates = next.chapterCandidates.map((candidate) => ({ ...candidate, labelDraft: '' }))
  if (size(next) <= budgetTokens) return next
  next.chapterCandidates = next.chapterCandidates.slice(-40)
  if (size(next) <= budgetTokens) return next
  next.recurringErrors = next.recurringErrors.slice(0, 10)
  return next
}

/**
 * P1-1：块校准（propose）专用 digest 视图。
 * chapterCandidates 只服务 SUMMARY 的章节归并，每次提交最多追加数十条、最多 400 条，
 * 会把动态 prompt 从 ~7k 线性拉到 ~29k，且它在稳定前缀层之后 → 每块重发、每块全价。
 * propose 时剔除（存储层与 SUMMARY 仍保留全量）；confirmedTerms / unresolved 保真不动。
 * 若剔除后仍超过 maxTokens，则仅把 unresolved 截到最近 80 条用于 prompt（存盘仍全量）。
 */
export function slimDigestForPropose(digest: SemanticDigest, maxTokens = 6000): SemanticDigest {
  const slim: SemanticDigest = { ...digest, chapterCandidates: [] }
  if (estimateTokens(JSON.stringify(slim)) <= maxTokens) return slim
  return { ...slim, unresolved: slim.unresolved.slice(-80) }
}

/** 压缩后重注入的参考提醒。 */
export function digestReminders(): string[] {
  return [
    '输出时请保持中文行以外内容不变（时间轴、序号、空行、BOM/CRLF）。',
    '非 fix-en 模式下英文参考行由程序保持原样。',
    '术语可参考知识库与参考资料，最终用法由你结合上下文判断。',
    '上一轮已保存的改动可继续修改或回退。'
  ]
}

/** 跨轮交接：R2 带 unresolved + confirmed + 拒绝聚类；SUMMARY 带章节图 + 台账。 */
export function handoffDigest(digest: SemanticDigest, target: 'R2' | 'SUMMARY'): SemanticDigest {
  if (target === 'R2') {
    return {
      ...digest,
      chapterCandidates: [],
      styleNotes: digest.styleNotes.slice(0, 4),
      stats: { ...digest.stats, chunksDone: 0, accepted: 0, rejected: 0 }
    }
  }
  return { ...digest, unresolved: [], recurringErrors: [], stats: { ...digest.stats, chunksDone: 0, accepted: 0, rejected: 0 } }
}