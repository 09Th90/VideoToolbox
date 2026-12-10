// @version 4.22.5

/** 森空岛公开签名接口（免密）：refresh 取 token，search / item info 取官方名与正文。 */
import { createHash, createHmac } from 'node:crypto'

import { MAX_FETCH_CHARS, MAX_RESULTS } from '../constants.js'
import { tierOf, titleRank } from '../query.js'
import { SKLAND_DID, SKLAND_HOST, SKLAND_NOISE_SUBTYPES, SKLAND_TOKEN_TTL_SEC } from '../sites.js'
import type { RawHit, SiteSpec } from '../types.js'
import type { HttpClient } from '../http/client.js'

export interface SklandOptions {
  timeoutMs?: number
  limit?: number
}

interface SklandEnvelope {
  code?: number
  data?: Record<string, unknown>
}

let tokenCache: { at: number; token: string } = { at: 0, token: '' }

/** 测试隔离用。 */
export function resetSklandTokenCache(): void {
  tokenCache = { at: 0, token: '' }
}

/**
 * 复刻前端 encodeParams + getSign：md5(hmac_sha256(待签串, token))。
 *
 * 待签串 = path + (GET 的 query) + timestamp + JSON({platform, timestamp, dId, vName})。
 */
export function sklandSign(path: string, query: string, ts: string, key: string): string {
  const payload = JSON.stringify({ platform: '3', timestamp: ts, dId: SKLAND_DID, vName: '1.0.0' })
  const raw = `${path}${query ?? ''}${ts}${payload}`
  const digest = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
  return createHash('md5').update(digest, 'utf8').digest('hex')
}

async function sklandRequest(
  http: HttpClient,
  path: string,
  params: Record<string, string> | null,
  key: string,
  options: SklandOptions = {}
): Promise<{ status: number; data: SklandEnvelope }> {
  const ts = String(Math.floor(Date.now() / 1000))
  const query = params ? new URLSearchParams(params).toString() : ''
  const url = `${SKLAND_HOST}${path}${query ? `?${query}` : ''}`
  try {
    const response = await http.request(url, {
      timeoutMs: options.timeoutMs,
      referer: 'https://wiki.skland.com/',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        timestamp: ts,
        sign: sklandSign(path, query, ts, key),
        did: SKLAND_DID,
        vname: '1.0.0',
        platform: '3'
      }
    })
    if (response.status >= 400) return { status: response.status, data: {} }
    try {
      return { status: response.status, data: JSON.parse(response.text || '{}') as SklandEnvelope }
    } catch {
      return { status: response.status, data: {} }
    }
  } catch {
    return { status: 0, data: {} }
  }
}

/** 取 sign token（公开接口，无需登录）；进程内缓存 1 小时。 */
async function sklandToken(http: HttpClient, options: SklandOptions = {}): Promise<string> {
  const now = Date.now() / 1000
  if (tokenCache.token && now - tokenCache.at < SKLAND_TOKEN_TTL_SEC) return tokenCache.token
  const { data } = await sklandRequest(http, '/web/v1/auth/refresh', null, '', options)
  const token = String((data.data?.token as string | undefined) ?? '')
  if (token) tokenCache = { at: now, token }
  return token
}

