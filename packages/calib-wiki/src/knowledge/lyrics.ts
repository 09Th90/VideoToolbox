// @version 4.22.5

import type { LyricsLanguage, LyricsLicense } from './types.js'

const HEADING_RX = /^(={2,6})\s*(.+?)\s*\1\s*$/u
const LYRIC_HEAD = /(歌词|歌詞|lyrics?|作詞|text)/iu
const STOP_HEAD = /(参考|注释|外部链接|导航|画廊|音视频|试听|制作|credits?|staff|注释与链接)/iu
const CREDIT_RX = /^(作词|作曲|编曲|演唱|制作人|混音|母带|录音|和声|吉他|贝斯|鼓|弦乐|录音室|Lyrics by|Composed by|Arranged by|Vocals? by|Produced by|Mixed by|Mastered by)\s*[:：]/iu

function stripMarkup(line: string): string {
  let s = line
  s = s.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, ' ')
  s = s.replace(/<ref[^>]*\/>/gi, ' ')
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<[^>]+>/g, '')
  s = s.replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
  s = s.replace(/\{\{[^{}]*\}\}/g, ' ')
  s = s.replace(/'''?/g, '')
  s = s.replace(/^[\*#:;]+\s*/u, '')
  s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
  s = s.replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  return s.replace(/\s+/g, ' ').trim()
}

function detectLanguage(heading: string): string {
  if (/中文|汉语|国语|简体|繁體|Chinese|zh/i.test(heading)) return 'zh'
  if (/日文|日语|日本語|Japanese|ja/i.test(heading)) return 'ja'
  if (/英文|英语|English|en/i.test(heading)) return 'en'
  if (/韩文|韩语|한국어|Korean|ko/i.test(heading)) return 'ko'
  if (/罗马音|罗马字|Romaji|romaji/i.test(heading)) return 'romaji'
  return 'zh'
}

/** 找到 `{{...}}` 的配对结束位置；用于读取嵌套模板。 */
function templateEnd(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length - 1; i += 1) {
    if (text[i] === '{' && text[i + 1] === '{') {
      depth += 1
      i += 1
    } else if (text[i] === '}' && text[i + 1] === '}') {
      depth -= 1
      i += 1
      if (depth === 0) return i + 1
    }
  }
  return text.length
}

/** PRTS / BWIKI 常用 `{{Verse translation|head1=English|head2=中文|1=...|2=...}}`。 */
function extractVerseTranslation(wikitext: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const needle = '{{Verse translation'
  let from = 0
  while (from < wikitext.length) {
    const start = wikitext.indexOf(needle, from)
    if (start < 0) break
    const end = templateEnd(wikitext, start)
    const body = wikitext.slice(start + needle.length, end - 2)
    const params = new Map<string, string>()
    const re = /\|([A-Za-z0-9_]+)=([\s\S]*?)(?=\n\|[A-Za-z0-9_]+=|\}\}|$)/g
    for (const m of body.matchAll(re)) {
      const key = m[1]!
      const value = m[2] ?? ''
      if (!params.has(key)) params.set(key, value)
    }
    for (let i = 1; i <= 4; i += 1) {
      const head = params.get(`head${i}`) ?? ''
      const value = params.get(String(i)) ?? ''
      if (!value.trim()) continue
      const lang = detectLanguage(head)
      const lines = value
        .split(/\r?\n/)
        .map(stripMarkup)
        .map((x) => x.trim())
        .filter((x) => x.length > 0 && !CREDIT_RX.test(x) && !/^\|/.test(x))
      .filter((x) => !/^\{\{|\}\}$/.test(x) && !/^(head\d+|[12])=/.test(x))
      if (lines.length >= 4) out[lang] = [...(out[lang] ?? []), ...lines]
    }
    from = end
  }
  return out
}


/** 从正文中移除指定模板块，避免标题段解析把模板参数当歌词。 */
function removeTemplateBlocks(text: string, needle: string): string {
  let out = ''
  let from = 0
  for (;;) {
    const start = text.indexOf(needle, from)
    if (start < 0) {
      out += text.slice(from)
      break
    }
    out += text.slice(from, start)
    const end = templateEnd(text, start)
    from = end
  }
  return out
}

/**
 * 从 wikitext 中抽逐行歌词。只接受 `== 歌词 ==` / `== Lyrics ==`
 * 之类的段落；没有段落标题的页面不猜，避免把角色台词当歌词。
 */
export function extractLyrics(wikitext: string): Record<string, string[]> {
  const lines = removeTemplateBlocks(wikitext, '{{Verse translation').split(/\r?\n/)
  const out: Record<string, string[]> = {}
  let current: string | null = null
  let buf: string[] = []

  const flush = () => {
    if (!current) return
    const cleaned = buf
      .map(stripMarkup)
      .flatMap((x) => x.split(/\n+/))
      .map((x) => x.trim())
      .filter((x) => x.length > 0 && !CREDIT_RX.test(x) && !/^\|/.test(x))
      .filter((x) => !/^\{\{|\}\}$/.test(x) && !/^(head\d+|[12])=/.test(x))
      .filter((x) => !/^(align|style|colspan|rowspan)\s*=/i.test(x))
    if (cleaned.length >= 4) {
      const prev = out[current] ?? []
      out[current] = [...prev, ...cleaned]
    }
    buf = []
  }

  for (const raw of lines) {
    const h = raw.match(HEADING_RX)
    if (h) {
      flush()
      const title = stripMarkup(h[2] ?? '')
      if (LYRIC_HEAD.test(title) && !STOP_HEAD.test(title)) {
        current = detectLanguage(title)
      } else {
        current = null
      }
      continue
    }
    if (current) buf.push(raw)
  }
  flush()

  // 合并同语言多个段落，去重保序。
  for (const [k, v] of Object.entries(out)) {
    out[k] = v.filter((x, i) => v.indexOf(x) === i)
  }
  for (const [lang, lines] of Object.entries(extractVerseTranslation(wikitext))) {
    out[lang] = [...(out[lang] ?? []), ...lines].filter((x, i, arr) => arr.indexOf(x) === i)
  }
  return out
}

export function makeLanguage(
  lines: string[],
  source: string,
  license: LyricsLicense,
  retrieved: string,
  version?: string,
): LyricsLanguage {
  return { lines, lineCount: lines.length, source, license, retrieved, ...(version ? { version } : {}) }
}
