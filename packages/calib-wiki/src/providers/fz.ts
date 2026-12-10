// @version 4.22.5

/** fz.wiki sitemap 标题索引（正文客户端渲染，只有发现能力）。 */
import { MAX_RESULTS } from '../constants.js'
import { decodeEntities } from '../html.js'
import { titleRank } from '../query.js'
import type { HttpClient } from '../http/client.js'

export interface FzOptions {
  timeoutMs?: number
  limit?: number
}

const CACHE_TTL_MS = 600_000
let cache: { at: number; items: Array<[string, string]> } = { at: 0, items: [] }

/** 测试隔离用。 */
export function resetFzCache(): void {
  cache = { at: 0, items: [] }
}

/** 用 fz.wiki 的 sitemap 做标题索引；失败也记时间，避免每次请求都重试 2MB。 */
export async function fzTitles(http: HttpClient, term: string, options: FzOptions = {}): Promise<Array<[string, string]>> {
  const now = Date.now()
  if (now - cache.at > CACHE_TTL_MS) {
    try {
      const response = await http.request('https://www.fz.wiki/sitemap.xml', { timeoutMs: options.timeoutMs })
      const items: Array<[string, string]> = []
      for (const loc of response.text.match(/<loc>(.*?)<\/loc>/g) ?? []) {
        const raw = loc.replace(/^<loc>|<\/loc>$/g, '')
        const decoded = decodeEntities(raw)
        let url: URL
        try {
          url = new URL(decoded)
        } catch {
          continue
        }
        if (url.pathname.includes('/wiki/')) {
          let title = ''
          try {
            title = decodeURIComponent(url.pathname.split('/wiki/', 2)[1] ?? '')
          } catch {
            continue
          }
          if (title) items.push([title, decoded])
        }
      }
      cache = { at: now, items }
    } catch {
      cache = { at: now, items: [] }
    }
  }
  const lowered = term.toLowerCase()
  const hits = cache.items.filter(([title]) => title.toLowerCase().includes(lowered))
  // 同等相关度下短标题优先：避免子页挤掉主条目
  hits.sort((a, b) => {
    const rank = titleRank(a[0], term) - titleRank(b[0], term)
    return rank !== 0 ? rank : a[0].length - b[0].length
  })
  return hits.slice(0, options.limit ?? MAX_RESULTS)
}
