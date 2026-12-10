// @version 4.22.5

/** 知识库抓取的数据契约：作品源、角色/NPC/歌曲条目、歌词 sidecar。 */

export type KnowledgeKind = 'role' | 'npc' | 'song'
export type KnowledgeStatus = 'auto' | 'review' | 'rejected'
export type SourceTier = 'official' | 'wiki' | 'community' | 'unsupported'
export type WorkSourceStatus = 'wiki' | 'official' | 'manual' | 'unsupported'
export type LyricsLicense = 'official-public' | 'official-video' | 'community' | 'link-only'

export interface KnowledgeSite {
  name: string
  api: string
  page: string
  referer?: string
  categories?: string[]
  prefixes?: string[]
  /** 该源默认的条目类型；分类命中会覆盖。 */
  defaultKind?: Exclude<KnowledgeKind, 'song'>
  /** 只处理标题匹配该正则的页面（用于 52poke 这类大分类）。 */
  titleFilter?: string
  /** 官方源可提高置信度；社区 Wiki 默认 review。 */
  tier?: SourceTier
}

export interface LyricsSpec {
  /** 歌词页所在分类；没有分类时走搜索。 */
  categories?: string[]
  /** 已知歌词页前缀（如 `歌曲/`）。 */
  pagePrefixes?: string[]
  /** 搜索歌词页时追加的关键词。 */
  searchSuffix?: string[]
}

export interface WorkKnowledgeSpec {
  work: string
  aliases: string[]
  modes: string[]
  categoryTag: string
  status: WorkSourceStatus
  reason?: string
  sites: KnowledgeSite[]
  lyrics?: LyricsSpec
}

export interface KnowledgeEntry {
  id: string
  work: string
  kind: KnowledgeKind
  canonical: string
  en: string
  ja: string
  ko: string
  aliases: string[]
  modes: string[]
  category: string
  note: string
  source: string
  sourceTier: SourceTier
  confidence: 'high' | 'medium' | 'low'
  status: KnowledgeStatus
  pageTitle?: string
  pageCategories?: string[]
}

export interface KnowledgeConflict {
  canonical: string
  workA: string
  workB: string
  sourceA: string
  sourceB: string
  reason: string
}

export interface KnowledgeSkip {
  work: string
  pageTitle: string
  source: string
  reason: string
}

export interface KnowledgePayload {
  schema: 'calib-wiki-knowledge/1'
  generated: string
  engineRoot: string
  works: Record<string, { status: WorkSourceStatus; sources: string[]; reason?: string }>
  entries: KnowledgeEntry[]
  conflicts: KnowledgeConflict[]
  skipped: KnowledgeSkip[]
}

export interface LyricsLanguage {
  lines: string[]
  lineCount: number
  source: string
  license: LyricsLicense
  retrieved: string
  version?: string
}

export interface LyricsSong {
  id: string
  work: string
  canonical: string
  aliases: string[]
  modes: string[]
  languages: Record<string, LyricsLanguage>
}

export interface LyricsPayload {
  schema: 'calib-wiki-lyrics/1'
  generated: string
  songs: LyricsSong[]
}
