// @version 4.22.5

/** 必应两域名 + DuckDuckGo HTML 兜底；ck/a 跳转还原与相关性过滤。 */
import { DDG_TIMEOUT, MAX_RESULTS } from '../constants.js'
import { decodeEntities } from '../html.js'
import { isRelevant } from '../query.js'
import type { HttpClient } from '../http/client.js'
import { stripTags } from '../html.js'

export interface BingOptions {
  timeoutMs?: number
}

/** 还原 bing.com/ck/a?...&u=a1<base64> 跳转链为真实地址。 */
export function unwrapBingLink(url: string): string {
  if (!(url || '').includes('bing.com/ck/a')) return url
  try {
    const parsed = new URL(url)
    const value = parsed.searchParams.get('u') ?? ''
    if (value.startsWith('a1')) {
      let encoded = value.slice(2)
      encoded += '='.repeat((4 - (encoded.length % 4)) % 4)
      return Buffer.from(encoded, 'base64url').toString('utf8')
    }
  } catch {
    /* 保底返回原链 */
  }
  return url
}

/** Bing 结果抽取：b_algo 块里的标题/链接/摘要。 */
export function parseBing(page: string): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = []
  const re =
    /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)<\/li>/g
  let match: RegExpExecArray | null
  while ((match = re.exec(page || ''))) {
    const url = unwrapBingLink(decodeEntities(match[1]))
    const title = decodeEntities(stripTags(match[2])).trim()
    const snippetMatch = /<p[^>]*>([\s\S]*?)<\/p>/.exec(match[3])
    const snippet = snippetMatch ? decodeEntities(stripTags(snippetMatch[1])).trim() : ''
    if (title) out.push([title, url, snippet.slice(0, 220)])
    if (out.length >= MAX_RESULTS) break
  }
  return out
}

/** html.duckduckgo 结果抽取；uddg 重定向链还原为真实地址。 */
export function parseDdg(page: string): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = []
  const titles = page.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)
  const snippets = [...page.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)].map((item) =>
    stripTags(item[1])
  )
  let index = 0
  for (const match of titles) {
    let url = decodeEntities(match[1])
    try {
      const parsed = new URL(url, 'https://duckduckgo.com')
      url = parsed.searchParams.get('uddg') || url
    } catch {
      /* 保留原值 */
    }
    const title = decodeEntities(match[2]).trim()
    const snippet = index < snippets.length ? decodeEntities(snippets[index]).trim() : ''
    if (title) out.push([title, url, snippet.slice(0, 220)])
    index += 1
    if (out.length >= MAX_RESULTS) break
  }
  return out
}

export function bingUrl(query: string, host: string): string {
  const params = new URLSearchParams({ q: query, count: '8', setlang: 'zh-hans', mkt: 'zh-CN' })
  return `https://${host}/search?${params.toString()}`
}

export function ddgUrl(query: string): string {
  const params = new URLSearchParams({ q: query, kl: 'cn-zh' })
  return `https://html.duckduckgo.com/html/?${params.toString()}`
}

/** Bing 两域名 + DDG 兜底；结果做相关性与来源分级。 */
export async function bingHits(
  http: HttpClient,
  query: string,
  term: string,
  options: BingOptions = {}
): Promise<Array<[string, string, string]>> {
  let hits: Array<[string, string, string]> = []
  for (const host of ['cn.bing.com', 'www.bing.com']) {
    try {
      const response = await http.request(bingUrl(query, host), { timeoutMs: options.timeoutMs })
      const raw = parseBing(response.text)
      if (raw.length) {
        hits = raw
        break
      }
    } catch {
      continue
    }
  }
  if (!hits.length) {
    try {
      const response = await http.request(ddgUrl(query), {
        timeoutMs: Math.min(options.timeoutMs ?? DDG_TIMEOUT * 1000, DDG_TIMEOUT * 1000)
      })
      hits = parseDdg(response.text)
    } catch {
      hits = []
    }
  }
  return hits.filter(([title, , snippet]) => isRelevant(term, title, snippet))
}
