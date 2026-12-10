// @version 4.22.5

/** 站内优先检索编排（MediaWiki / fz / 库街区 / 森空岛 / site: 兜底）。 */
import { BING_TIMEOUT, SITE_TIMEOUT_MS } from './constants.js'
import { hostKey, tierOf } from './query.js'
import { WORK_SITES } from './sites.js'
import type { RawHit } from './types.js'
import type { HttpClient } from './http/client.js'
import { mwSearch } from './mediawiki.js'
import { bingHits } from './providers/bing.js'
import { fzTitles } from './providers/fz.js'
import { kuroSearch } from './providers/kuro.js'
import { sklandSearch } from './providers/skland.js'

/** url 模板里的 {title} 用与原版一致的 quote(safe="/") 填充。 */
export function fillTitle(template: string, title: string): string {
  const quoted = encodeURIComponent(title)
    .replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%2F/g, '/')
  return template.replace('{title}', quoted)
}

/** 站内优先检索：MediaWiki 直查 + fz sitemap 索引 + SPA 的 site: 兜底。 */
export async function siteHits(
  http: HttpClient,
  work: string,
  term: string,
  timeoutMs = BING_TIMEOUT * 1000
): Promise<RawHit[]> {
  const hits: RawHit[] = []
  const siteTimeout = Math.min(timeoutMs || BING_TIMEOUT * 1000, SITE_TIMEOUT_MS)
  for (const site of WORK_SITES[work] ?? []) {
    try {
      if (site.kind === 'mediawiki') {
        const found = await mwSearch(http, site.api ?? '', term, { referer: site.referer, timeoutMs: siteTimeout })
        for (const item of found) {
          hits.push({
            title: item.title,
            url: fillTitle(site.page ?? '', item.title),
            snippet: item.snippet,
            tier: '维基',
            source: site.name
          })
        }
      } else if (site.kind === 'fz') {
        for (const [title, url] of await fzTitles(http, term, { timeoutMs: siteTimeout })) {
          hits.push({ title, url, snippet: '', tier: '维基', source: site.name })
        }
      } else if (site.kind === 'kuro') {
        hits.push(...(await kuroSearch(http, site, term, { timeoutMs: siteTimeout })))
      } else if (site.kind === 'skland') {
        hits.push(...(await sklandSearch(http, site, term, { timeoutMs: siteTimeout })))
      } else if (site.kind === 'spa') {
        const host = site.host ?? ''
        if (host) {
          // Bing 经常忽略 site: 限定，必须再按域名过滤，否则别站结果会被错标来源。
          const found = await bingHits(http, `site:${host} ${term}`, term, { timeoutMs: siteTimeout })
          for (const [title, url, snippet] of found) {
            let resolved: URL
            try {
              resolved = new URL(url)
            } catch {
              continue
            }
            if (hostKey(resolved.hostname) === hostKey(host)) {
              hits.push({ title, url, snippet, tier: tierOf(url), source: site.name })
            }
          }
        }
      }
    } catch {
      continue
    }
  }
  return hits
}
