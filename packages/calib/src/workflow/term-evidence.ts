
import { createHash } from 'node:crypto'
import { LlmGatewayError, type LlmGateway } from '@vt/agent-core'
import type { CalibToolPort } from './mcp-client.js'
import type { CalibCue } from './proposer.js'

/**
 * 字幕校准的「术语证据预检」。
 *
 * 设计目标：
 *   1) 先做零 LLM 的参考行确定性实体预扫（权威实体 en/拉丁别名 → canonical）；
 *   2) 轻量 LLM 只抽「源词 → 中文表层」配对，中文直译错形只作为表层线索，绝不单独锁定；
 *   3) 本地 KB 精确匹配（canonical/en/ja/ko/aliases/variants 归一相等，禁止子串）；
 *   4) 仅对未命中源词联网，查询只用「作品短名 + 源词」，且只采纳 official/wiki 且标题相关的摘录；
 *   5) 未查证源词在中文行回退保留源文 S；未查证的纯中文错形不进入证据表（防止被当成受保护专名）。
 *
 * 只读、幂等：不改字幕、不写库；结果只作为证据注入本轮提议。
 */

export const TERM_EVIDENCE_LOGIC_VERSION = 'v4'

export interface TermEvidenceItem {
  term: string
  /** 源语言写法（用于未查证时回退保留源文 S；纯中文候选缺省等于 term）。 */
  sourceTerm?: string
  /** 中文表层错形（只作配对线索，绝不渲染为受保护专名）。 */
  zhSurface?: string
  surfaceForms?: string[]
  /** 校准库里已有官方名（或权威实体 canonical）。 */
  official?: string
  source: 'kb' | 'web' | 'unverified'
  url?: string
  /** wiki/官方检索摘录：模型只能采用摘录里逐字出现的写法。 */
  snippet?: string
  confidence: 'high' | 'medium' | 'low'
  /** 指定保留拉丁原名（如 Corey）：不得中译，也不能当普通官中中文名。 */
  keepLatin?: boolean
  tier?: 'official' | 'wiki' | 'encyclopedia' | 'community' | 'other'
  exact?: boolean
}

export interface TermEvidenceStats {
  candidates: number
  kbHits: number
  webHits: number
  unresolved: number
}

export interface TermEvidenceBatchStats {
  total: number
  ok: number
  failed: number
}

export interface TermEvidenceDiagnostics {
  prescanHits?: number
  omittedUnverifiedZh?: number
  /** 联网查证：发起查证的未命中源词数。 */
  webAttempted?: number
  /** 联网查证：实际发出的 web_search 调用次数（缓存命中不重复计）。 */
  webQueries?: number
  /** 联网查证：返回了结果但因准入门槛（tier/URL/摘要/相关性）全部被拒的查询数。 */
  webRejected?: number
  /** 联网查证：返回 0 条结果的查询数。 */
  webEmpty?: number
  /** 联网查证：从片名识别出的作品短名（空串=未识别，用来发现外文片名漏识别）。 */
  webWork?: string
  prescanError?: string
}

export interface TermEvidenceReport {
  items: TermEvidenceItem[]
  stats: TermEvidenceStats
  /** 抽取批次诊断（全片按批抽取时记录；失败不再伪装成“没有专名”）。 */
  batches?: TermEvidenceBatchStats
  /** 批级失败原因（已脱敏、截断）；有值时调用方应保留并上报，不能静默丢弃。 */
  errors?: string[]
  /** 仅观测用诊断（不进入 TermEvidenceStats 四键契约）。 */
  diagnostics?: TermEvidenceDiagnostics
}

export interface TermEvidenceOptions {
  gateway: LlmGateway
  role?: string
  port: CalibToolPort
  sessionId: string
  mode: string
  cues: readonly CalibCue[]
  /** 片名/游戏名线索（仅用于抽词提示，不直接拼进联网 query）。 */
  sourceName?: string
  maxCandidates?: number
  maxWebLookups?: number
  signal?: AbortSignal
  /** 作业级联网熔断状态；由 Host 创建并在所有 worker 间共享。 */
  webCircuit?: WebCircuit
  /** 参考行确定性实体预扫（默认开）。 */
  deterministicPrescan?: boolean
}

export interface WebCircuit {
  misses: number
  disabled: boolean
}

interface CacheEntry<T> {
  value: T
  expires: number
}

const CACHE_TTL_MS = 2 * 60 * 60 * 1000
const extractionCache = new Map<string, CacheEntry<CandidatePair[]>>()
const kbCache = new Map<string, CacheEntry<TermEvidenceItem>>()
const webCache = new Map<string, CacheEntry<TermEvidenceItem>>()
const prescanCache = new Map<string, CacheEntry<PrescanMatch[]>>()
const inFlight = new Map<string, Promise<unknown>>()

/** 测试用：清空模块级证据缓存，避免用例互相污染。 */
export function clearTermEvidenceCache(): void {
  extractionCache.clear()
  kbCache.clear()
  webCache.clear()
  prescanCache.clear()
  inFlight.clear()
}

async function cached<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  load: () => Promise<T>,
  shouldCache?: (value: T) => boolean
): Promise<T> {
  const hit = cache.get(key)
  if (hit && hit.expires > Date.now()) return hit.value
  const pending = inFlight.get(key)
  if (pending) return pending as Promise<T>
  const promise = load()
    .then((value) => {
      if (!shouldCache || shouldCache(value)) {
        cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS })
      }
      return value
    })
    .finally(() => {
      inFlight.delete(key)
    })
  inFlight.set(key, promise)
  return promise
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
const LATIN = /[A-Za-z]/

