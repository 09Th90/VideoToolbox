// @version 4.22.5

/**
 * 双语字幕拆分：把「一个 cue 里同时装了原文和译文」的文本按语种切开。
 *
 * 外部载入的 SRT（本应用「原文在上 / 译文在上」排布保存的、或校准产物）每条正文
 * 是两行：一行原文、一行译文。解析器只把整个正文块拼成一个 text，表格就会把两种
 * 语言全堆在原文一列、译文列永远是空的。
 *
 * 分两步：
 *   1. 整表定方向 —— 先拿绝大多数「一眼能认出语种」的条目投票，确认这份字幕是不是
 *      双语、译文在上还是在下；
 *   2. 逐条落位 —— 已确认双语时，两行条目一律按文件方向拆开。日语侧没有假名的条目
 *      （`[音楽]`、`。`、纯汉字姓名）单看字符集和中文分不开，只有靠整表方向才能归位；
 *      没确认双语的文件仍走逐行判语种，避免把中文折行误拆成两列。
 */
import type { CueDto } from './types'

export type SubtitleScript = 'han' | 'kana' | 'hangul' | 'latin' | 'other'

/** 双语文件的排布方向：译文在上 / 原文在上。 */
export type BilingualDirection = 'translation-top' | 'source-top'

const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/
const HANGUL_RE = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const LATIN_RE = /[A-Za-z\u00c0-\u024f]/

/** 单行语种：假名 > 谚文 > 汉字 > 拉丁；带中文书名号的英文行仍判为汉字，宁可不拆。 */
export function scriptOfLine(line: string): SubtitleScript {
  const text = String(line ?? '')
  if (KANA_RE.test(text)) return 'kana'
  if (HANGUL_RE.test(text)) return 'hangul'
  if (HAN_RE.test(text)) return 'han'
  if (LATIN_RE.test(text)) return 'latin'
  return 'other'
}

/** 目标语言 → 译文语种；'简体中文' / '繁体中文' 都按汉字处理。 */
export function scriptOfTarget(target: string | undefined): SubtitleScript | null {
  const text = String(target ?? '').trim()
  if (!text) return null
  if (text.includes('中文') || text.includes('汉语')) return 'han'
  if (text.includes('英语') || text.includes('英文')) return 'latin'
  if (text.includes('日语') || text.includes('日文')) return 'kana'
  if (text.includes('韩语') || text.includes('韩文')) return 'hangul'
  return null
}

/** 正文按行切干净（去首尾空白与空行）。 */
function cleanLines(text: string): string[] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * 整表判定双语方向：只统计「恰好两行、两侧语种不同、且有一侧是目标语言」的条目，
 * 再看哪种「语种组合」占绝对多数（例如 97% 都是 `han|kana`）。
 *
 * 用组合而不是单票：中文条目里夹英文单词的零散条目凑不成多数派，不会被误判成双语；
 * 短片头只有 3 条能投票时也能定方向。
 */
export function detectBilingualDirection(
  cues: readonly CueDto[],
  target?: string
): BilingualDirection | null {
  const want = scriptOfTarget(target)
  if (!want) return null

  const pairs = new Map<string, number>()
  let total = 0
  for (const cue of cues) {
    if (String(cue.translated ?? '').trim()) continue
    const lines = cleanLines(cue.text ?? '')
    if (lines.length !== 2) continue
    const head = scriptOfLine(lines[0])
    const tail = scriptOfLine(lines[1])
    if (head === 'other' || tail === 'other' || head === tail) continue
    // 目标语言必须落在其中一侧，否则这条说明不了「译文在上还是在下」。
    if (head !== want && tail !== want) continue
    const key = `${head}|${tail}`
    pairs.set(key, (pairs.get(key) ?? 0) + 1)
    total += 1
  }

  if (total < 3) return null
  let bestKey = ''
  let bestCount = 0
  for (const [key, count] of pairs) {
    if (count > bestCount) {
      bestKey = key
      bestCount = count
    }
  }
  if (bestCount < total * 0.75) return null
  return bestKey.startsWith(`${want}|`) ? 'translation-top' : 'source-top'
}

/**
 * 把一条 cue 的正文行拆成原文 / 译文两组；不是「一原文 + 一译文」结构时返回 null。
 * 只在两组各自语种一致、且两组语种不同（都不是 other）时才拆。
 */
export function splitBilingualLines(
  lines: readonly string[]
): { source: string; translated: string } | null {
  const clean = lines.map((line) => String(line ?? '').trim()).filter(Boolean)
  if (clean.length < 2) return null

  const head = scriptOfLine(clean[0])
  if (head === 'other') return null

  // 第一处语种变化即切点；切点必须在中间（第 0 行之后、末行之前或末行）。
  let cut = -1
  for (let index = 1; index < clean.length; index += 1) {
    if (scriptOfLine(clean[index]) !== head) {
      cut = index
      break
    }
  }
  if (cut < 1) return null

  const tail = scriptOfLine(clean[cut])
  if (tail === 'other' || tail === head) return null
  // 切点之后必须全部同语种，否则不是干净的「原文 + 译文」两段。
  for (let index = cut + 1; index < clean.length; index += 1) {
    if (scriptOfLine(clean[index]) !== tail) return null
  }

  return {
    source: clean.slice(0, cut).join('\n'),
    translated: clean.slice(cut).join('\n')
  }
}

/**
 * 单条拆分：已有译文、或不像双语条目时原样返回（同一个对象，便于调用方计数）。
 *
 * `direction` 为整表判定结果；有方向时两行条目直接按方向落位，不再逐行判语种。
 */
export function splitBilingualCue(
  cue: CueDto,
  target?: string,
  direction?: BilingualDirection | null
): CueDto {
  if (String(cue.translated ?? '').trim()) return cue
  const lines = cleanLines(cue.text ?? '')

  if (direction && lines.length === 2) {
    const [top, bottom] = lines
    return direction === 'translation-top'
      ? { ...cue, text: bottom, translated: top }
      : { ...cue, text: top, translated: bottom }
  }

  const split = splitBilingualLines(lines)
  if (!split) return cue

  const headScript = scriptOfLine(split.source)
  const tailScript = scriptOfLine(split.translated)
  const want = scriptOfTarget(target)
  // 目标语言落在上一组：说明「译文在上、原文在下」，反过来落位。
  if (want && want === headScript && want !== tailScript) {
    return { ...cue, text: split.translated, translated: split.source }
  }
  return { ...cue, text: split.source, translated: split.translated }
}

/** 整表拆分，同时返回拆开的条数（0 表示本来就是单语字幕或不认识的结构）。 */
export function splitBilingualCues(
  cues: readonly CueDto[],
  target?: string
): { cues: CueDto[]; split: number } {
  const direction = detectBilingualDirection(cues, target)
  let split = 0
  const next = cues.map((cue) => {
    const fixed = splitBilingualCue(cue, target, direction)
    if (fixed !== cue) split += 1
    return fixed
  })
  return { cues: next, split }
}
