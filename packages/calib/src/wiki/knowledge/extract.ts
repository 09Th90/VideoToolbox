
import type { KnowledgeEntry, KnowledgeKind, KnowledgeSite } from './types.js'
import { SKIP_TITLE_RE } from '../sites.js'

const FIELD_RX = /\|\s*([^=\n|{}]{1,32})\s*=\s*([^\n]*)/g

const NAME_FIELDS = [
  '本体名', '中文名', '中文名称', '中文译名', '国服名称', '官方名称', '官译', '官方译名',
  '角色名', '角色名称', '干员名', '干员代号', '机体名称', '人形名称', '曲名', '歌曲名',
  '名称', '标题', '本名', '姓名',
]
const EN_FIELDS = [
  '干员外文名', '外文名', '外文名称', '英文名', '英文名称', '英文', '英文译名',
  'English', 'English name', 'EN', 'en', 'name_en',
]
const JA_FIELDS = [
  '干员名jp', '干员名JP', '日文名', '日文名称', '日文', '日文译名',
  'Japanese', 'Japanese name', 'JA', 'ja', 'name_ja',
]
const KO_FIELDS = [
  '韩文名', '韩文名称', '韩文', '韩文译名',
  'Korean', 'Korean name', 'KO', 'ko', 'name_ko',
]
const ALIAS_FIELDS = ['别名', '别称', '其他译名', '曾用名', '代号', '简称', '昵称', '外号']

const BAD_CANONICAL = /^(角色|人物|干员|构造体|共鸣者|人形|NPC|npc|待定|未知|无|暂无|编辑|首页|图鉴|一览|列表|导航|模板|分类|文件|测试)$/u
const LIST_TITLE = /(一览|列表|图鉴|导航|模板|分类|首页|编辑|沙盒|测试|说明|帮助|政策|规范|数据源|更新日志|公告)/u

/** 去掉 Wiki 常见的消歧义后缀与命名空间前缀。 */
export function canonicalFromTitle(title: string): string {
  let s = title.replace(/_/g, ' ').trim()
  s = s.replace(/^(角色|人物|干员|构造体|共鸣者|人形|NPC|npc|人物档案|剧情角色|剧情|世界观人物)\s*[\/:：]\s*/u, '')
  s = s.replace(/[（(][^）)]{1,10}[）)]\s*$/u, '').trim()
  return s
}