/** 森空岛公开签名检索：条目名即官方名，摘要给分类。 */
export async function sklandSearch(
  http: HttpClient,
  site: SiteSpec,
  term: string,
  options: SklandOptions = {}
): Promise<RawHit[]> {
  const limit = options.limit ?? MAX_RESULTS
  const key = await sklandToken(http, options)
  if (!key) return []
  const { status, data } = await sklandRequest(http, '/web/v1/wiki/item/search', { keyword: term }, key, options)
  if (status >= 400 || data.code !== 0) return []
  const items = ((data.data?.items as Array<Record<string, unknown>> | undefined) ?? [])
  const game = site.game || 'endfield'
  const out: RawHit[] = []
  for (const item of items.slice(0, limit * 3)) {
    const name = String(item.name ?? '').trim()
    if (!name) continue
    const mainType = String((item.mainType as { name?: string } | undefined)?.name ?? '').trim()
    const subType = String((item.subType as { name?: string } | undefined)?.name ?? '').trim()
    if (SKLAND_NOISE_SUBTYPES.has(subType)) continue
    const itemId = item.itemId
    const brief = (item.brief as { description?: string } | undefined) ?? {}
    const bits: string[] = []
    if (mainType) bits.push(`分类：${mainType}${subType ? `/${subType}` : ''}`)
    else if (subType) bits.push(`分类：${subType}`)
    const description = String(brief.description ?? '').trim()
    if (description) bits.push(description.slice(0, 100))
    const url =
      itemId !== undefined && itemId !== null
        ? `https://wiki.skland.com/${game}/item/${itemId}`
        : site.page || 'https://wiki.skland.com/'
    out.push({ title: name, url, snippet: bits.join('｜'), tier: tierOf(url), source: site.name || '森空岛WIKI' })
  }
  out.sort((a, b) => titleRank(a.title, term) - titleRank(b.title, term))
  const exact = out.filter((hit) => hit.title === term)
  if (exact.length) return exact.slice(0, 3)
  return out.slice(0, 2)
}

type BlockMap = Record<string, Record<string, unknown>>

function walkBlock(bid: string, blockMap: BlockMap, depth = 0): string[] {
  if (depth > 6) return []
  const block = blockMap[bid] ?? {}
  const out: string[] = []
  if ((block.kind as string | undefined) === 'text') {
    const fragments: string[] = []
    const elements = ((block.text as { inlineElements?: Array<Record<string, unknown>> } | undefined)?.inlineElements) ?? []
    for (const element of elements) {
      if ((element.kind as string | undefined) === 'text') {
        fragments.push(String((element.text as { text?: string } | undefined)?.text ?? ''))
      }
    }
    const line = fragments.join('').trim()
    if (line) out.push(line)
  }
  for (const childId of ((block.childIds as string[] | undefined) ?? [])) {
    out.push(...walkBlock(childId, blockMap, depth + 1))
  }
  if ((block.kind as string | undefined) === 'table') {
    const cells = (block.table as { cellMap?: Record<string, Record<string, unknown>> } | undefined)?.cellMap ?? {}
    for (const cell of Object.values(cells)) {
      for (const childId of ((cell.childIds as string[] | undefined) ?? [])) {
        out.push(...walkBlock(childId, blockMap, depth + 1))
      }
    }
  }
  return out
}

/** 取森空岛条目正文（document.documentMap -> 纯文本）。 */
export async function sklandDetail(
  http: HttpClient,
  itemId: string | number,
  options: SklandOptions & { limit?: number } = {}
): Promise<string> {
  const key = await sklandToken(http, options)
  if (!key) return ''
  const { data } = await sklandRequest(http, '/web/v1/wiki/item/info', { id: String(itemId) }, key, options)
  const item = ((data.data?.item as Record<string, unknown> | undefined) ?? {})
  const documentMap = ((item.document as { documentMap?: Record<string, Record<string, unknown>> } | undefined)?.documentMap) ?? {}
  const lines: string[] = []
  for (const document of Object.values(documentMap)) {
    const blockMap = ((document as { blockMap?: BlockMap }).blockMap ?? {}) as BlockMap
    const blockIds = ((document as { blockIds?: string[] }).blockIds ?? []) as string[]
    for (const blockId of blockIds) lines.push(...walkBlock(blockId, blockMap))
  }
  const kept = lines.filter((line) => line.length >= 4 && /[\u4e00-\u9fff]/.test(line))
  const body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  const limit = options.limit ?? MAX_FETCH_CHARS
  // 档案/简介通常在各组件的后半段，超长时优先保留尾部
  return body.length > limit ? body.slice(-limit) : body
}
