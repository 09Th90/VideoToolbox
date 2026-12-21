
/**
 * 抓取角色 / NPC / 歌曲条目，产出独立审阅文件 `wiki_knowledge.json`。
 *
 * 设计约束：
 * - 只用 MediaWiki 分类与前缀，不把搜索结果当实体；
 * - 原始 wikitext 落盘缓存，重复运行不重复打站；
 * - 只写独立 JSON，不碰原版 Python 引擎；
 * - 与现有实体同名的条目跳过（留给 apply 阶段决定是否补字段）。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { HttpClient } from '../../packages/calib/src/wiki/http/client'
import { allPagesPrefix, categoryMembers, mwWikitext, mwWikitextBatch } from '../../packages/calib/src/wiki/mediawiki'
import type {
  KnowledgeConflict,
  KnowledgeEntry,
  KnowledgePayload,
  KnowledgeSkip,
  KnowledgeSite,
  WorkKnowledgeSpec,
} from '../../packages/calib/src/wiki/knowledge/types'
import { WORK_BY_NAME, WORK_CATALOG } from '../../packages/calib/src/wiki/knowledge/works'
import { extractEntry } from '../../packages/calib/src/wiki/knowledge/extract'

interface Options {
  root: string
  out: string
  cache: string
  registry: string
  works: string[]
  limit: number
  maxPagesPerSource: number
  resume: boolean
  maxAgeDays: number
  batchSize: number
}

function parseArgs(argv: string[]): Options {
  const root = resolve(process.cwd())
  let out = join(root, '.cache', 'wiki-knowledge', 'wiki_knowledge.json')
  let cache = join(root, '.cache', 'wiki-knowledge', 'raw')
  let registry = join(root, '.cache', 'kb-20261207', 'entities_before.json')
  const works: string[] = []
  let limit = 0
  let maxPagesPerSource = 350
  let resume = true
  let maxAgeDays = 7
  let batchSize = 25
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '--out' && argv[i + 1]) out = resolve(argv[++i]!)
    else if (a === '--cache' && argv[i + 1]) cache = resolve(argv[++i]!)
    else if (a === '--registry' && argv[i + 1]) registry = resolve(argv[++i]!)
    else if (a === '--work' && argv[i + 1]) works.push(argv[++i]!)
    else if (a === '--limit' && argv[i + 1]) limit = Number(argv[++i]!)
    else if (a === '--max-pages' && argv[i + 1]) maxPagesPerSource = Number(argv[++i]!)
    else if (a === '--max-age-days' && argv[i + 1]) maxAgeDays = Math.max(0, Number(argv[++i]!))
    else if (a === '--batch-size' && argv[i + 1]) batchSize = Math.max(1, Math.min(50, Number(argv[++i]!)))
    else if (a === '--no-resume') resume = false
    else if (a === '--help' || a === '-h') {
      console.log('usage: node tools/wiki/knowledge.mjs [--work 明日方舟] [--limit N] [--out file] [--cache dir] [--registry entities_before.json] [--max-pages N] [--max-age-days N] [--batch-size N] [--no-resume]')
      process.exit(0)
    }
  }
  return { root, out, cache, registry, works, limit, maxPagesPerSource, resume, maxAgeDays, batchSize }
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex')
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[\s·・:：\-—_（）()]/g, '')
}

function loadExisting(path: string): { names: Set<string>; objects: number } {
  if (!existsSync(path)) return { names: new Set(), objects: 0 }
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as { objects?: Array<Record<string, unknown>> }
    const names = new Set<string>()
    for (const o of data.objects ?? []) {
      const c = String(o.canonical ?? '')
      if (c) names.add(normalizeName(c))
      const variants = Array.isArray(o.variants) ? o.variants : []
      for (const v of variants) {
        const s = String(v ?? '')
        if (s) names.add(normalizeName(s))
      }
    }
    return { names, objects: data.objects?.length ?? 0 }
  } catch {
    return { names: new Set(), objects: 0 }
  }
}

function pageCachePath(cacheDir: string, work: string, title: string): string {
  return join(cacheDir, encodeURIComponent(work), `${sha1(title)}.json`)
}

function readCachedPage(cacheDir: string, work: string, title: string, resume: boolean, maxAgeDays: number): string | null {
  if (!resume) return null
  const path = pageCachePath(cacheDir, work, title)
  if (!existsSync(path)) return null
  try {
    const cached = JSON.parse(readFileSync(path, 'utf8')) as { wikitext?: string; fetched?: string }
    if (typeof cached.wikitext !== 'string') return null
    if (maxAgeDays > 0 && cached.fetched) {
      const ageMs = Date.now() - Date.parse(cached.fetched)
      if (Number.isFinite(ageMs) && ageMs > maxAgeDays * 86_400_000) return null
    }
    return cached.wikitext
  } catch {
    return null
  }
}

function writeCachedPage(cacheDir: string, work: string, site: KnowledgeSite, title: string, wikitext: string): void {
  const path = pageCachePath(cacheDir, work, title)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ title, api: site.api, fetched: new Date().toISOString(), wikitext }), 'utf8')
}

async function titlesForSite(
  http: HttpClient,
  site: KnowledgeSite,
  maxPages: number,
): Promise<Array<{ title: string; categories: string[] }>> {
  const out = new Map<string, string[]>()
  for (const category of site.categories ?? []) {
    try {
      const titles = await categoryMembers(http, site.api, category, {
        referer: site.referer,
        timeoutMs: 20000,
      })
      for (const title of titles) {
        const prev = out.get(title) ?? []
        if (!prev.includes(category)) prev.push(category)
        out.set(title, prev)
      }
    } catch (e) {
      console.warn(`  ! category ${category}: ${(e as Error).message}`)
    }
  }
  for (const prefix of site.prefixes ?? []) {
    try {
      const titles = await allPagesPrefix(http, site.api, prefix, {
        referer: site.referer,
        timeoutMs: 20000,
        maxPages: 3,
      })
      for (const title of titles) {
        if (!out.has(title)) out.set(title, [])
      }
    } catch (e) {
      console.warn(`  ! prefix ${prefix}: ${(e as Error).message}`)
    }
  }
  return [...out.entries()].slice(0, maxPages).map(([title, categories]) => ({ title, categories }))
}

async function main(): Promise<void> {
  const opt = parseArgs(process.argv.slice(2))
  const http = new HttpClient({ timeoutMs: 20000, pauseMs: 120, maxBytes: 2_000_000 })
  const existing = loadExisting(opt.registry)
  const selected = opt.works.length
    ? opt.works.map((w) => WORK_BY_NAME.get(w)).filter((w): w is WorkKnowledgeSpec => Boolean(w))
    : WORK_CATALOG
  if (opt.works.length && selected.length !== opt.works.length) {
    console.warn('unknown works:', opt.works.filter((w) => !WORK_BY_NAME.has(w)).join(', '))
  }

  const entries: KnowledgeEntry[] = []
  const conflicts: KnowledgeConflict[] = []
  const skipped: KnowledgeSkip[] = []
  const workStats: KnowledgePayload['works'] = {}
  const seen = new Map<string, KnowledgeEntry>()
  const audit: Record<string, unknown> = {}

  for (const work of selected) {
    const sourceNames = work.sites.map((s) => s.name)
    workStats[work.work] = { status: work.status, sources: sourceNames, ...(work.reason ? { reason: work.reason } : {}) }
    const auditWork: Record<string, unknown> = { status: work.status, sources: {}, reason: work.reason ?? '' }
    audit[work.work] = auditWork
    if (!work.sites.length) continue

    console.log(`\n## ${work.work} (${work.status})`)
    let before = entries.length
    for (const site of work.sites) {
      console.log(` - ${site.name}`)
      const titles = await titlesForSite(http, site, opt.maxPagesPerSource)
      console.log(`   titles ${titles.length}`)
      let fetched = 0
      let extracted = 0
      let skippedExisting = 0
      const pageTexts = new Map<string, string>()
      const uncached: string[] = []
      for (const { title } of titles) {
        const hit = readCachedPage(opt.cache, work.work, title, opt.resume, opt.maxAgeDays)
        if (hit !== null) pageTexts.set(title, hit)
        else uncached.push(title)
      }
      if (uncached.length) {
        const batched = await mwWikitextBatch(http, site.api, uncached, {
          referer: site.referer,
          timeoutMs: 25000,
          maxBytes: 4_000_000,
          chunkSize: opt.batchSize,
        })
        for (const [title, text] of batched) {
          pageTexts.set(title, text)
          writeCachedPage(opt.cache, work.work, site, title, text)
        }
      }
      for (const { title, categories } of titles) {
        if (opt.limit > 0 && entries.length - before >= opt.limit) break
        let wikitext = pageTexts.get(title) ?? ''
        if (!wikitext) {
          try {
            wikitext = await mwWikitext(http, site.api, title, {
              referer: site.referer,
              timeoutMs: 20000,
              maxBytes: 2_000_000,
            })
            if (wikitext) writeCachedPage(opt.cache, work.work, site, title, wikitext)
          } catch (e) {
            skipped.push({ work: work.work, pageTitle: title, source: site.name, reason: `fetch: ${(e as Error).message}` })
            continue
          }
        }
        if (!wikitext.trim()) {
          skipped.push({ work: work.work, pageTitle: title, source: site.name, reason: 'empty wikitext' })
          continue
        }
        fetched += 1
        const entry = extractEntry(work.work, site, title, wikitext, categories)
        if (!entry) {
          skipped.push({ work: work.work, pageTitle: title, source: site.name, reason: 'filtered' })
          continue
        }
        if (existing.names.has(normalizeName(entry.canonical))) {
          skippedExisting += 1
          skipped.push({ work: work.work, pageTitle: title, source: site.name, reason: `already in registry: ${entry.canonical}` })
          continue
        }
        const key = normalizeName(entry.canonical)
        const prev = seen.get(key)
        if (prev) {
          if (prev.work !== entry.work) {
            conflicts.push({
              canonical: entry.canonical,
              workA: prev.work,
              workB: entry.work,
              sourceA: prev.source,
              sourceB: entry.source,
              reason: '跨作品同名 canonical，写入前需消歧',
            })
            skipped.push({ work: work.work, pageTitle: title, source: site.name, reason: `conflict with ${prev.work}` })
          } else {
            // 同作品同名的不同形态（如三月七•存护/三月七•巡猎）合并为别名，不重复登记。
            const aliases = new Set([...(prev.aliases ?? []), ...(entry.aliases ?? [])])
            if (entry.pageTitle && entry.pageTitle !== prev.pageTitle) aliases.add(entry.pageTitle)
            prev.aliases = [...aliases].filter((v) => v && v !== prev.canonical).slice(0, 16)
            if (!prev.en && entry.en) prev.en = entry.en
            if (!prev.ja && entry.ja) prev.ja = entry.ja
            if (!prev.ko && entry.ko) prev.ko = entry.ko
            if (prev.sourceTier !== 'official' && entry.sourceTier === 'official') prev.source = entry.source
          }
          continue
        }
        seen.set(key, entry)
        entries.push(entry)
        extracted += 1
      }
      ;(auditWork.sources as Record<string, unknown>)[site.name] = {
        api: site.api,
        titles: titles.length,
        fetched,
        extracted,
        skippedExisting,
      }
    }
    console.log(`   +${entries.length - before} entries`)
  }

  // 原版 `music.py` 里的曲目已经是人工审核过的歌名与外文名；把它们作为 song 种子，
  // 再统一补歌词链接。这样知识库不会只剩 Wiki 专辑页，而丢掉已有的 OST 表。
  try {
    const registry = JSON.parse(readFileSync(opt.registry, 'utf8')) as { objects?: Array<Record<string, unknown>> }
    for (const obj of registry.objects ?? []) {
      const category = String(obj.category ?? '')
      if (!/(曲目|音乐|ost)/iu.test(category)) continue
      const canonical = String(obj.canonical ?? '').trim()
      if (!canonical) continue
      const work = WORK_CATALOG.find((w) =>
        [w.work, ...w.aliases].some((a) => a && category.includes(a)),
      )?.work
      if (!work) continue
      const key = normalizeName(canonical)
      if (seen.has(key)) continue
      const entry: KnowledgeEntry = {
        id: `${work}|song|${canonical}`,
        work,
        kind: 'song',
        canonical,
        en: String(obj.en ?? ''),
        ja: String(obj.ja ?? ''),
        ko: String(obj.ko ?? ''),
        aliases: Array.isArray(obj.aliases) ? obj.aliases.map(String) : [],
        modes: ['bi'],
        category: `曲目/${work}`,
        note: `来自原版音乐表；${String(obj.note ?? '')}`.slice(0, 240),
        source: 'authoritative-kb:music.py',
        sourceTier: 'official',
        confidence: 'high',
        status: 'auto',
      }
      seen.set(key, entry)
      entries.push(entry)
    }
    console.log(`\nseeded existing songs: ${entries.filter((e) => e.kind === 'song').length}`)
  } catch (e) {
    console.warn(`seed existing songs failed: ${(e as Error).message}`)
  }

  const payload: KnowledgePayload = {
    schema: 'calib-wiki-knowledge/1',
    generated: new Date().toISOString(),
    engineRoot: join(root, 'engine'),
    works: workStats,
    entries,
    conflicts,
    skipped,
  }
  mkdirSync(dirname(opt.out), { recursive: true })
  writeFileSync(opt.out, JSON.stringify(payload, null, 2), 'utf8')
  const auditPath = join(dirname(opt.out), 'wiki_source_audit.json')
  writeFileSync(auditPath, JSON.stringify({ generated: payload.generated, registry: opt.registry, works: audit }, null, 2), 'utf8')

  const byWork: Record<string, number> = {}
  const byKind: Record<string, number> = {}
  for (const e of entries) {
    byWork[e.work] = (byWork[e.work] ?? 0) + 1
    byKind[e.kind] = (byKind[e.kind] ?? 0) + 1
  }
  console.log(`\nwrote ${entries.length} entries -> ${opt.out}`)
  console.log('by work', byWork)
  console.log('by kind', byKind)
  console.log(`conflicts ${conflicts.length}, skipped ${skipped.length}, existing ${existing.objects}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