export function cleanWikiValue(input: string): string {
  let s = input
  s = s.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, ' ')
  s = s.replace(/<ref[^>]*\/>/gi, ' ')
  s = s.replace(/<!--[\s\S]*?-->/g, ' ')
  s = s.replace(/<br\s*\/?>/gi, ' ')
  s = s.replace(/<\/?[^>]+>/g, ' ')
  s = s.replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
  s = s.replace(/\{\{[^{}]*\}\}/g, ' ')
  s = s.replace(/'''?/g, '')
  s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
  s = s.replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  s = s.replace(/\s+/g, ' ').trim()
  s = s.replace(/^[：:；;，,、\s]+|[：:；;，,、\s]+$/g, '')
  return s
}

function fieldMap(wikitext: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const m of wikitext.matchAll(FIELD_RX)) {
    const key = m[1]!.trim()
    const value = cleanWikiValue(m[2] ?? '')
    if (!key || !value) continue
    if (!map.has(key)) map.set(key, value)
  }
  return map
}

function pick(map: Map<string, string>, fields: string[]): string {
  for (const f of fields) {
    const v = map.get(f)
    if (v && v.length <= 120) return v
  }
  return ''
}

function splitAliases(raw: string): string[] {
  return raw
    .split(/[、,，;；/|]/u)
    .map((s) => cleanWikiValue(s))
    .filter((s) => s.length >= 1 && s.length <= 40)
}

export function inferKind(categories: string[], title: string, fallback: KnowledgeKind): KnowledgeKind {
  const text = `${categories.join(' ')} ${title}`
  if (/(歌曲|音乐|专辑|曲目|Song|Music|Album|OST|原声)/iu.test(text)) return 'song'
  if (/(NPC|剧情角色|世界观人物|人物|Characters?|非可玩)/iu.test(text) && !/(干员|共鸣者|构造体|人形|角色|Operators?)/iu.test(text)) return 'npc'
  if (/(干员|共鸣者|构造体|人形|角色|Operators?|Playable)/iu.test(text)) return 'role'
  return fallback
}

/**
 * 从页面 wikitext 抽一条实体。字段优先级按中文 Wiki 常见 infobox 排列，
 * 抽不到就退回页面标题，避免漏掉只有标题页的角色。
 */
export function extractEntry(
  work: string,
  site: KnowledgeSite,
  title: string,
  wikitext: string,
  categories: string[],
): KnowledgeEntry | null {
  if (!title || SKIP_TITLE_RE.test(title) || LIST_TITLE.test(title)) return null
  const canonical = canonicalFromTitle(title)
  if (!canonical || canonical.length > 48 || BAD_CANONICAL.test(canonical)) return null
  // 人物档案/■■、剧情/xxx 这类页面标题不是可用的实体名；去掉命名空间后仍含分隔符或占位符的直接丢弃。
  if (/[\/■]/.test(canonical)) return null
  if (site.titleFilter) {
    try {
      if (!new RegExp(site.titleFilter, 'u').test(canonical)) return null
    } catch {
      // 配置错误不应阻断抓取；把过滤留给人工审核。
    }
  }

  const map = fieldMap(wikitext)
  const nameField = pick(map, NAME_FIELDS)
  // 页面标题是天然唯一键；只有显式 `本体名` 才折叠成基础角色名（如三月七•巡猎 -> 三月七）。
  // 其他 infobox 名称（如 PGR 的「机体名称=艾拉」）可能把多个机体压成同名，不能当 canonical。
  const finalName = canonicalFromTitle(map.has('本体名') ? nameField : canonical) || canonical
  const en = pick(map, EN_FIELDS)
  const ja = pick(map, JA_FIELDS)
  const ko = pick(map, KO_FIELDS)
  const aliases = [
    ...splitAliases(pick(map, ALIAS_FIELDS)),
    ...(finalName !== canonical ? [canonical] : []),
    ...(nameField && nameField !== finalName && nameField !== canonical ? [nameField] : []),
  ].filter((v, i, arr) => v !== finalName && arr.indexOf(v) === i)

  const kind = inferKind(categories, title, site.defaultKind ?? 'role')
  const sourceTier = site.tier ?? 'wiki'
  const hasI18n = Boolean(en || ja || ko)
  let confidence: KnowledgeEntry['confidence'] = 'medium'
  if (kind === 'song' && categories.some((c) => /专辑|歌曲|音乐/u.test(c))) confidence = 'high'
  else if (hasI18n || categories.some((c) => /干员|共鸣者|构造体|人形|角色|NPC|Characters?/u.test(c))) confidence = 'high'

  let status: KnowledgeEntry['status'] = 'auto'
  if (finalName.length < 1 || LIST_TITLE.test(finalName) || BAD_CANONICAL.test(finalName)) status = 'review'
  if (finalName.includes('?')) status = 'review'

  const category = kind === 'song'
    ? `曲目/${work}`
    : kind === 'npc'
      ? `NPC/${work}`
      : `角色/${work}`
  const noteParts = [`来源页面：${title}`]
  if (categories.length) noteParts.push(`分类：${categories.slice(0, 4).join('、')}`)
  if (kind === 'song') noteParts.push('歌曲条目（歌词见 wiki_lyrics.json）')

  return {
    id: `${work}|${kind}|${finalName}`,
    work,
    kind,
    canonical: finalName,
    en,
    ja,
    ko,
    aliases,
    modes: ['bi'],
    category: kind === 'song' ? `曲目/${work}` : category,
    note: noteParts.join('；'),
    source: site.page.replace('{title}', encodeURIComponent(title).replace(/%2F/gi, '/')),
    sourceTier,
    confidence,
    status,
    pageTitle: title,
    pageCategories: categories,
  }
}
