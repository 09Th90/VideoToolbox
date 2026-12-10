// @version 4.22.5

/** wikitext -> 可读文本（原版 `_wikitext_to_text` / `_flatten_template` 逐行移植）。 */
import { MAX_FETCH_CHARS } from './constants.js'

const FIELD_RE =
  /\|+\s*(名称|中文名|中文译名|官方名|英文名|日文名|韩文名|全名|真名|别名|角色名|机体名称|干员名|代号|职业|阵营|所属势力|所属|分类)\s*=\s*([^\n|]{1,80})/g

/** 长模板（条目主体常写在模板参数里）保留参数值，短模板由调用方删掉。 */
function flattenTemplate(inner: string): string {
  const out: string[] = []
  for (const part of inner.split(/\s*\|+\s*/).slice(1)) {
    let value: string
    const eq = part.indexOf('=')
    if (eq < 0) {
      value = part.trim()
    } else {
      value = part.slice(eq + 1).trim()
    }
    value = value.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1')
    if (value.length >= 12 && !/^(https|#|\{\{)/i.test(value)) out.push(value)
  }
  return `\n${out.join('\n')}\n`
}

function extractFields(wikitext: string): Array<[string, string]> {
  const fields: Array<[string, string]> = []
  const seen = new Set<string>()
  FIELD_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FIELD_RE.exec(wikitext || ''))) {
    const key = match[1]
    const value = match[2]
      .replace(/^\[\[[^\]]*\|/, '')
      .replace(/\]+$/, '')
      .trim()
    if (!value || value.includes('{{') || value.includes('}}')) continue
    const dedupeKey = `${key}\u0000${value}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    fields.push([key, value])
  }
  return fields
}

/** wikitext -> 可读文本：先抽 infobox 高价值字段，再温和剥离标记。 */
export function wikitextToText(wikitext: string, limit = MAX_FETCH_CHARS): string {
  const fields = extractFields(wikitext)
  let body = wikitext || ''
  body = body.replace(/<!--[\s\S]*?-->/g, ' ')
  body = body.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, ' ')
  body = body.replace(/<[^>]+>/g, ' ')
  body = body.replace(/\{\|[\s\S]*?^\s*\|\}/gm, ' ') // 整块表格
  body = body.replace(/\{\{#widget:[\s\S]*?\}\}/gi, ' ')
  body = body.replace(/\{\{#invoke:[\s\S]*?\}\}/gi, ' ')

  const replaceTemplate = (match: string, inner: string): string => {
    if (inner.includes('\n') || inner.length > 300) return flattenTemplate(inner)
    return ' '
  }
  for (let i = 0; i < 4; i += 1) {
    body = body.replace(/\{\{([^{}]*)\}\}/g, replaceTemplate)
  }
  body = body.replace(/\[\[(?:文件|File|Image):[^\]]*\]\]/gi, ' ')
  body = body.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1')
  body = body.replace(/''+/g, '')
  body = body.replace(/^\s*[|!].*$/gm, '')
  body = body.replace(/={2,}\s*(.*?)\s*={2,}/g, '\n〔$1〕\n')
  body = body.replace(/[ \t]+/g, ' ')
  body = body.replace(/\n{3,}/g, '\n\n').trim()
  const head = fields
    .slice(0, 12)
    .map(([key, value]) => `${key}：${value}`)
    .join('；')
  const text = head ? `${head}\n\n${body}` : body
  return text.slice(0, limit)
}
