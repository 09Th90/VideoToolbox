
/** MediaWiki API 客户端（检索 / wikitext / 分类成员 / 前缀），对齐原版两处实现。 */
import { MAX_RESULTS } from './constants.js'
import { titleRank } from './query.js'
import type { SiteSpec } from './types.js'
import type { HttpClient } from './http/client.js'
import { MW_HOSTS } from './sites.js'

export interface MwOptions {
  referer?: string
  timeoutMs?: number
  formatVersion?: 1 | 2
  pauseMs?: number
  maxBytes?: number
}

function apiUrl(api: string, params: Record<string, string | number | undefined>, formatVersion: 1 | 2): string {
  const query = new URLSearchParams()
  query.set('format', 'json')
  query.set('formatversion', String(formatVersion))
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
  }
  return `${api}?${query.toString()}`
}

/** 从 URL 推导 (api, title)。支持 /w/<title>、/wiki/<title>、/<site>/<title>。 */
export function mwTarget(spec: SiteSpec | null, rawUrl: string): { api: string; title: string } {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { api: '', title: '' }
  }
  const host = (url.hostname || '').toLowerCase()
  const path = decodeURIComponent(url.pathname || '')
  if (host in MW_HOSTS) {
    const [api] = MW_HOSTS[host]
    const match = /^\/(?:w|wiki)\/(.*)$/i.exec(path)
    const title = (match ? match[1] : path.replace(/^\/+/, '')).replace(/^\/+|\/+$/g, '')
    return { api, title }
  }
  if (host === 'wiki.biligame.com') {
    const parts = path.split('/').filter(Boolean)
    const site = parts[0] ?? ''
    const title = parts.slice(1).join('/')
    if (site && title) return { api: `https://wiki.biligame.com/${site}/api.php`, title }
  }
  return { api: spec?.api ?? '', title: '' }
}

/** 把 MediaWiki search snippet 里的 wiki 标记压成可读文本。 */
export function cleanWikiInline(text: string): string {
  let value = (text || '').replace(/<[^>]+>/g, ' ')
  value = value.replace(/\[\[(?:文件|File|Image):[^\]]*\]\]/gi, ' ')
  value = value.replace(/\{\{[^{}]*\}\}/g, ' ')
  value = value.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1')
  value = value.replace(/={2,}\s*(.*?)\s*={2,}/g, '$1')
  value = value.replace(/[|]+\s*/g, ' ')
  return value.replace(/\s+/g, ' ').trim()
}

interface MwSearchResponse {
  query?: { search?: Array<{ title?: string; snippet?: string }> }
}

/** 站内搜索：返回 [{title, snippet}]，按标题匹配度重排。 */
export async function mwSearch(
  http: HttpClient,
  api: string,
  term: string,
  options: MwOptions = {}
): Promise<Array<{ title: string; snippet: string }>> {
  if (!api) return []
  const url = apiUrl(
    api,
    { action: 'query', list: 'search', srsearch: term, srlimit: MAX_RESULTS },
    options.formatVersion ?? 2
  )
  const data = await http.getJson<MwSearchResponse>(url, {
    referer: options.referer,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes
  })
  const raw = data.query?.search ?? []
  const out = raw
    .filter((item) => item.title)
    .map((item) => ({ title: String(item.title ?? ''), snippet: cleanWikiInline(String(item.snippet ?? '')) }))
  out.sort((a, b) => titleRank(a.title, term) - titleRank(b.title, term))
  return out.slice(0, MAX_RESULTS)
}

interface MwParseResponse {
  parse?: { wikitext?: string | { '*'?: string } }
}

interface MwRevisionsResponse {
  query?: { pages?: Record<string, unknown> | Array<Record<string, unknown>> }
}

/** 取页面源码：优先 parse（BWIKI 可能返回 {"*": ...}），失败回退 revisions。 */
export async function mwWikitext(
  http: HttpClient,
  api: string,
  title: string,
  options: MwOptions = {}
): Promise<string> {
  if (!api || !title) return ''
  const url = apiUrl(api, { action: 'parse', page: title, prop: 'wikitext', redirects: 1 }, options.formatVersion ?? 1)
  const data = await http.getJson<MwParseResponse>(url, {
    referer: options.referer,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes
  })
  let wikitext = data.parse?.wikitext
  if (wikitext && typeof wikitext === 'object') wikitext = wikitext['*'] ?? ''
  if (typeof wikitext === 'string' && wikitext.trim()) return wikitext

  const fallback = apiUrl(
    api,
    { action: 'query', prop: 'revisions', titles: title, rvprop: 'content', rvslots: 'main', redirects: 1 },
    options.formatVersion ?? 1
  )
  const revisions = await http.getJson<MwRevisionsResponse>(fallback, {
    referer: options.referer,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes
  })
  const pages = revisions.query?.pages
  const list = Array.isArray(pages) ? pages : pages && typeof pages === 'object' ? Object.values(pages) : []
  for (const page of list as Array<Record<string, unknown>>) {
    const revisionsList = (page.revisions as Array<Record<string, unknown>> | undefined) ?? [{}]
    const first = revisionsList[0] ?? {}
    const slots = (first.slots as Record<string, Record<string, unknown>> | undefined) ?? {}
    const main = slots.main ?? {}
    const content = main.content ?? main['*'] ?? first['*'] ?? ''
    if (typeof content === 'string' && content.trim()) return content
  }
  return ''
}

