// @version 4.22.5

/** HTML 清洗（对齐原版 `_strip_html` / `_focus_text` / `_fetch_html` 的元信息抽取）。 */
import { MAX_FETCH_CHARS } from './constants.js'

const RE_SCRIPT = /<(script|style|noscript)\b[\s\S]*?<\/\1>/gi
const RE_BLOCK = /<br\s*\/?>|<\/p>|<\/li>|<\/h\d>|<\/div>|<\/tr>/gi
const RE_TAG = /<[^>]+>/g
const RE_WS = /[ \t\r\f\v]+/g
const RE_ML = /\n{2,}/g
const RE_META = /<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]*content=["']([\s\S]*?)["']/gi
const RE_TITLE = /<title[^>]*>([\s\S]*?)<\/title>/i

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  times: '×',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™'
}

/** 常用 HTML 实体解码（命名 + 十进制/十六进制）。 */
export function decodeEntities(text: string): string {
  return (text || '').replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match
  })
}

/** 只去标签，不做空白归一（对齐原版 `_RE_TAG.sub` 的用法）。 */
export function stripTags(text: string): string {
  return (text || '').replace(RE_TAG, '')
}

/** 去脚本/标签、块级换行、实体还原、空白归一。 */
export function stripHtml(text: string): string {
  let value = (text || '').replace(RE_SCRIPT, ' ')
  value = value.replace(RE_BLOCK, '\n')
  value = value.replace(RE_TAG, '')
  value = decodeEntities(value)
  value = value.replace(RE_WS, ' ')
  return value.replace(RE_ML, '\n').trim()
}

/** 按关键词位置取正文窗口；关键词都不在时取头部。 */
export function focusText(text: string, keywords: string[] = [], limit = MAX_FETCH_CHARS): string {
  const value = text || ''
  if (value.length <= limit) return value
  for (const raw of keywords) {
    const keyword = (raw || '').trim()
    if (keyword.length < 2) continue
    const index = value.indexOf(keyword)
    if (index >= 0) {
      const start = Math.max(0, index - Math.floor(limit / 3))
      const end = Math.min(value.length, start + limit)
      const head = start ? '…（前文省略）' : ''
      const tail = end < value.length ? '…（后文省略）' : ''
      return `${head}\n${value.slice(start, end)}${tail}`
    }
  }
  return value.slice(0, limit) + (value.length > limit ? '…（后文省略）' : '')
}

export function extractTitle(page: string): string {
  const match = RE_TITLE.exec(page || '')
  return match ? decodeEntities(match[1]).trim() : ''
}

export function extractDescription(page: string): string {
  RE_META.lastIndex = 0
  const match = RE_META.exec(page || '')
  return match ? decodeEntities(match[1]).trim() : ''
}
