// @version 4.22.5

import { createHash } from 'node:crypto'
import type { LlmGateway } from '@vt/agent-core'
import type { CalibToolPort } from './mcp-client.js'
import type { CalibCue } from './proposer.js'

/**
 * 一校的「术语证据预检」。
 *
 * 为什么要有这一层：模型不会自觉逐个查专名——不强制，它就用记忆里的译名直接改，
 * 改错还自称官方。这里在正式提议前做一次确定性检索，把「专名 → 官方名 / 来源摘录」
 * 变成上下文里的硬证据表：
 *   1) 一次轻量 LLM 调用抽出本块专名候选；
 *   2) 逐个 kb_lookup（本地校准库，已确认条目优先）；
 *   3) 库里没有的，web_search 官方/WIKI（MCP 侧走权威引擎 calib_web_agent）；
 *   4) 仍无结果的标 unverified——提示词规定「未查证专名不得改」。
 *
 * 只读、幂等：不改字幕、不写库；结果只作为证据注入本轮提议。
 */

export interface TermEvidenceItem {
  term: string
  /** 校准库里已有官方名（就一定是「错形 → 官方名」里的官方名）。 */
  official?: string
  source: 'kb' | 'web' | 'unverified'
  url?: string
  /** wiki/官方检索摘录：模型只能采用摘录里逐字出现的写法。 */
  snippet?: string
  confidence: 'high' | 'medium' | 'low'
}

export interface TermEvidenceStats {
  candidates: number
  kbHits: number
  webHits: number
  unresolved: number
}

export interface TermEvidenceReport {
  items: TermEvidenceItem[]
  stats: TermEvidenceStats
}

export interface TermEvidenceOptions {
  gateway: LlmGateway
  role?: string
  port: CalibToolPort
  sessionId: string
  mode: string
  cues: readonly CalibCue[]
  /** 片名/游戏名线索，拼进检索词，避免「PGR」这种缩写搜错游戏。 */
  sourceName?: string
  maxCandidates?: number
  maxWebLookups?: number
  signal?: AbortSignal
  /** 作业级联网熔断状态；由 Host 创建并在所有 worker 间共享。 */
  webCircuit?: WebCircuit
}

export interface WebCircuit {
  misses: number
  disabled: boolean
}

interface CacheEntry<T> {
  value: T
  expires: number
}

const CACHE_TTL_MS = 10 * 60 * 1000
const extractionCache = new Map<string, CacheEntry<string[]>>()
const kbCache = new Map<string, CacheEntry<TermEvidenceItem>>()
const webCache = new Map<string, CacheEntry<TermEvidenceItem>>()
const inFlight = new Map<string, Promise<unknown>>()

/** 测试用：清空模块级证据缓存，避免用例互相污染。 */
export function clearTermEvidenceCache(): void {
  extractionCache.clear()
  kbCache.clear()
  webCache.clear()
  inFlight.clear()
}

async function cached<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  load: () => Promise<T>
): Promise<T> {
  const hit = cache.get(key)
  if (hit && hit.expires > Date.now()) return hit.value
  const pending = inFlight.get(key)
  if (pending) return pending as Promise<T>
  const promise = load()
    .then((value) => {
      cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS })
      return value
    })
    .finally(() => {
      inFlight.delete(key)
    })
  inFlight.set(key, promise)
  return promise
}

const CANDIDATE_SYSTEM = `你是字幕术语抽取器。只从给定字幕块里抽取专有名词：角色名、技能名、武器名、地名、组织/阵营名、活动名、版本名、称号。不要普通名词、不要整句、不要语气词、不要数字。中英文并列时各自列出。
只输出 JSON 字符串数组，例如 ["卡提希娅","PGR","终末地"]；不要解释，不要代码围栏。最多 40 个。`

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/

