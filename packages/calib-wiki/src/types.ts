// @version 4.22.5

/** @vt/calib-wiki 公共类型：站点表、检索命中、工具载荷、名单补丁。 */

/** 中文来源级别（原版 `_TIER_RULES` 的视图）。 */
export type TierCn = '官网' | '维基' | '百科' | '社区' | '其他'

/** 结构化来源级别（模型与采纳闸门用英文键）。 */
export type TierKey = 'official' | 'wiki' | 'encyclopedia' | 'community' | 'other'

/**
 * 站点适配器。
 * kind 与原版 `WORK_SITES[*].kind` 一一对应：
 * - mediawiki：api.php（search/parse/revisions）
 * - kuro：库街区公开检索（表单 POST，免密）
 * - skland：森空岛公开签名接口（refresh + search + item info）
 * - fz：fz.wiki sitemap 标题索引（正文客户端渲染）
 * - spa：站内 site: 兜底（当前站点表未用，保留兼容）
 */
export interface SiteSpec {
  kind: 'mediawiki' | 'kuro' | 'skland' | 'fz' | 'spa'
  name: string
  page?: string
  host?: string
  api?: string
  referer?: string
  sitemap?: string
  wikiType?: number
  game?: string
}

/** 站内/必应命中的中间形态（标题、链接、摘要、中文级别、来源站点名）。 */
export interface RawHit {
  title: string
  url: string
  snippet: string
  tier: TierCn
  source: string
}

/** `search_structured` 的单条（与原版 MCP 完全同形）。 */
export interface SearchHit {
  title: string
  url: string
  tier: TierKey
  snippet: string
  exact: boolean
}

/** `web_search` 工具载荷（Python MCP 的 `{query,results,configured,source}` 同形）。 */
export interface SearchPayload {
  query: string
  results: SearchHit[]
  configured: true
  source: 'native-wiki'
  note?: string
}

/** `web_fetch` 工具载荷（Python MCP 的 `{url,status,bytes,text}` 同形）。 */
export interface FetchPayload {
  url: string
  status: number
  bytes: number
  text: string
}

/** 名单链：单站抓取结果。 */
export interface RosterWorkData {
  work: string
  api: string
  categories: string[]
  perCategory: Record<string, number>
  raw: string[]
  names: string[]
  nameSources: Record<string, string[]>
  error: string
}

/** 名单链：对象库条目（只取匹配需要的字段）。 */
export interface RosterEntity {
  en?: string
  category?: string
  [key: string]: unknown
}

export type RosterRegistry = Map<string, RosterEntity>

export interface RosterPatch {
  id: string
  work: string
  action: 'set-work'
  confidence: 'high' | 'medium' | 'low'
  evidence: string
  category: string
}

export interface RosterMatch {
  name2work: Record<string, string>
  en2work: Record<string, string>
  conflicts: Array<[string, string, string]>
  matched: Record<string, string>
  patches: RosterPatch[]
  unmatched: string[]
}

export interface RosterReport {
  objects: number
  work_tagged_before: number
  work_tagged_before_pct: number
  work_matched_by_wiki: number
  work_newly_tagged: number
  work_tagged_after: number
  work_tagged_after_pct: number
  patch_confidence: Record<'high' | 'medium' | 'low', number>
  wiki_counts: Record<string, number>
  wiki_errors: Record<string, string>
}

export interface RosterOverlay {
  schema: 'calib-entity-work-overlay/1'
  generated: string
  min_confidence: Array<'high' | 'medium' | 'low'>
  tags: Record<string, string>
  skipped: Record<'low' | 'already_tagged' | 'bad_patch', number>
  source: string
}
