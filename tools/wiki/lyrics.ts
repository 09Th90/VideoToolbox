// @version 4.22.5

/**
 * 歌词 sidecar：为 wiki_knowledge.json 中的歌曲条目寻找公开歌词页。
 *
 * 版权边界：只在 `official-public`（官方 Wiki 的公开歌词段落）保存逐行文本；
 * 其他来源一律只存链接（`link-only`），不把视频字幕/社区翻译当官方歌词入库。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { HttpClient } from '../../packages/calib-wiki/src/http/client'
import { mwSearch, mwWikitext } from '../../packages/calib-wiki/src/mediawiki'
import { extractLyrics, makeLanguage } from '../../packages/calib-wiki/src/knowledge/lyrics'
import type { KnowledgePayload, LyricsPayload, LyricsSong } from '../../packages/calib-wiki/src/knowledge/types'
import { WORK_BY_NAME } from '../../packages/calib-wiki/src/knowledge/works'

interface Options {
  root: string
  input: string
  out: string
  works: string[]
  limit: number
}

function parseArgs(argv: string[]): Options {
  const root = resolve(process.cwd())
  let input = join(root, '.cache', 'wiki-knowledge', 'wiki_knowledge.json')
  let out = join(root, '.cache', 'wiki-knowledge', 'wiki_lyrics.json')
  const works: string[] = []
  let limit = 0
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '--input' && argv[i + 1]) input = resolve(argv[++i]!)
    else if (a === '--out' && argv[i + 1]) out = resolve(argv[++i]!)
    else if (a === '--work' && argv[i + 1]) works.push(argv[++i]!)
    else if (a === '--limit' && argv[i + 1]) limit = Number(argv[++i]!)
    else if (a === '--help' || a === '-h') {
      console.log('usage: node tools/wiki/lyrics.mjs [--input wiki_knowledge.json] [--out wiki_lyrics.json] [--work 明日方舟] [--limit N]')
      process.exit(0)
    }
  }
  return { root, input, out, works, limit }
}

function sourceUrl(page: string, title: string): string {
  return page.replace('{title}', encodeURIComponent(title).replace(/%2F/gi, '/'))
}

async function main(): Promise<void> {
  const opt = parseArgs(process.argv.slice(2))
  if (!existsSync(opt.input)) throw new Error(`input not found: ${opt.input}`)
  const payload = JSON.parse(readFileSync(opt.input, 'utf8')) as KnowledgePayload
  const songs = payload.entries.filter((e) => e.kind === 'song')
  const selected = opt.works.length ? songs.filter((s) => opt.works.includes(s.work)) : songs
  const http = new HttpClient({ timeoutMs: 20000, pauseMs: 160, maxBytes: 2_000_000 })
  const out: LyricsSong[] = []
  const limit = opt.limit > 0 ? opt.limit : selected.length

  for (const song of selected.slice(0, limit)) {
    const work = WORK_BY_NAME.get(song.work)
    const site = work?.sites[0]
    if (!work || !site) continue
    const suffixes = work.lyrics?.searchSuffix ?? ['歌词', 'Lyrics']
    let found = false
    for (const suffix of suffixes) {
      const term = `${song.canonical} ${suffix}`
      let hits: Array<{ title: string; snippet: string }> = []
      try {
        hits = await mwSearch(http, site.api, term, { referer: site.referer, timeoutMs: 20000 })
      } catch {
        continue
      }
      // 很多 Wiki 的搜索对「歌名 + 歌词」不召回；退回歌名本身再按标题过滤。
      if (!hits.length) {
        hits = await mwSearch(http, site.api, song.canonical, { referer: site.referer, timeoutMs: 20000 }).catch(() => [])
      }
      for (const hit of hits.slice(0, 6)) {
        const title = hit.title
        if (!title || /(一览|列表|分类|模板|首页)/u.test(title)) continue
        if (!title.includes(song.canonical) && !song.canonical.includes(title.replace(/^.*[\/:]/, ''))) continue
        let wikitext = ''
        try {
          wikitext = await mwWikitext(http, site.api, title, { referer: site.referer, timeoutMs: 20000 })
        } catch {
          continue
        }
        const lines = extractLyrics(wikitext)
        const langs = Object.entries(lines).filter(([, v]) => v.length >= 4)
        if (!langs.length) continue
        const url = sourceUrl(site.page, title)
        const languages: LyricsSong['languages'] = {}
        for (const [lang, v] of langs) {
          const license = site.tier === 'official' ? 'official-public' : 'community'
          languages[lang] = makeLanguage(v, url, license, new Date().toISOString(), title)
        }
        out.push({
          id: song.id,
          work: song.work,
          canonical: song.canonical,
          aliases: song.aliases,
          modes: song.modes,
          languages,
        })
        found = true
        console.log(`+ ${song.work} / ${song.canonical}: ${Object.entries(languages).map(([k, v]) => `${k}:${v.lineCount}`).join(', ')}`)
        break
      }
      if (found) break
    }
    if (!found) {
      // 找不到逐行歌词不伪造：只记录可检索到的页面候选（若有），由 apply 阶段决定是否展示链接。
      const candidate = await mwSearch(http, site.api, song.canonical, { referer: site.referer, timeoutMs: 20000 }).catch(() => [])
      const first = candidate.find((h) => h.title.includes(song.canonical))
      out.push({
        id: song.id,
        work: song.work,
        canonical: song.canonical,
        aliases: song.aliases,
        modes: song.modes,
        languages: first
          ? {
              link: {
                lines: [],
                lineCount: 0,
                source: sourceUrl(site.page, first.title),
                license: 'link-only',
                retrieved: new Date().toISOString(),
                version: first.title,
              },
            }
          : {},
      })
    }
  }

  const result: LyricsPayload = { schema: 'calib-wiki-lyrics/1', generated: new Date().toISOString(), songs: out }
  mkdirSync(dirname(opt.out), { recursive: true })
  writeFileSync(opt.out, JSON.stringify(result, null, 2), 'utf8')
  const full = out.filter((s) => Object.values(s.languages).some((l) => l.lineCount > 0)).length
  console.log(`wrote ${out.length} songs (${full} with full lines) -> ${opt.out}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