function parseStringArray(raw: string): string[] {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function normalizeCandidate(term: string): string | null {
  const text = term.trim().replace(/^["'「《]+|["'」》]+$/g, '').trim()
  if (text.length < 2 || text.length > 40) return null
  if (/^[\d\s.,:;!?%-]+$/.test(text)) return null
  if (!CJK.test(text) && !/[A-Za-z]/.test(text)) return null
  return text
}

function termHint(sourceName: string | undefined): string {
  const name = (sourceName ?? '').trim()
  return name
    .replace(/\.(en|zh|ja|ko|srt|ass|vtt)$/gi, '')
    .replace(/\.[a-z]{2}\.[a-z]{2}$/i, '')
    .slice(0, 80)
}

async function mapLimit<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const run = async (): Promise<void> => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await worker(items[index] as T, index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()))
  return results
}

/** 从 KB 命中里挑出「错形 → 官方名」的官方名；命中句子不算。 */
function officialFromKb(
  matches: unknown,
  entityMatches: unknown,
  term: string,
  mode: string
): { official?: string; confirmed: boolean } {
  if (Array.isArray(matches)) {
    for (const entry of matches) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as { wrong?: unknown; right?: unknown; status?: unknown }
      const wrong = typeof row.wrong === 'string' ? row.wrong.trim() : ''
      const right = typeof row.right === 'string' ? row.right.trim() : ''
      if (!right || right.length > 24) continue
      // 只接受「这个词本身的官方写法」，不接受整句例句。
      if (/[。！？!?；;]/.test(right)) continue
      // 查的就是官方名本身：直接确认，不要因为 wrong 字段是另一种写法而漏掉。
      if (right === term) return { official: right, confirmed: row.status === 'confirmed' }
      if (wrong && !wrong.includes(term) && term !== wrong) continue
      if (!wrong && !right.includes(term)) continue
      return { official: right, confirmed: row.status === 'confirmed' }
    }
  }
  // 权威实体库（kb_lookup 的 entityMatches）：canonical + variants，比扁平错形表更全。
  if (Array.isArray(entityMatches)) {
    for (const entry of entityMatches) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as { canonical?: unknown; variants?: unknown; modes?: unknown }
      const canonical = typeof row.canonical === 'string' ? row.canonical.trim() : ''
      if (!canonical || canonical.length > 24 || /[。！？!?；;]/.test(canonical)) continue
      const variants = Array.isArray(row.variants)
        ? row.variants.filter((value): value is string => typeof value === 'string')
        : []
      const hit = canonical === term || variants.some((variant) => variant === term || variant.includes(term))
      if (!hit) continue
      const modes = Array.isArray(row.modes) ? row.modes.filter((value): value is string => typeof value === 'string') : []
      const exact = canonical === term || variants.includes(term)
      return { official: canonical, confirmed: exact || modes.includes(mode) }
    }
  }
  return { confirmed: false }
}

function snippetOf(result: unknown): { snippet?: string; url?: string } {
  if (!result || typeof result !== 'object') return {}
  const payload = result as { results?: unknown; url?: unknown; text?: unknown }
  if (typeof payload.url === 'string' && typeof payload.text === 'string') {
    return { url: payload.url, snippet: payload.text.slice(0, 1200) }
  }
  if (!Array.isArray(payload.results)) return {}
  const rows = payload.results.slice(0, 3).map((row) => {
    if (!row || typeof row !== 'object') return ''
    const item = row as { title?: unknown; snippet?: unknown; url?: unknown }
    const title = typeof item.title === 'string' ? item.title : ''
    const snippet = typeof item.snippet === 'string' ? item.snippet : ''
    const url = typeof item.url === 'string' ? item.url : ''
    return [title, snippet, url].filter(Boolean).join(' | ')
  })
  const text = rows.filter(Boolean).join('\n')
  const url = payload.results
    .map((row) => (row && typeof row === 'object' ? (row as { url?: unknown }).url : ''))
    .find((value): value is string => typeof value === 'string' && value.startsWith('http'))
  return { ...(text ? { snippet: text.slice(0, 1200) } : {}), ...(url ? { url } : {}) }
}