const CANDIDATE_SYSTEM = `你是字幕术语抽取助手。请从给定双语字幕块里整理可能涉及的专有名词：角色名、技能名、武器名、地名、组织/阵营名、活动名、版本名、称号、作品名。
输出 JSON 数组，每项形如 {"sourceTerm":"Wuthering Waves","zhSurface":"咆哮波浪","surfaceForms":["咆哮波浪"]}：
- sourceTerm 可填该 cue 英文/参考行里出现的原文专名；中文译法可放在 zhSurface/surfaceForms 中作为辅助信息；
- 中文直译、音译或 ASR 错听可放入 zhSurface/surfaceForms，方便后续查找官方中文名；参考行没有对应外文原文的纯中文词可不单独列出；
- 普通名词、整句、语气词、数字、网址/域名不必列入；最多 40 项；只输出 JSON，不要解释，不要代码围栏。`

interface CandidatePair {
  query: string
  sourceTerm?: string
  zhSurface?: string
  surfaceForms: string[]
  rawLegacy?: boolean
}

interface PrescanMatch {
  canonical: string
  en: string
  ja?: string
  ko?: string
  aliases: string[]
  variants: string[]
  modes: string[]
  matchedForms: string[]
  cueIndexes: number[]
  hitCount: number
}

/** 严格版本：返回 ok=false 表示输出不是合法 JSON 数组/对象（含空响应/被截断的片段）。 */
function parseCandidatePayload(raw: string): { ok: boolean; pairs?: CandidatePair[] } {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  if (!text) return { ok: false }
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  let value: unknown
  if (start >= 0 && end > start) {
    try {
      value = JSON.parse(text.slice(start, end + 1))
    } catch {
      return { ok: false }
    }
  } else {
    try {
      value = JSON.parse(text)
    } catch {
      return { ok: false }
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const wrapped = value as { terms?: unknown; items?: unknown }
    value = Array.isArray(wrapped.terms) ? wrapped.terms : Array.isArray(wrapped.items) ? wrapped.items : null
  }
  if (!Array.isArray(value)) return { ok: false }
  const pairs: CandidatePair[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      const normalized = normalizeCandidate(item)
      if (!normalized) continue
      const isLatin = LATIN.test(normalized) && !CJK.test(normalized)
      const isCjk = CJK.test(normalized)
      pairs.push({
        query: normalized,
        ...(isLatin ? { sourceTerm: normalized } : {}),
        ...(isCjk ? { zhSurface: normalized } : {}),
        surfaceForms: [normalized],
        rawLegacy: true
      })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const row = item as { sourceTerm?: unknown; zhSurface?: unknown; surfaceForms?: unknown; term?: unknown }
    const sourceTerm = normalizeCandidate(row.sourceTerm) ?? undefined
    const zhSurface = normalizeCandidate(row.zhSurface) ?? undefined
    const surfaces = new Set<string>()
    if (Array.isArray(row.surfaceForms)) {
      for (const value of row.surfaceForms) {
        const normalized = normalizeCandidate(value)
        if (normalized) surfaces.add(normalized)
      }
    }
    if (zhSurface) surfaces.add(zhSurface)
    if (sourceTerm) {
      const isLatin = LATIN.test(sourceTerm) && !CJK.test(sourceTerm)
      pairs.push({
        query: sourceTerm,
        sourceTerm,
        ...(zhSurface ? { zhSurface } : {}),
        surfaceForms: [...surfaces],
        ...(isLatin ? {} : { rawLegacy: true })
      })
    } else if (zhSurface) {
      pairs.push({ query: zhSurface, zhSurface, surfaceForms: [...surfaces], rawLegacy: true })
    } else if (typeof row.term === 'string') {
      const normalized = normalizeCandidate(row.term)
      if (normalized) pairs.push({ query: normalized, surfaceForms: [normalized], rawLegacy: true })
    }
  }
  return { ok: true, pairs }
}

const EXTRACTION_MAX_TOKENS_FIRST = 4096
const EXTRACTION_MAX_TOKENS_RETRY = 8192

function extractionErrorText(error: unknown): string {
  if (error instanceof LlmGatewayError) {
    const status = error.status !== undefined ? ` [HTTP ${error.status}]` : ''
    return `${error.kind}${status}: ${error.message}`.slice(0, 300)
  }
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

function isRecoverableExtractionError(error: unknown): boolean {
  if (error instanceof LlmGatewayError) {
    return error.kind === 'truncated' || error.kind === 'invalid_json' || error.kind === 'invalid_response'
  }
  return false
}

/**
 * 专名候选抽取（纯枚举任务，不需要思考）。
 * 实测思考模型在 maxTokens=1200 时会把额度全部烧在 reasoning_tokens 上导致 finish_reason=length；
 * 这里显式关思考 + 4096 上限，若仍截断/返回空或非法 JSON，再提额到 8192 重试一次。
 */
async function extractCandidatePairs(
  gateway: LlmGateway,
  role: string,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  signal?: AbortSignal
): Promise<CandidatePair[]> {
  let lastError: unknown = new Error('抽取模型返回空输出或非法 JSON')
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const maxTokens = attempt === 0 ? EXTRACTION_MAX_TOKENS_FIRST : EXTRACTION_MAX_TOKENS_RETRY
    try {
      const response = await gateway.complete(role, {
        messages,
        temperature: 0,
        maxTokens,
        thinking: false,
        ...(signal ? { signal } : {})
      })
      const parsed = parseCandidatePayload(response.content)
      if (parsed.ok && parsed.pairs) return parsed.pairs
      lastError = new Error('抽取模型返回空输出或非法 JSON')
      if (attempt === 0) continue
      throw lastError
    } catch (error) {
      lastError = error
      if (attempt === 0 && isRecoverableExtractionError(error)) continue
      throw error
    }
  }
  throw lastError
}

function normalizeCandidate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/^["'「『《]+|["'」』》]+$/g, '').trim()
  if (text.length < 2 || text.length > 40) return null
  if (/[\r\n\t]/.test(text)) return null
  if (/^[\d\s.,:;!?%+\-]+$/.test(text)) return null
  if (text.includes('://') || /^(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(text)) return null
  if (!CJK.test(text) && !LATIN.test(text)) return null
  return text
}

function cleanSourceName(sourceName: string | undefined): string {
  let name = (sourceName ?? '').trim().split(/[\\/]/).pop() ?? ''
  for (let i = 0; i < 6; i += 1) {
    const next = name.replace(/\.(srt|ass|vtt|zh|en|ja|ko|bi)$/i, '')
    if (next === name) break
    name = next
  }
  return name.replace(/[._\s]+$/g, '').trim()
}

/** 抽词提示用的片名线索（去扩展名/语言后缀，最多 80 字符）。 */
function termHint(sourceName: string | undefined): string {
  return cleanSourceName(sourceName).slice(0, 80)
}

const WORK_ALIAS_RULES: Array<[RegExp, string]> = [
  [/终末地|endfield|종말지/i, '终末地'],
  [/明日方舟|arknights|명일방주/i, '明日方舟'],
  // 鸣潮的外文片名：日文「鳴潮」、韩文「명조」都要能识别（否则外文片名的联网 query 会丢掉作品锚点）。
  [/鸣潮|wuthering\s*waves|wuwa|명조|鳴潮/i, '鸣潮'],
  [/战双|punishing\s*gray\s*raven|\bpgr\b|퍼니싱\s*그레이\s*레이븐/i, '战双'],
  [/边狱|limbus|림버스/i, '边狱巴士'],
  [/绝区零|zenless|젠존제/i, '绝区零'],
  [/崩坏[：:]?\s*星穹铁道|honkai[：:]?\s*star\s*rail|\bhsr\b|붕괴[：:]?\s*스타레일/i, '崩坏：星穹铁道'],
  [/原神|genshin|원신/i, '原神'],
  [/重返未来|reverse[：:]?\s*1999|리버스\s*1999/i, '重返未来：1999']
]

/**
 * 联网 query 使用的作品短名（如 '鸣潮' / '明日方舟'）；未命中只接受短括号标签去版本号。
 * 绝不返回整条视频标题（旧 bug：整条标题拼进 query 被搜索引擎切成噪声）。
 */
function workHint(sourceName: string | undefined): string {
  const name = cleanSourceName(sourceName)
  if (!name) return ''
  for (const [re, canonical] of WORK_ALIAS_RULES) {
    if (re.test(name)) return canonical
  }
  const bracket = name.match(/[（(]([^（）()]{2,24})[）)]/)
  if (bracket) {
    const tag = (bracket[1] ?? '')
      .replace(/\b(?:v|ver\.?)?\s*\d+(?:\.\d+)*\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (tag && tag.length <= 16 && !/[，。！？!?]/.test(tag)) return tag
  }
  return ''
}

const MODE_ALIASES: Record<string, string> = {
  'wuwa-bi': 'bi',
  wuwa: 'bi',
  ww: 'bi',
  arknights: 'ak',
  pgren: 'pgr-en',
  akja: 'ak-ja',
  endobi: 'endo-bi',
  endfield: 'endo',
  jpe: 'endo-ja',
  endoko: 'endo-ko',
  akko: 'ak-ko',
  pgrja: 'pgr-ja',
  wuwa40ko: 'wuwa-40ko',
  wuwa40ign: 'wuwa-40ign',
  wuwa40pv: 'wuwa-40pv',
  wuwa40reveal: 'wuwa-40reveal',
  wuwa40anim: 'wuwa-40anim',
  wuwa40vs: 'wuwa-40vs'
}

/** 仅用于本地 mode 比较与缓存 key；传给 MCP 的 args.mode 保持原值（Python 侧负责归一）。 */
function canonicalModeKey(mode: string | undefined): string {
  let raw = String(mode ?? '').trim()
  for (let i = 0; i < 4; i += 1) {
    const prev = raw
    raw = raw.replace(/^(?:DETECT=|MODE=)+/i, '').trim()
    if (raw.startsWith('--')) {
      raw = raw.slice(2).trim()
      raw = raw.replace(/^mode[\s=]+/i, '').trim()
    } else {
      raw = raw.replace(/^mode[\s=]+/i, '').trim()
    }
    if (raw === prev) break
  }
  if (!raw) return 'bi'
  const low = raw.toLowerCase()
  return MODE_ALIASES[low] ?? low
}

function normLookupKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function isSentenceLike(value: string): boolean {
  return /[。！？!?；;]/.test(value) || value.length > 24
}

/** 从 KB 命中里挑出官方名（严格归一相等；禁止 includes 子串与整句例句）。 */
function officialFromKb(
  matches: unknown,
  entityMatches: unknown,
  term: string,
  mode: string
): { official?: string; confirmed: boolean; keepLatin?: boolean } {
  const modeKey = canonicalModeKey(mode)
  const termKey = normLookupKey(term)
  if (!termKey) return { confirmed: false }
  if (Array.isArray(matches)) {
    for (const entry of matches) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as { wrong?: unknown; from?: unknown; right?: unknown; to?: unknown; status?: unknown; mode?: unknown }
      const wrong =
        typeof row.wrong === 'string' ? row.wrong.trim() : typeof row.from === 'string' ? row.from.trim() : ''
      const right =
        typeof row.right === 'string' ? row.right.trim() : typeof row.to === 'string' ? row.to.trim() : ''
      if (!right || isSentenceLike(right)) continue
      if (row.mode != null) {
        const rawModes = Array.isArray(row.mode) ? row.mode.map(String) : String(row.mode).split(/[,\s]+/)
        const modes = rawModes.map((v) => canonicalModeKey(v)).filter(Boolean)
        if (modes.length && !modes.includes(modeKey)) continue
      }
      const exactWrong = Boolean(wrong) && normLookupKey(wrong) === termKey
      const exactRight = normLookupKey(right) === termKey
      if (!exactWrong && !exactRight) continue
      return { official: right, confirmed: row.status === 'confirmed', keepLatin: !CJK.test(right) }
    }
  }
  if (Array.isArray(entityMatches)) {
    for (const entry of entityMatches) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as {
        canonical?: unknown
        en?: unknown
        ja?: unknown
        ko?: unknown
        aliases?: unknown
        variants?: unknown
        modes?: unknown
      }
      const canonical = typeof row.canonical === 'string' ? row.canonical.trim() : ''
      if (!canonical || isSentenceLike(canonical)) continue
      const modes = Array.isArray(row.modes) ? row.modes.map((v) => canonicalModeKey(String(v))).filter(Boolean) : []
      if (modes.length && !modes.includes(modeKey)) continue
      const en = typeof row.en === 'string' ? row.en.trim() : ''
      const enParts = en ? en.split(/[/,;]/).map((p) => p.trim()).filter(Boolean) : []
      const stringsOf = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
      const fields = [
        canonical,
        en,
        ...enParts,
        typeof row.ja === 'string' ? row.ja.trim() : '',
        typeof row.ko === 'string' ? row.ko.trim() : '',
        ...stringsOf(row.aliases),
        ...stringsOf(row.variants)
      ].filter(Boolean)
      if (!fields.some((field) => normLookupKey(field) === termKey)) continue
      return { official: canonical, confirmed: true, keepLatin: !CJK.test(canonical) }
    }
  }
  return { confirmed: false }
}

function latinTermRegex(term: string): RegExp {
  const words = term.trim().split(/\s+/).filter(Boolean)
  return new RegExp(
    `(?<![A-Za-z0-9])${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')}(?![A-Za-z0-9])`,
    'i'
  )
}

function textContainsTerm(hay: string, term: string): boolean {
  const t = term.trim()
  if (!t) return false
  if (CJK.test(t)) return hay.toLowerCase().includes(t.toLowerCase())
  return latinTermRegex(t).test(hay)
}

interface WebPick {
  snippet: string
  url: string
  tier: 'official' | 'wiki'
  exact: boolean
}

/** 联网摘录准入门槛：official/wiki + 合法 URL + 标题或摘要含源词（或 exact）+ 摘录长度与相关性。 */
function pickWebEvidence(result: unknown, term: string): WebPick | null {
  if (!result || typeof result !== 'object') return null
  const payload = result as { results?: unknown }
  if (!Array.isArray(payload.results)) return null
  const picked: Array<{ title: string; snippet: string; url: string; tier: 'official' | 'wiki'; exact: boolean }> = []
  for (const row of payload.results) {
    if (!row || typeof row !== 'object') continue
    const item = row as { title?: unknown; snippet?: unknown; url?: unknown; tier?: unknown; exact?: unknown }
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const snippet = typeof item.snippet === 'string' ? item.snippet.trim() : ''
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    const rawTier = typeof item.tier === 'string' ? item.tier.toLowerCase() : ''
    if (rawTier !== 'official' && rawTier !== 'wiki') continue
    if (!/^https?:\/\//i.test(url)) continue
    if (snippet.length < 10) continue
    const exact = item.exact === true
    // 中文 wiki 条目标题（如「角色/洛瑟菈」）不会含英文源词，不能只认标题；
    // 标题或摘要任一逐词出现源词即可（exact 直接放行），摘要不含源词的通用 wiki 页仍拒收。
    if (!exact && !textContainsTerm(`${title} ${snippet}`, term)) continue
    picked.push({ title, snippet, url, tier: rawTier, exact })
    if (picked.length >= 2) break
  }
  if (!picked.length) return null
  const first = picked[0] as { title: string; snippet: string; url: string; tier: 'official' | 'wiki'; exact: boolean }
  const snippet = picked
    .map((row) => `【${row.title || '网页'}】${row.snippet}`)
    .join('\n')
    .slice(0, 900)
  return { snippet, url: first.url, tier: first.tier, exact: picked.some((row) => row.exact) }
}

function refTextOf(lines: readonly string[]): string {
  const latinLines = lines.filter((line) => LATIN.test(line) && !CJK.test(line))
  return (latinLines.length ? latinLines : lines).join('\n').trim()
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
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

function kbCacheKey(mode: string, term: string): string {
  return `kb:${TERM_EVIDENCE_LOGIC_VERSION}:${canonicalModeKey(mode)}:${normLookupKey(term)}`
}

function webCacheKey(mode: string, work: string, term: string): string {
  return `web:${TERM_EVIDENCE_LOGIC_VERSION}:${canonicalModeKey(mode)}:${work}:${normLookupKey(term)}`
}

function itemFromKbResponse(
  response: unknown,
  term: string,
  mode: string,
  pair?: Pick<CandidatePair, 'sourceTerm' | 'zhSurface' | 'surfaceForms'>
): TermEvidenceItem {
  const payload = (response && typeof response === 'object' ? response : {}) as { matches?: unknown; entityMatches?: unknown }
  const picked = officialFromKb(payload.matches, payload.entityMatches, term, mode)
  const base: TermEvidenceItem = {
    term,
    ...(pair?.sourceTerm ? { sourceTerm: pair.sourceTerm } : {}),
    ...(pair?.zhSurface ? { zhSurface: pair.zhSurface } : {}),
    ...(pair?.surfaceForms?.length ? { surfaceForms: [...pair.surfaceForms] } : {}),
    source: 'unverified',
    confidence: 'low'
  }
  if (!picked.official) return base
  return {
    ...base,
    official: picked.official,
    source: 'kb',
    confidence: picked.confirmed ? 'high' : 'medium',
    ...(picked.keepLatin ? { keepLatin: true } : {})
  }
}

function rememberKbHit(mode: string, term: string, item: TermEvidenceItem): void {
  if (item.source !== 'kb') return
  kbCache.set(kbCacheKey(mode, term), { value: item, expires: Date.now() + CACHE_TTL_MS })
}

/** 单个专名的本地校准库查证（正命中才写缓存；异常/未命中不写负缓存）。 */
async function lookupKbItem(
  port: CalibToolPort,
  sessionId: string,
  mode: string,
  term: string,
  pair?: Pick<CandidatePair, 'sourceTerm' | 'zhSurface' | 'surfaceForms'>
): Promise<TermEvidenceItem> {
  const key = kbCacheKey(mode, term)
  try {
    return await cached(
      kbCache,
      key,
      async () => {
        try {
          const kb = await port.callTool('kb_lookup', { sessionId, query: term, mode, limit: 5 })
          return itemFromKbResponse(kb, term, mode, pair)
        } catch {
          /* KB 不可用不阻塞：不写缓存，后面走联网/保留 */
          return itemFromKbResponse(null, term, mode, pair)
        }
      },
      (value) => value.source === 'kb'
    )
  } catch {
    return itemFromKbResponse(null, term, mode, pair)
  }
}

/** 联网查证遥测（仅统计本次真实发出的调用，缓存命中不重复计）。 */
interface WebTelemetry {
  queries: number
  empty: number
  rejected: number
}

function webResultRowCount(result: unknown): number {
  if (!result || typeof result !== 'object') return 0
  const rows = (result as { results?: unknown }).results
  return Array.isArray(rows) ? rows.length : 0
}

/** 单个未查证源词的联网查证（仅采纳 official/wiki 且标题或摘要含源词的摘录；未命中不写缓存）。 */
async function lookupWebItem(
  port: CalibToolPort,
  sessionId: string,
  mode: string,
  work: string,
  item: TermEvidenceItem,
  telemetry?: WebTelemetry
): Promise<TermEvidenceItem> {
  const searchTerm = item.sourceTerm || item.term
  const key = webCacheKey(mode, work, searchTerm)
  try {
    return await cached(
      webCache,
      key,
      async () => {
        const queries = [
          `${work ? `${work} ` : ''}${searchTerm} 官方中文`.trim(),
          `${work ? `${work} ` : ''}${searchTerm}`.trim()
        ]
        const uniqueQueries = [...new Set(queries.filter(Boolean))]
        for (const query of uniqueQueries) {
          try {
            const result = await port.callTool('web_search', { sessionId, query, limit: 5 })
            const rows = webResultRowCount(result)
            if (telemetry) {
              telemetry.queries += 1
              if (rows === 0) telemetry.empty += 1
            }
            const picked = pickWebEvidence(result, searchTerm)
            if (picked) {
              return {
                ...item,
                source: 'web' as const,
                confidence: 'medium' as const,
                snippet: picked.snippet,
                url: picked.url,
                tier: picked.tier,
                exact: picked.exact
              }
            }
            if (telemetry && rows > 0) telemetry.rejected += rows
          } catch {
            /* 瞬时失败继续尝试备用 query；不写负缓存 */
          }
        }
        return { ...item }
      },
      (value) => value.source === 'web'
    )
  } catch {
    return { ...item }
  }
}

function isLatinSourceItem(item: TermEvidenceItem): boolean {
  const term = item.sourceTerm || item.term
  return LATIN.test(term) && !CJK.test(term)
}

function computeStats(items: readonly TermEvidenceItem[]): TermEvidenceStats {
  return {
    candidates: items.length,
    kbHits: items.filter((item) => item.source === 'kb').length,
    webHits: items.filter((item) => item.source === 'web').length,
    unresolved: items.filter((item) => item.source === 'unverified').length
  }
}

interface ResolveCoreOptions {
  port: CalibToolPort
  sessionId: string
  mode: string
  work: string
  pairs: CandidatePair[]
  refs: Array<{ cueIndex: number; ref: string }>
  maxCandidates: number
  maxWebLookups: number
  deterministicPrescan: boolean
  webCircuit?: WebCircuit
}

interface ResolveCoreResult {
  items: TermEvidenceItem[]
  stats: TermEvidenceStats
  diagnostics: TermEvidenceDiagnostics
}

/**
 * 核心查证流水线（单块/全片共用）：
 *   参考行确定性预扫 + 候选批量查库（一次合并调用，兼容旧单查 fakePort）
 *   → 联网（仅未命中源词，作品短名 + 源词，准入门槛）
 *   → 纯中文未查证项不进入证据表（防锁定中文错形）。
 */
async function resolveEvidenceCore(options: ResolveCoreOptions): Promise<ResolveCoreResult> {
  const { port, sessionId, mode, work, refs, maxCandidates, maxWebLookups } = options
  const modeKey = canonicalModeKey(mode)
  const diagnostics: TermEvidenceDiagnostics = { webWork: work }
  const pairs = [...options.pairs]

  // 1) 参考行确定性预扫（结果按 refs 哈希缓存；旧服务不支持时缓存 [] 避免重复探测）
  const prescanKey = `prescan:${TERM_EVIDENCE_LOGIC_VERSION}:${modeKey}:${createHash('sha256').update(JSON.stringify(refs)).digest('hex')}`
  let prescanMatches: PrescanMatch[] = []
  let prescanNeeded = options.deterministicPrescan && refs.length > 0
  if (prescanNeeded) {
    const cachedPrescan = prescanCache.get(prescanKey)
    if (cachedPrescan && cachedPrescan.expires > Date.now()) {
      prescanMatches = cachedPrescan.value
      prescanNeeded = false
    }
  }

  // 2) 候选去重 & 分区：正缓存命中 / 待查
  const pairByKey = new Map<string, CandidatePair>()
  for (const pair of pairs) {
    const key = normLookupKey(pair.query)
    if (!key) continue
    const existing = pairByKey.get(key)
    if (!existing) {
      pairByKey.set(key, { ...pair, surfaceForms: [...pair.surfaceForms] })
    } else {
      if (!existing.sourceTerm && pair.sourceTerm) existing.sourceTerm = pair.sourceTerm
      if (!existing.zhSurface && pair.zhSurface) existing.zhSurface = pair.zhSurface
      const forms = new Set([...existing.surfaceForms, ...pair.surfaceForms])
      existing.surfaceForms = [...forms]
    }
  }
  const uniquePairs = [...pairByKey.values()]
  const cachedKb = new Map<string, TermEvidenceItem>()
  const pendingPairs: CandidatePair[] = []
  for (const pair of uniquePairs) {
    const hit = kbCache.get(kbCacheKey(mode, pair.query))
    if (hit && hit.expires > Date.now() && hit.value.source === 'kb') {
      cachedKb.set(normLookupKey(pair.query), hit.value)
    } else {
      pendingPairs.push(pair)
    }
  }

  // 3) 一次合并 MCP 调用：批量 KB 查询 + 参考行预扫；旧服务/旧 fakePort 自动降级单查
  const resolvedByKey = new Map<string, TermEvidenceItem>()
  if (pendingPairs.length > 0 || prescanNeeded) {
    const primary = pendingPairs[0]?.query ?? uniquePairs[0]?.query ?? ''
    const args: Record<string, unknown> = {
      sessionId,
      query: primary,
      mode,
      limit: 5
    }
    if (pendingPairs.length > 0) args.queries = pendingPairs.map((pair) => pair.query)
    if (prescanNeeded) {
      args.refs = refs
      args.prescanLimit = 80
    }
    let combined: Record<string, unknown> | null = null
    let callFailed = false
    try {
      const raw = await port.callTool('kb_lookup', args)
      combined = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    } catch {
      callFailed = true
    }

    // 3a) 预扫结果解析
    if (prescanNeeded) {
      if (combined && Array.isArray(combined.prescanMatches)) {
        prescanMatches = parsePrescanMatches(combined.prescanMatches)
        prescanCache.set(prescanKey, { value: prescanMatches, expires: Date.now() + CACHE_TTL_MS })
      } else if (combined && !callFailed) {
        // 服务不支持 prescanMatches（旧版/旧 fakePort）：记为 0 命中，避免每次重复探测
        prescanMatches = []
        prescanCache.set(prescanKey, { value: [], expires: Date.now() + CACHE_TTL_MS })
      }
    }
    diagnostics.prescanHits = prescanMatches.length

    // 3b) 批量 KB 结果解析
    if (pendingPairs.length > 0) {
      const batchRows = combined && Array.isArray(combined.batchResults) ? combined.batchResults : null
      if (batchRows) {
        const rowByQuery = new Map<string, Record<string, unknown>>()
        for (const row of batchRows) {
          if (row && typeof row === 'object') {
            const record = row as { query?: unknown; matches?: unknown; entityMatches?: unknown }
            if (typeof record.query === 'string') rowByQuery.set(normLookupKey(record.query), record as Record<string, unknown>)
          }
        }
        for (const pair of pendingPairs) {
          const row = rowByQuery.get(normLookupKey(pair.query))
          if (!row) continue
          const item = itemFromKbResponse(row, pair.query, mode, pair)
          resolvedByKey.set(normLookupKey(pair.query), item)
          rememberKbHit(mode, pair.query, item)
        }
        const missing = pendingPairs.filter((pair) => !resolvedByKey.has(normLookupKey(pair.query)))
        if (missing.length) {
          const extra = await mapLimit(missing, 4, (pair) => lookupKbItem(port, sessionId, mode, pair.query, pair))
          for (const item of extra) resolvedByKey.set(normLookupKey(item.term), item)
        }
      } else {
        // 旧服务/fakePort：combined 只是 primaryQuery 的单查响应；其余逐个补查
        const firstPair = pendingPairs[0] as CandidatePair
        const firstItem = itemFromKbResponse(combined, firstPair.query, mode, firstPair)
        resolvedByKey.set(normLookupKey(firstPair.query), firstItem)
        rememberKbHit(mode, firstPair.query, firstItem)
        const rest = pendingPairs.slice(1)
        if (rest.length) {
          const extra = await mapLimit(rest, 4, (pair) => lookupKbItem(port, sessionId, mode, pair.query, pair))
          for (const item of extra) resolvedByKey.set(normLookupKey(item.term), item)
        }
      }
    }
  } else if (prescanMatches.length) {
    diagnostics.prescanHits = prescanMatches.length
  }

  // 4) 组装条目：预扫 KB 项优先，其次 LLM 配对项（去重后统一截断 maxCandidates）
  const entries: Array<{ item: TermEvidenceItem; pair?: CandidatePair }> = []
  const seenKeys = new Set<string>()
  for (const match of prescanMatches) {
    const canonical = normalizeCandidate(match.canonical)
    if (!canonical) continue
    const anchor = normalizeCandidate(match.matchedForms[0] ?? match.en ?? canonical) ?? canonical
    const key = normLookupKey(anchor)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    entries.push({
      item: {
        term: anchor,
        sourceTerm: anchor,
        official: canonical,
        source: 'kb',
        confidence: 'high',
        ...(!CJK.test(canonical) ? { keepLatin: true } : {})
      }
    })
  }
  for (const pair of uniquePairs) {
    const key = normLookupKey(pair.query)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    const resolved = resolvedByKey.get(key) ?? cachedKb.get(key)
    const item: TermEvidenceItem =
      resolved ??
      {
        term: pair.query,
        ...(pair.sourceTerm ? { sourceTerm: pair.sourceTerm } : {}),
        ...(pair.zhSurface ? { zhSurface: pair.zhSurface } : {}),
        ...(pair.surfaceForms.length ? { surfaceForms: [...pair.surfaceForms] } : {}),
        source: 'unverified',
        confidence: 'low'
      }
    // 保留配对上下文（缓存命中时也补上中文表层，仅内部使用，不渲染进 unverified 行）
    if (pair.zhSurface && !item.zhSurface) item.zhSurface = pair.zhSurface
    if (pair.sourceTerm && !item.sourceTerm) item.sourceTerm = pair.sourceTerm
    if (pair.surfaceForms.length && !item.surfaceForms?.length) item.surfaceForms = [...pair.surfaceForms]
    entries.push({ item, pair })
  }
  const cappedEntries = entries.slice(0, maxCandidates)

  // 5) 联网查证（仅未命中源词；熔断后不发起）
  const unresolvedIdx = cappedEntries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.item.source === 'unverified')
  const webLimit = options.webCircuit?.disabled ? 0 : maxWebLookups
  const webTargets = unresolvedIdx.slice(0, webLimit)
  let webAttempted = 0
  const webTelemetry: WebTelemetry = { queries: 0, empty: 0, rejected: 0 }
  if (webTargets.length) {
    await mapLimit(webTargets, 3, async ({ entry, index }) => {
      webAttempted += 1
      const updated = await lookupWebItem(port, sessionId, mode, work, entry.item, webTelemetry)
      cappedEntries[index] = { ...entry, item: updated }
    })
  }
  diagnostics.webAttempted = webAttempted
  diagnostics.webQueries = webTelemetry.queries
  diagnostics.webRejected = webTelemetry.rejected
  diagnostics.webEmpty = webTelemetry.empty

  // 6) 纯中文未查证项不进入证据表（未查证中文错形绝不能成为受保护专名）
  const finalItems: TermEvidenceItem[] = []
  let omittedUnverifiedZh = 0
  for (const { item } of cappedEntries) {
    if (item.source === 'unverified' && !isLatinSourceItem(item)) {
      omittedUnverifiedZh += 1
      continue
    }
    finalItems.push(item)
  }
  if (omittedUnverifiedZh > 0) diagnostics.omittedUnverifiedZh = omittedUnverifiedZh

  // 7) 统计与熔断（按真实联网尝试次数计数，垃圾结果不计 webHits、不重置熔断）
  const stats = computeStats(finalItems)
  if (options.webCircuit && !options.webCircuit.disabled) {
    if (webAttempted > 0 && stats.webHits === 0) {
      options.webCircuit.misses += 1
      if (options.webCircuit.misses >= 5) options.webCircuit.disabled = true
    } else if (stats.webHits > 0) {
      options.webCircuit.misses = 0
    }
  }
  return { items: finalItems, stats, diagnostics }
}

function parsePrescanMatches(rows: unknown[]): PrescanMatch[] {
  const result: PrescanMatch[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const canonical = typeof item.canonical === 'string' ? item.canonical.trim() : ''
    if (!canonical) continue
    const stringsOf = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : []
    const numbersOf = (value: unknown): number[] =>
      Array.isArray(value) ? value.filter((v): v is number => Number.isInteger(v)) : []
    result.push({
      canonical,
      en: typeof item.en === 'string' ? item.en.trim() : '',
      ja: typeof item.ja === 'string' ? item.ja.trim() : '',
      ko: typeof item.ko === 'string' ? item.ko.trim() : '',
      aliases: stringsOf(item.aliases),
      variants: stringsOf(item.variants),
      modes: stringsOf(item.modes),
      matchedForms: stringsOf(item.matchedForms),
      cueIndexes: numbersOf(item.cueIndexes),
      hitCount: typeof item.hitCount === 'number' && Number.isFinite(item.hitCount) ? item.hitCount : 0
    })
  }
  return result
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
  const work = workHint(options.sourceName)
  const modeKey = canonicalModeKey(options.mode)
  const extractionKey = createHash('sha256')
    .update(JSON.stringify({ v: TERM_EVIDENCE_LOGIC_VERSION, hint, mode: modeKey, lines }))
    .digest('hex')
  let pairs: CandidatePair[] = []
  try {
    pairs = await cached(
      extractionCache,
      `extract:${TERM_EVIDENCE_LOGIC_VERSION}:${extractionKey}`,
      async () =>
        extractCandidatePairs(
          options.gateway,
          options.role ?? 'proposer',
          [
            { role: 'system', content: CANDIDATE_SYSTEM },
            { role: 'user', content: `片名线索：${hint || '未知'}\n\n${lines}` }
          ],
          options.signal
        )
    )
  } catch (error) {
    // 抽取失败不阻塞校准：退化为只用本块术语表（glossary 仍会进提示词），但必须把失败原因带回调用方。
    return {
      ...empty,
      batches: { total: 1, ok: 0, failed: 1 },
      errors: [`单块抽取失败：${extractionErrorText(error)}`]
    }
  }

  const refs = options.cues
    .map((cue) => ({ cueIndex: cue.cueIndex, ref: refTextOf(cue.lines) }))
    .filter((item) => item.ref.length > 0)
  const deterministicPrescan = options.deterministicPrescan !== false
  if (!pairs.length && !(deterministicPrescan && refs.length)) return empty

  const core = await resolveEvidenceCore({
    port: options.port,
    sessionId: options.sessionId,
    mode: options.mode,
    work,
    pairs,
    refs,
    maxCandidates,
    maxWebLookups,
    deterministicPrescan,
    ...(options.webCircuit ? { webCircuit: options.webCircuit } : {})
  })
  return {
    items: core.items,
    stats: core.stats,
    ...(Object.keys(core.diagnostics).length ? { diagnostics: core.diagnostics } : {})
  }
}

export interface GlobalTermEvidenceOptions {
  gateway: LlmGateway
  role?: string
  port: CalibToolPort
  sessionId: string
  mode: string
  cues: readonly CalibCue[]
  sourceName?: string
  signal?: AbortSignal
  webCircuit?: WebCircuit
  /** 每批送给抽取模型的字符预算（默认 8000，与单块抽词同口径；全片按批不截断）。 */
  batchChars?: number
  /** 候选专名总量上限（默认 120）。 */
  maxCandidates?: number
  /** 全片联网查证上限（默认 12）。 */
  maxWebLookups?: number
  /** 单条联网摘录截断长度（默认 600 字符，防止全局证据表把每块尾部撑爆）。 */
  maxSnippetChars?: number
  /** 参考行确定性实体预扫（默认开）。 */
  deterministicPrescan?: boolean
}

/**
 * 全片一次性专名证据表：全片 cues 按批抽词（不再逐块调抽取 LLM）→ 全局去重 →
 * 复用 kbCache/webCache 查证。由 runner 在 PLAN 后调用一次，各块直接复用。
 */
export async function collectGlobalTermEvidence(options: GlobalTermEvidenceOptions): Promise<TermEvidenceReport> {
  const maxCandidates = options.maxCandidates ?? 120
  const maxWebLookups = options.maxWebLookups ?? 12
  const batchChars = Math.max(200, options.batchChars ?? 8000)
  const maxSnippetChars = Math.max(120, options.maxSnippetChars ?? 600)
  if (!options.cues.length) return { items: [], stats: { candidates: 0, kbHits: 0, webHits: 0, unresolved: 0 } }
  const hint = termHint(options.sourceName)
  const work = workHint(options.sourceName)
  const modeKey = canonicalModeKey(options.mode)

  const batches: string[] = []
  let current: string[] = []
  let size = 0
  for (const cue of options.cues) {
    const line = `#${cue.cueIndex} ${cue.lines.join(' / ')}`
    if (current.length && size + line.length > batchChars) {
      batches.push(current.join('\n'))
      current = []
      size = 0
    }
    current.push(line)
    size += line.length + 1
  }
  if (current.length) batches.push(current.join('\n'))

  const batchResults = await mapLimit(
    batches,
    2,
    async (lines, index): Promise<{ ok: boolean; pairs: CandidatePair[]; error?: string }> => {
      try {
        const extractionKey = createHash('sha256')
          .update(JSON.stringify({ v: TERM_EVIDENCE_LOGIC_VERSION, hint, mode: modeKey, lines }))
          .digest('hex')
        const pairs = await cached(
          extractionCache,
          `extract-global:${TERM_EVIDENCE_LOGIC_VERSION}:${extractionKey}`,
          async () =>
            extractCandidatePairs(
              options.gateway,
              options.role ?? 'proposer',
              [
                { role: 'system', content: CANDIDATE_SYSTEM },
                { role: 'user', content: `片名线索：${hint || '未知'}\n\n${lines}` }
              ],
              options.signal
            )
        )
        return { ok: true, pairs }
      } catch (error) {
        return {
          ok: false,
          pairs: [],
          error: `第 ${index + 1}/${batches.length} 批：${extractionErrorText(error)}`
        }
      }
    }
  )
  const errors = batchResults.filter((item) => !item.ok).map((item) => item.error ?? '未知错误')
  const batchStats: TermEvidenceBatchStats = {
    total: batches.length,
    ok: batchResults.filter((item) => item.ok).length,
    failed: batchResults.filter((item) => !item.ok).length
  }
  const empty: TermEvidenceReport = {
    items: [],
    stats: { candidates: 0, kbHits: 0, webHits: 0, unresolved: 0 },
    batches: batchStats,
    ...(errors.length ? { errors } : {})
  }
  if (batchStats.ok === 0 && batchStats.failed > 0) return empty

  const pairs = batchResults.flatMap((item) => item.pairs)
  const refs = options.cues
    .map((cue) => ({ cueIndex: cue.cueIndex, ref: refTextOf(cue.lines) }))
    .filter((item) => item.ref.length > 0)
  const deterministicPrescan = options.deterministicPrescan !== false
  if (!pairs.length && !(deterministicPrescan && refs.length)) return empty

  const core = await resolveEvidenceCore({
    port: options.port,
    sessionId: options.sessionId,
    mode: options.mode,
    work,
    pairs,
    refs,
    maxCandidates,
    maxWebLookups,
    deterministicPrescan,
    ...(options.webCircuit ? { webCircuit: options.webCircuit } : {})
  })
  for (const item of core.items) {
    if (item.source === 'web' && item.snippet && item.snippet.length > maxSnippetChars) {
      item.snippet = item.snippet.slice(0, maxSnippetChars)
    }
  }
  return {
    items: core.items,
    stats: core.stats,
    batches: batchStats,
    ...(errors.length ? { errors } : {}),
    ...(Object.keys(core.diagnostics).length ? { diagnostics: core.diagnostics } : {})
  }
}

/**
 * 把专名参考资料渲染成上下文块（已确认官中 / 保留拉丁原名 / 网页候选 / 暂未查到）。
 * 纯函数、顺序确定；未查证行不回显中文错形，避免错误暗示；所有内容都只是参考建议。
 */
export function renderTermEvidence(report: TermEvidenceReport): string {
  if (!report.items.length) return ''
  const rows = report.items.map((item) => {
    const term = item.sourceTerm || item.term
    if (item.source === 'kb' && item.official) {
      const tag = item.confidence === 'high' ? '校准库·已确认' : '校准库·候选'
      if (item.keepLatin) {
        return `- ${term}：${tag}建议保留拉丁原名「${item.official}」（供参考，最终写法由你决定）`
      }
      return `- ${term}：${tag}官方中文为「${item.official}」（供参考）`
    }
    if (item.source === 'web') {
      const tierTag = item.tier ? `｜来源：${item.tier}` : ''
      return `- ${term}：未定（网页候选，可结合下方摘录自行判断是否采用；如无把握也可保留原名${tierTag}）`
    }
    return `- ${term}：暂未查到权威中文名（供参考；可结合上下文自行决定译法，或保留原名）`
  })
  const snippetParts: string[] = []
  const snippetBudget = 24_000
  let used = 0
  let omitted = 0
  for (const item of report.items) {
    if (item.source !== 'web' || !item.snippet) continue
    const term = item.sourceTerm || item.term
    const block = `【${term}】${item.snippet}`
    if (used + block.length > snippetBudget) {
      omitted += 1
      continue
    }
    snippetParts.push(block)
    used += block.length + 1
  }
  const lines = [
    '专名参考资料（系统预查，仅供建议；最终译法由你根据上下文决定）',
    ...rows,
    '',
    '使用建议：以上内容只作参考，不限制你的最终译法；官方中文、网页摘录与校准库均可自行取舍。若没有查到权威中文名，可保留原名、音译或按上下文自行处理；整句按英文参考行语义翻译即可，不必把整句替换成英文。'
  ]
  if (snippetParts.length) {
    lines.push('', '候选检索摘录（供核对，可自行判断是否采用）', ...snippetParts)
    if (omitted > 0) lines.push(`（其余 ${omitted} 条摘录因篇幅省略）`)
  }
  return lines.join('\n')
}
