// @version 4.22.5

/** 对外工具工厂：search / fetch / searchStructured / fetchStructured（对应原版 make_tools）。 */
import { BING_TIMEOUT, CACHE_TTL_MS, DEFAULT_TIMEOUT_MS, MAX_TOTAL_HITS } from './constants.js'
import { formatResults, cleanQuery, dedupe, sortHits, tierKeyOf, tierOf } from './query.js'
import type { FetchPayload, RawHit, SearchHit } from './types.js'
import { HttpClient } from './http/client.js'
import { fetchHtmlPage, fetchMediawiki, siteOf } from './fetch.js'
import { bingHits, unwrapBingLink } from './providers/bing.js'
import { sklandDetail } from './providers/skland.js'
import { siteHits } from './search.js'

export interface WikiToolsOptions {
  work?: string
  timeoutMs?: number
  proxy?: string
  http?: HttpClient
  log?: (message: string) => void
  now?: () => number
  cacheTtlMs?: number
}

export interface WikiTools {
  search(query: string): Promise<string>
  fetch(url: string): Promise<string>
  searchStructured(query: string): Promise<SearchHit[]>
  fetchStructured(url: string): Promise<FetchPayload>
}

interface CacheEntry<T> {
  at: number
  value: T
}

function readCache<T>(cache: Map<string, CacheEntry<T>>, key: string, ttl: number, now: number): T | undefined {
  const entry = cache.get(key)
  if (!entry) return undefined
  if (now - entry.at > ttl) {
    cache.delete(key)
    return undefined
  }
  return entry.value
}

function writeCache<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T, now: number): void {
  cache.set(key, { at: now, value })
  if (cache.size > 500) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 100)
    for (const [entryKey] of oldest) cache.delete(entryKey)
  }
}

/** 返回 {search, fetch, searchStructured, fetchStructured}；所有网络异常都不打断校准主流程。 */
export function createWikiTools(options: WikiToolsOptions = {}): WikiTools {
  const work = options.work ?? ''
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const ttl = options.cacheTtlMs ?? CACHE_TTL_MS
  const now = options.now ?? (() => Date.now())
  const http = options.http ?? new HttpClient({ timeoutMs, proxy: options.proxy })
  const log = options.log ?? (() => {})
  const textCache = new Map<string, CacheEntry<string>>()
  const hitsCache = new Map<string, CacheEntry<RawHit[]>>()
  const pageCache = new Map<string, CacheEntry<FetchPayload>>()

  async function hitsFor(query: string): Promise<RawHit[]> {
    const [currentWork, term] = cleanQuery(query, work)
    const key = `s|${currentWork}|${term}`
    const cached = readCache(hitsCache, key, ttl, now())
    if (cached) return cached
    let hits: RawHit[] = []
    try {
      hits = await siteHits(http, currentWork, term, timeoutMs)
      if (hits.length) log(`  · 站内检索「${term}」命中 ${hits.length} 条（${currentWork || '通用'}）`)
    } catch (error) {
      log(`  · 站内检索失败：${(error as Error).name}`)
    }
    try {
      const query2 = currentWork ? `${currentWork} ${term}`.trim() : term
      const found = await bingHits(http, query2, term, { timeoutMs })
      for (const [title, url, snippet] of found) {
        hits.push({ title, url, snippet, tier: tierOf(url), source: 'Bing' })
      }
    } catch (error) {
      log(`  · Bing 检索失败：${(error as Error).name}`)
    }
    const ordered = sortHits(dedupe(hits), term).slice(0, MAX_TOTAL_HITS)
    writeCache(hitsCache, key, ordered, now())
    return ordered
  }

  async function search(query: string): Promise<string> {
    const q = String(query ?? '').trim().slice(0, 160)
    if (!q) return '查询失败：query 为空'
    const [currentWork, term] = cleanQuery(q, work)
    const key = `t|${currentWork}|${term}`
    const cached = readCache(textCache, key, ttl, now())
    if (cached) return cached
    const hits = await hitsFor(q)
    const text = hits.length
      ? formatResults(q, currentWork, term, hits)
      : `搜索「${q}」（核心词：${term}）失败（网络不通或全部引擎无结果），请勿臆改。`
    writeCache(textCache, key, text, now())
    return text
  }

  async function searchStructured(query: string): Promise<SearchHit[]> {
    const q = String(query ?? '').trim().slice(0, 160)
    if (!q) return []
    let hits: RawHit[]
    try {
      hits = await hitsFor(q)
    } catch {
      return []
    }
    const [, term] = cleanQuery(q, work)
    const key = term.replace(/\s+/g, '').toLowerCase()
    return hits.map((hit) => ({
      title: String(hit.title ?? ''),
      url: String(hit.url ?? ''),
      tier: tierKeyOf(hit.url),
      snippet: String(hit.snippet ?? ''),
      exact: Boolean(key) && hit.title.replace(/\s+/g, '').toLowerCase() === key
    }))
  }

  async function fetchStructured(rawUrl: string): Promise<FetchPayload> {
    let url = String(rawUrl ?? '').trim()
    if (!/^https?:\/\//i.test(url)) throw new Error('只允许 http/https 链接')
    url = unwrapBingLink(url)
    const key = `f|${url.slice(0, 300)}`
    const cached = readCache(pageCache, key, ttl, now())
    if (cached) return cached

    const spec = siteOf(url)
    const keywords: string[] = []
    let path = ''
    try {
      path = decodeURIComponent(new URL(url).pathname)
    } catch {
      path = ''
    }
    for (const segment of path.split('/')) {
      if (segment.length >= 2 && !/\.(?:php|html?|js|css)$/i.test(segment)) keywords.push(segment)
    }

    let payload: FetchPayload | null = null
    // 森空岛条目：公开签名接口能直接给正文（documentMap），不必抓 SPA 壳
    const sklandMatch = /^https:\/\/wiki\.skland\.com\/[^/]+\/item\/(\d+)/.exec(url)
    if (sklandMatch) {
      const body = await sklandDetail(http, sklandMatch[1], { timeoutMs })
      if (body) {
        const text = `【森空岛WIKI｜条目正文（公开接口）】\n${body}`
        payload = { url, status: 200, bytes: Buffer.byteLength(text), text }
      }
    }
    if (!payload && spec?.kind === 'mediawiki') {
      const page = await fetchMediawiki(http, spec, url, timeoutMs)
      if (page.text) payload = { url, status: page.status, bytes: page.bytes, text: page.text }
    }
    if (!payload) {
      const page = await fetchHtmlPage(http, url, spec, timeoutMs, keywords)
      // 404/5xx 不是条目正文：交给 Python 兜底再试，避免把错误页当证据。
      if (page.status >= 400) throw new Error(`HTTP ${page.status}`)
      const text = page.text ? `页面 ${page.finalUrl}\n${page.text}` : ''
      if (text) payload = { url, status: page.status, bytes: page.bytes, text }
    }
    if (!payload) payload = { url, status: 200, bytes: 0, text: `页面 ${url} 没有可提取正文。` }
    writeCache(pageCache, key, payload, now())
    return payload
  }

  async function fetchText(rawUrl: string): Promise<string> {
    const url = String(rawUrl ?? '').trim()
    if (!/^https?:\/\//i.test(url)) return '抓取失败：只允许 http/https 链接'
    try {
      return (await fetchStructured(url)).text
    } catch (error) {
      const name = (error as Error).name
      const message = String((error as Error).message ?? '').slice(0, 120)
      return `抓取 ${url} 失败：${name}: ${message}`
    }
  }

  return { search, fetch: fetchText, searchStructured, fetchStructured }
}