export async function collectTermEvidence(options: TermEvidenceOptions): Promise<TermEvidenceReport> {
  const maxCandidates = options.maxCandidates ?? 24
  const maxWebLookups = options.maxWebLookups ?? 12
  const empty: TermEvidenceReport = { items: [], stats: { candidates: 0, kbHits: 0, webHits: 0, unresolved: 0 } }
  if (!options.cues.length) return empty

  const lines = options.cues
    .map((cue) => `#${cue.cueIndex} ${cue.lines.join(' / ')}`)
    .join('\n')
    .slice(0, 8000)
  const hint = termHint(options.sourceName)
  const extractionKey = createHash('sha256')
    .update(JSON.stringify({ hint, mode: options.mode, lines }))
    .digest('hex')
  let candidates: string[] = []
  try {
    const extracted = await cached(extractionCache, `extract:${extractionKey}`, async () => {
      const response = await options.gateway.complete(options.role ?? 'proposer', {
        messages: [
          { role: 'system', content: CANDIDATE_SYSTEM },
          { role: 'user', content: `片名线索：${hint || '未知'}\n\n${lines}` }
        ],
        temperature: 0,
        maxTokens: 1200,
        ...(options.signal ? { signal: options.signal } : {})
      })
      return parseStringArray(response.content)
    })
    candidates = [...extracted]
  } catch {
    // 抽取失败不阻塞校准：退化为只用本块术语表（glossary 仍会进提示词）。
    return empty
  }
  const terms = [...new Set(candidates.map(normalizeCandidate).filter((term): term is string => Boolean(term)))].slice(
    0,
    maxCandidates
  )
  if (!terms.length) return empty

  const items = await mapLimit(terms, 4, async (term): Promise<TermEvidenceItem> => {
    const key = `kb:${options.mode}:${term}`
    try {
      const cachedItem = await cached(kbCache, key, async () => {
        try {
          const kb = await options.port.callTool('kb_lookup', {
            sessionId: options.sessionId,
            query: term,
            mode: options.mode,
            limit: 5
          })
          const payload = kb as { matches?: unknown; entityMatches?: unknown }
          const picked = officialFromKb(payload.matches, payload.entityMatches, term, options.mode)
          if (picked.official) {
            return {
              term,
              official: picked.official,
              source: 'kb' as const,
              confidence: picked.confirmed ? ('high' as const) : ('medium' as const)
            }
          }
        } catch {
          /* KB 不可用不阻塞：缓存未命中，后面还要走联网 */
        }
        return { term, source: 'unverified' as const, confidence: 'low' as const }
      })
      return { ...cachedItem }
    } catch {
      return { term, source: 'unverified', confidence: 'low' }
    }
  })

  // 只对「库里没有」的词联网查证；熔断后 maxWebLookups=0。
  const unresolved = items.filter((item) => item.source === 'unverified')
  const webLimit = options.webCircuit?.disabled ? 0 : maxWebLookups
  await mapLimit(unresolved.slice(0, webLimit), 3, async (item) => {
    const key = `web:${options.mode}:${hint}:${item.term}`
    try {
      const resolved = await cached(webCache, key, async () => {
        try {
          const result = await options.port.callTool('web_search', {
            sessionId: options.sessionId,
            query: `${hint} ${item.term} 官方 中文名 维基`.trim()
          })
          const found = snippetOf(result)
          if (found.snippet) {
            return {
              ...item,
              source: 'web' as const,
              confidence: 'medium' as const,
              snippet: found.snippet,
              ...(found.url ? { url: found.url } : {})
            }
          }
        } catch {
          /* 联网失败保持 unverified；不要把失败写进负缓存 */
          throw new Error('web search failed')
        }
        return { ...item }
      })
      Object.assign(item, resolved)
    } catch {
      /* 保持 unverified */
    }
  })

  const stats: TermEvidenceStats = {
    candidates: terms.length,
    kbHits: items.filter((item) => item.source === 'kb').length,
    webHits: items.filter((item) => item.source === 'web').length,
    unresolved: items.filter((item) => item.source === 'unverified').length
  }
  if (options.webCircuit && !options.webCircuit.disabled) {
    if (stats.unresolved > 0 && stats.webHits === 0) {
      options.webCircuit.misses += 1
      if (options.webCircuit.misses >= 5) options.webCircuit.disabled = true
    } else {
      options.webCircuit.misses = 0
    }
  }
  return { items, stats }
}

/** 证据表渲染成上下文块；official 为空但有摘录的，只能逐字采用摘录里的写法。 */
export function renderTermEvidence(report: TermEvidenceReport): string {
  if (!report.items.length) return ''
  const rows = report.items.map((item) => {
    if (item.source === 'kb' && item.official) {
      return `- ${item.term} → ${item.official}（校准库${item.confidence === 'high' ? '·已确认' : '·候选'}）`
    }
    if (item.source === 'web') {
      return `- ${item.term} → 未定（下方摘录里逐字出现的官方名才可用）${item.url ? `｜${item.url}` : ''}`
    }
    return `- ${item.term} → 未查证（禁止改动该专名）`
  })
  const snippets = report.items
    .filter((item) => item.source === 'web' && item.snippet)
    .map((item) => `【${item.term}】${item.snippet}`)
  return [
    '专名证据表（系统预查，优先级高于模型记忆）',
    ...rows,
    ...(snippets.length ? ['', '检索摘录（只能采用其中逐字出现的官方写法，不得自行音译）', ...snippets] : [])
  ].join('\n')
}
