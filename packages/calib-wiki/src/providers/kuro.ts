// @version 4.22.5

/** 库街区公开检索（免密）：表单体 POST + wiki_type 区分游戏。 */
import { randomUUID } from 'node:crypto'

import { MAX_RESULTS } from '../constants.js'
import { tierOf, titleRank } from '../query.js'
import { KURO_CARD_TYPES, KURO_EXCLUDE_SIDS, KURO_HOME_FIDS, KURO_SEARCH_API, KURO_WIKI_TYPE } from '../sites.js'
import type { RawHit, SiteSpec } from '../types.js'
import type { HttpClient } from '../http/client.js'

export interface KuroOptions {
  timeoutMs?: number
  limit?: number
}

interface KuroRecord {
  name?: string
  id?: number | string
  fid?: number
  sid?: number
  content?: { type?: string; star?: number | string }
}

interface KuroResponse {
  code?: number
  data?: { results?: { records?: KuroRecord[] } }
}

/** 库街区公开检索：条目名即官方名，足以判定「官方写法」。 */
export async function kuroSearch(
  http: HttpClient,
  site: SiteSpec,
  term: string,
  options: KuroOptions = {}
): Promise<RawHit[]> {
  const limit = options.limit ?? MAX_RESULTS
  const game = site.game || (site.wikiType === 2 ? 'pns' : 'mc')
  const wikiType = site.wikiType ?? KURO_WIKI_TYPE[game] ?? 9
  const response = await http.postForm(
    KURO_SEARCH_API,
    { keyword: term, page: '1', limit: String(Math.max(limit, 10)) },
    {
      referer: 'https://wiki.kurobbs.com/',
      timeoutMs: options.timeoutMs,
      headers: {
        wiki_type: String(wikiType),
        source: 'h5',
        devcode: randomUUID().replace(/-/g, ''),
        Origin: 'https://wiki.kurobbs.com'
      }
    }
  )
  if (response.status >= 400) return []
  let data: KuroResponse
  try {
    data = JSON.parse(response.text || '{}') as KuroResponse
  } catch {
    return []
  }
  if (data.code !== 200) return []
  const records = data.data?.results?.records ?? []
  const main: RawHit[] = []
  const other: RawHit[] = []
  for (const record of records.slice(0, limit * 4)) {
    const name = String(record.name ?? '').trim()
    const id = record.id
    if (!name || id === undefined || id === null) continue
    // 鸣潮按「当前页（首页快捷导航）」十类图鉴分类限定；战双分类 id 体系不同，不套用
    const fid = record.fid
    const sid = record.sid
    if (wikiType === 9 && (fid === undefined || !KURO_HOME_FIDS.has(fid) || (sid !== undefined && KURO_EXCLUDE_SIDS.has(sid)))) {
      continue
    }
    const card = record.content ?? {}
    const cardType = String(card.type ?? '')
    if (!(KURO_CARD_TYPES as readonly string[]).includes(cardType)) continue
    const url = `https://wiki.kurobbs.com/${game}/item/${id}`
    const bits: string[] = []
    const star = String(card.star ?? '').trim()
    if (star) bits.push(`${star}星`)
    if (cardType) bits.push(cardType)
    const hit: RawHit = {
      title: name,
      url,
      snippet: bits.join('｜'),
      tier: tierOf(url),
      source: site.name || '库街区WIKI'
    }
    if (fid === 1099) main.push(hit)
    else other.push(hit)
  }
  main.sort((a, b) => titleRank(a.title, term) - titleRank(b.title, term))
  other.sort((a, b) => titleRank(a.title, term) - titleRank(b.title, term))
  const ranked = [...main, ...other]
  const exact = ranked.filter((hit) => hit.title === term)
  if (exact.length) return exact.slice(0, 3)
  return ranked.slice(0, 2)
}