interface MwBatchRevisionsResponse {
  query?: {
    normalized?: Array<{ from?: string; to?: string }>
    redirects?: Array<{ from?: string; to?: string }>
    pages?: Record<string, unknown> | Array<Record<string, unknown>>
  }
}

/**
 * 批量拉取页面源码（每次最多 50 个标题，默认 25），把 N 次串行请求压成 ~N/25 次。
 * 自动处理 normalized / redirects 映射，返回的 Map 键始终为调用方传入的原始标题。
 */
export async function mwWikitextBatch(
  http: HttpClient,
  api: string,
  titles: string[],
  options: MwOptions & { chunkSize?: number } = {}
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (!api || !titles.length) return result
  const unique = [...new Set(titles.map((t) => t.trim()).filter(Boolean))]
  const chunkSize = Math.max(1, Math.min(50, options.chunkSize ?? 25))
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize)
    const url = apiUrl(
      api,
      {
        action: 'query',
        prop: 'revisions',
        titles: chunk.join('|'),
        rvprop: 'content',
        rvslots: 'main',
        redirects: 1,
      },
      options.formatVersion ?? 1
    )
    const data = await http.getJson<MwBatchRevisionsResponse>(url, {
      referer: options.referer,
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes,
    })
    const query = data.query
    if (!query) continue
    const normMap = new Map<string, string>()
    for (const n of query.normalized ?? []) {
      if (n.from && n.to) normMap.set(n.from, n.to)
    }
    const redirMap = new Map<string, string>()
    for (const r of query.redirects ?? []) {
      if (r.from && r.to) redirMap.set(r.from, r.to)
    }
    const pages = query.pages
    const list = Array.isArray(pages) ? pages : pages && typeof pages === 'object' ? Object.values(pages) : []
    const contentByTitle = new Map<string, string>()
    for (const page of list as Array<Record<string, unknown>>) {
      const pageTitle = typeof page.title === 'string' ? page.title : ''
      if (!pageTitle || 'missing' in page) continue
      const revisionsList = (page.revisions as Array<Record<string, unknown>> | undefined) ?? []
      const first = revisionsList[0] ?? {}
      const slots = (first.slots as Record<string, Record<string, unknown>> | undefined) ?? {}
      const main = slots.main ?? {}
      const content = main.content ?? main['*'] ?? first['*'] ?? ''
      if (typeof content === 'string' && content.trim()) contentByTitle.set(pageTitle, content)
    }
    for (const orig of chunk) {
      let resolved = normMap.get(orig) ?? orig
      const seen = new Set<string>()
      while (redirMap.has(resolved) && !seen.has(resolved)) {
        seen.add(resolved)
        resolved = redirMap.get(resolved)!
      }
      const text = contentByTitle.get(resolved) ?? contentByTitle.get(orig)
      if (text) result.set(orig, text)
    }
  }
  return result
}

interface MwCategoryResponse {
  query?: { categorymembers?: Array<{ title?: string }> }
  continue?: { cmcontinue?: string }
}

/** 分类下全部页面标题（不含子分类）；分页到底。 */
export async function categoryMembers(
  http: HttpClient,
  api: string,
  category: string,
  options: MwOptions = {}
): Promise<string[]> {
  const out: string[] = []
  let cont: string | undefined
  for (let page = 0; page < 50; page += 1) {
    const url = apiUrl(
      api,
      { action: 'query', list: 'categorymembers', cmtitle: category, cmlimit: 500, cmnamespace: 0, cmcontinue: cont },
      options.formatVersion ?? 1
    )
    const data = await http.getJson<MwCategoryResponse>(url, {
      referer: options.referer,
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes
    })
    if (!data || Object.keys(data).length === 0) break
    for (const item of data.query?.categorymembers ?? []) {
      if (item.title) out.push(item.title)
    }
    cont = data.continue?.cmcontinue
    if (!cont) break
  }
  return out
}

interface MwAllPagesResponse {
  query?: { allpages?: Array<{ title?: string }> }
  continue?: { apcontinue?: string }
}

/** 按标题前缀取页面（如 `名词注释/`、`世界观/`）。 */
export async function allPagesPrefix(
  http: HttpClient,
  api: string,
  prefix: string,
  options: MwOptions & { maxPages?: number } = {}
): Promise<string[]> {
  const out: string[] = []
  let cont: string | undefined
  for (let page = 0; page < (options.maxPages ?? 20); page += 1) {
    const url = apiUrl(
      api,
      { action: 'query', list: 'allpages', apprefix: prefix, aplimit: 500, apnamespace: 0, apcontinue: cont },
      options.formatVersion ?? 1
    )
    const data = await http.getJson<MwAllPagesResponse>(url, {
      referer: options.referer,
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes
    })
    if (!data || Object.keys(data).length === 0) break
    for (const item of data.query?.allpages ?? []) {
      if (item.title) out.push(item.title)
    }
    cont = data.continue?.apcontinue
    if (!cont) break
  }
  return out
}
