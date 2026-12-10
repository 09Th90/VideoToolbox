// @version 4.22.5

/** 查询归一、相关性、标题排序、来源分级、去重（原版纯函数逐条移植）。 */
import { MAX_FETCH_CHARS, MAX_RESULTS, MAX_TOTAL_HITS } from './constants.js'
import { NOISE_RE, SKIP_TITLE_RE, TIER_KEYS, TIER_ORDER, TIER_RULES, WORK_ALIASES } from './sites.js'
import type { RawHit, TierCn, TierKey } from './types.js'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 从 query 里识别作品；识别不到返回空串。 */
export function detectWork(query: string): string {
  const q = (query || '').toLowerCase()
  for (const [work, aliases] of Object.entries(WORK_ALIASES)) {
    if (aliases.some((alias) => q.includes(alias.toLowerCase()))) return work
  }
  return ''
}

/**
 * 返回 [作品, 核心词]。
 *
 * 例：'鸣潮 卡提希娅 官方名称' -> ['鸣潮', '卡提希娅']
 *     '明日方舟 崔林特尔梅之金 官方中文' -> ['明日方舟', '崔林特尔梅之金']
 */
export function cleanQuery(query: string, defaultWork = ''): [string, string] {
  const q = String(query ?? '').trim()
  const work = detectWork(q) || defaultWork
  let term = q
  // 别名按长度降序替换：先换「战双帕弥什」再换「战双」，否则会留下「帕弥什」。
  const aliases = Object.values(WORK_ALIASES)
    .flat()
    .sort((a, b) => b.length - a.length)
  for (const alias of aliases) {
    term = term.replace(new RegExp(escapeRegExp(alias), 'gi'), ' ')
  }
  term = term.replace(NOISE_RE, ' ')
  term = term.replace(/[\s\u3000]+/g, ' ').replace(/^[ \u3000\-—:：·、]+|[ \u3000\-—:：·、]+$/g, '')
  if (!term) term = q.trim()
  return [work, term.slice(0, 80)]
}

/** 相关性判定：术语整词命中，或 2-gram 覆盖过半。 */
export function isRelevant(term: string, title: string, snippet: string): boolean {
  const t = (term || '').trim().toLowerCase()
  if (!t) return true
  const hay = `${title || ''} ${snippet || ''}`.toLowerCase()
  if (hay.includes(t)) return true
  if (t.length >= 3) {
    const grams: string[] = []
    for (let i = 0; i < t.length - 1; i += 1) grams.push(t.slice(i, i + 2))
    const hit = grams.filter((gram) => hay.includes(gram)).length
    return hit >= Math.max(2, Math.floor(grams.length / 2))
  }
  return false
}

/** 标题与术语的匹配度：完全相等 0 / 前缀 1 / 包含 2 / 其他 3。 */
export function titleRank(title: string, term: string): number {
  const t = (title || '').trim().toLowerCase()
  const k = (term || '').trim().toLowerCase()
  if (!k) return 0
  if (t === k) return 0
  if (t.startsWith(k)) return 1
  if (t.includes(k)) return 2
  return 3
}

/** 域名后缀 -> 中文级别（官网 > 维基 > 百科 > 社区 > 其他）。 */
export function tierOf(url: string): TierCn {
  const u = (url || '').toLowerCase()
  for (const [tier, domains] of TIER_RULES) {
    if (domains.some((domain) => u.includes(domain))) return tier
  }
  return '其他'
}

/** 统一来源分级（英文键）；入参可以是 URL，也可以是站内检索已算好的中文级别。 */
export function tierKeyOf(value: string): TierKey {
  const s = String(value ?? '').trim() as TierCn
  if (s in TIER_KEYS) return TIER_KEYS[s]
  return TIER_KEYS[tierOf(s)]
}

/** URL 去协议/www/尾斜杠 + 标题小写双键去重；先到先得。 */
export function dedupe(hits: RawHit[]): RawHit[] {
  const out: RawHit[] = []
  const seenUrl = new Set<string>()
  const seenTitle = new Set<string>()
  for (const hit of hits) {
    const title = String(hit.title ?? '').trim()
    const url = String(hit.url ?? '').trim()
    const keyUrl = url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase()
    const keyTitle = title.toLowerCase()
    if (!title || seenUrl.has(keyUrl) || seenTitle.has(keyTitle)) continue
    seenUrl.add(keyUrl)
    seenTitle.add(keyTitle)
    out.push({ ...hit, title, url })
  }
  return out
}

/** 按（级别, 标题匹配度）排序后截断；与 Python 的 `hits.sort` 同口径。 */
export function sortHits(hits: RawHit[], term: string): RawHit[] {
  return [...hits]
    .sort((a, b) => {
      const tier = (TIER_ORDER[a.tier] ?? 4) - (TIER_ORDER[b.tier] ?? 4)
      return tier !== 0 ? tier : titleRank(a.title, term) - titleRank(b.title, term)
    })
    .slice(0, MAX_TOTAL_HITS)
}

/** 文本版检索结果（子命令/调试用，格式与原版 `_format_results` 逐字一致）。 */
export function formatResults(query: string, work: string, term: string, hits: RawHit[]): string {
  if (!hits.length) {
    return `搜索「${query}」（核心词：${term}）没有可用结果；请勿据此臆改。`
  }
  const head =
    `搜索「${query}」（核心词：${term}` +
    (work ? `｜作品：${work}` : '') +
    `）共 ${hits.length} 条，按来源可信度排序（只读证据，禁止照抄进字幕）：`
  const lines = [head]
  hits.forEach((hit, index) => {
    // 站内命中标注「级别·站点」，Bing 命中只标级别（站点名对模型无信息量）
    const tag = hit.source && hit.source !== hit.tier && hit.source !== 'Bing' ? `${hit.tier}·${hit.source}` : hit.tier
    lines.push(`${index + 1}. [${tag}] ${hit.title}\n   链接：${hit.url}`)
    if (hit.snippet) lines.push(`   摘要：${hit.snippet}`)
  })
  return lines.join('\n')
}

/** 去掉 www. 前缀的主机键。 */
export function hostKey(host: string): string {
  const h = (host || '').toLowerCase()
  return h.startsWith('www.') ? h.slice(4) : h
}

/**
 * 名单链：把 wiki 标题规范成可匹配的中文名候选。
 *
 * - 鸣潮 `共鸣者/爱弥斯` -> `爱弥斯`
 * - 战双 `21号·森息` -> `21号`（主名）+ `21号·森息`（全名），两个都留
 * - 明日方舟 `阿米娅（近卫）` -> `阿米娅`
 * - 终末地 `Akekuri` -> 原样（英文，供 en 字段）
 */
export function normalizeTitle(work: string, title: string): string[] {
  let t = (title || '').trim()
  if (!t || SKIP_TITLE_RE.test(t)) return []
  if (t.includes('/')) t = t.split('/').pop()!.trim()
  // 占位名/纯符号（如 `■■`）没有检索价值
  if (!/[\u4e00-\u9fffA-Za-z0-9]/.test(t)) return []
  const out = [t]
  const base = t.replace(/[（(][^（()）]{1,8}[)）]\s*$/, '').trim()
  if (base && base !== t) out.push(base)
  if (work === '战双帕弥什' && t.includes('·')) {
    const head = t.split('·')[0].trim()
    if (head && !out.includes(head)) out.push(head)
  }
  return out.filter(Boolean)
}

/** 纯 ASCII（英文名走 en 字段匹配，不参与中文精确匹配）。 */
export function isLatin(text: string): boolean {
  return Boolean(text) && [...text].every((ch) => ch.charCodeAt(0) < 128)
}

export { MAX_FETCH_CHARS, MAX_RESULTS }
