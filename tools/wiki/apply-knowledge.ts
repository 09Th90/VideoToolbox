// @version 4.22.5

/**
 * 审核后落盘：把 `wiki_knowledge.json` / `wiki_lyrics.json` 生成
 * `entities_wiki.py` 与 work catalog，并接入原版 Python 引擎。
 *
 * 默认 dry-run；只有 `--write` 才改原版工程。
 * 铁律：只写 `entities_wiki.py` 与数据 sidecar，不直接改 `entities_part*.py`；
 * `entities.py` 只插入一行 import + extend，原有的手写表完全不动。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import type { KnowledgeEntry, KnowledgePayload, LyricsPayload } from '../../packages/calib-wiki/src/knowledge/types'
import { WORK_CATALOG } from '../../packages/calib-wiki/src/knowledge/works'

interface Options {
  input: string
  lyrics: string
  engine: string
  write: boolean
  includeReview: boolean
  limit: number
}

function parseArgs(argv: string[]): Options {
  let input = resolve(process.cwd(), '.cache', 'wiki-knowledge', 'wiki_knowledge.json')
  let lyrics = resolve(process.cwd(), '.cache', 'wiki-knowledge', 'wiki_lyrics.json')
  let engine = resolve(process.cwd(), 'engine')
  let write = false
  let includeReview = false
  let limit = 0
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '--input' && argv[i + 1]) input = resolve(argv[++i]!)
    else if (a === '--lyrics' && argv[i + 1]) lyrics = resolve(argv[++i]!)
    else if (a === '--engine' && argv[i + 1]) engine = resolve(argv[++i]!)
    else if (a === '--write') write = true
    else if (a === '--include-review') includeReview = true
    else if (a === '--limit' && argv[i + 1]) limit = Number(argv[++i]!)
    else if (a === '--help' || a === '-h') {
      console.log('usage: node tools/wiki/apply-knowledge.mjs [--input wiki_knowledge.json] [--lyrics wiki_lyrics.json] [--engine DIR] [--write] [--include-review] [--limit N]')
      process.exit(0)
    }
  }
  return { input, lyrics, engine, write, includeReview, limit }
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[\s·・:：\-—_（）()]/g, '')
}

function py(value: string): string {
  return JSON.stringify(value)
}

function pyTuple(values: string[]): string {
  if (!values.length) return '()'
  return `(${values.map(py).join(', ')},)`
}

function entityCategory(e: KnowledgeEntry): string {
  if (e.kind === 'npc') return `NPC/${e.work}`
  if (e.kind === 'song') return `曲目/${e.work}`
  return e.category
}

function entityBlock(e: KnowledgeEntry): string {
  const lines = [
    '    Entity(',
    `        ${py(e.canonical)},`,
    `        modes=${pyTuple(e.modes)},`,
    `        en=${py(e.en)},`,
    `        ja=${py(e.ja)},`,
    `        ko=${py(e.ko)},`,
    `        category=${py(entityCategory(e))},`,
    `        aliases=${pyTuple(e.aliases)},`,
    `        note=${py(e.note)},`,
    '    ),',
  ]
  return lines.join('\n')
}

function loadExistingNames(engine: string): Set<string> {
  const paths = [
    join(engine, '.cache', 'kb-20261207', 'entities_before.json'),
  ]
  for (const p of paths) {
    if (!existsSync(p)) continue
    try {
      const data = JSON.parse(readFileSync(p, 'utf8')) as { objects?: Array<Record<string, unknown>> }
      const names = new Set<string>()
      for (const o of data.objects ?? []) {
        const c = String(o.canonical ?? '')
        if (c) names.add(normalizeName(c))
        for (const v of (Array.isArray(o.variants) ? o.variants : [])) names.add(normalizeName(String(v ?? '')))
      }
      return names
    } catch {
      // fall through
    }
  }
  return new Set()
}

function main(): void {
  const opt = parseArgs(process.argv.slice(2))
  if (!existsSync(opt.input)) throw new Error(`input not found: ${opt.input}`)
  const payload = JSON.parse(readFileSync(opt.input, 'utf8')) as KnowledgePayload
  const lyricsPayload = existsSync(opt.lyrics)
    ? (JSON.parse(readFileSync(opt.lyrics, 'utf8')) as LyricsPayload)
    : { schema: 'calib-wiki-lyrics/1' as const, generated: '', songs: [] }
  const existing = loadExistingNames(opt.engine)

  const accepted: KnowledgeEntry[] = []
  const rejected: Array<{ entry: KnowledgeEntry; reason: string }> = []
  const seen = new Set<string>()
  for (const e of payload.entries) {
    if (e.status === 'rejected') continue
    if (e.status === 'review' && !opt.includeReview) {
      rejected.push({ entry: e, reason: 'review-not-approved' })
      continue
    }
    if (existing.has(normalizeName(e.canonical))) {
      rejected.push({ entry: e, reason: 'already-in-registry' })
      continue
    }
    if (seen.has(normalizeName(e.canonical))) {
      rejected.push({ entry: e, reason: 'duplicate-in-batch' })
      continue
    }
    seen.add(normalizeName(e.canonical))
    accepted.push(e)
    if (opt.limit > 0 && accepted.length >= opt.limit) break
  }

  const catalog = {
    schema: 'calib-work-catalog/1',
    generated: new Date().toISOString(),
    works: WORK_CATALOG.map((w) => ({
      work: w.work,
      aliases: w.aliases,
      categoryTag: w.categoryTag,
      status: w.status,
      reason: w.reason ?? '',
    })),
  }

  const body = [
    '# -*- coding: utf-8 -*-',
    '# 由 tools/wiki/apply-knowledge.ts 生成；请改 wiki_knowledge.json 后重跑，不要手改本文件。',
    '"""Wiki 补全实体：角色/NPC/歌曲的官方名、外文名与来源。',
    '',
    '只做元数据与对象登记，不生成 variants；避免未经审核的错形进入替换链。',
    '"""',
    'from __future__ import annotations',
    '',
    'from .entities_base import Entity',
    '',
    'ENTITIES_WIKI = [',
    ...accepted.map(entityBlock),
    ']',
    '',
  ].join('\n')

  console.log(`accepted ${accepted.length}, rejected ${rejected.length}, lyrics songs ${lyricsPayload.songs.length}`)
  console.log('accepted by work', accepted.reduce<Record<string, number>>((acc, e) => {
    acc[e.work] = (acc[e.work] ?? 0) + 1
    return acc
  }, {}))
  console.log('rejected reasons', rejected.reduce<Record<string, number>>((acc, r) => {
    acc[r.reason] = (acc[r.reason] ?? 0) + 1
    return acc
  }, {}))

  if (!opt.write) {
    console.log('dry-run: pass --write to update the Python engine')
    return
  }

  const dataDir = join(opt.engine, 'data', 'entities')
  const sourceDir = join(opt.engine, 'src', 'calib_core', 'data')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(sourceDir, { recursive: true })
  writeFileSync(join(dataDir, 'wiki_knowledge.json'), JSON.stringify(payload, null, 2), 'utf8')
  writeFileSync(join(dataDir, 'wiki_lyrics.json'), JSON.stringify(lyricsPayload, null, 2), 'utf8')
  writeFileSync(join(dataDir, 'wiki_entities.json'), JSON.stringify(accepted.map((e) => ({
    canonical: e.canonical,
    modes: e.modes,
    en: e.en,
    ja: e.ja,
    ko: e.ko,
    category: entityCategory(e),
    aliases: e.aliases,
    note: e.note,
  })), null, 2), 'utf8')
  writeFileSync(join(dataDir, 'wiki_work_catalog.json'), JSON.stringify(catalog, null, 2), 'utf8')
  writeFileSync(join(sourceDir, 'entities_wiki.py'), body, 'utf8')

  const acceptedByWork = accepted.reduce<Record<string, number>>((acc, e) => {
    acc[e.work] = (acc[e.work] ?? 0) + 1
    return acc
  }, {})
  const acceptedByKind = accepted.reduce<Record<string, number>>((acc, e) => {
    acc[e.kind] = (acc[e.kind] ?? 0) + 1
    return acc
  }, {})
  const fullLyrics = lyricsPayload.songs.filter((s) => Object.values(s.languages).some((l) => l.lineCount > 0)).length
  const report = [
    '# 知识库补全覆盖报告',
    '',
    `生成时间：${new Date().toISOString()}`,
    '',
    '## 本轮写入',
    '',
    `- 新实体：${accepted.length}（角色 ${acceptedByKind.role ?? 0} / NPC ${acceptedByKind.npc ?? 0} / 歌曲 ${acceptedByKind.song ?? 0}）`,
    `- 歌词 sidecar：${lyricsPayload.songs.length} 首，其中 ${fullLyrics} 首有逐行文本`,
    `- 被跳过：${rejected.length}（${Object.entries(rejected.reduce<Record<string, number>>((acc, r) => { acc[r.reason] = (acc[r.reason] ?? 0) + 1; return acc }, {})).map(([k, v]) => `${k}=${v}`).join('，') || '无'}）`,
    '',
    '## 分作品',
    '',
    '| 作品 | 源状态 | 本轮新增 | 说明 |',
    '| --- | --- | ---: | --- |',
    ...WORK_CATALOG.map((w) => `| ${w.work} | ${w.status} | ${acceptedByWork[w.work] ?? 0} | ${(w.reason ?? '').replace(/\|/g, '\\|')} |`),
    '',
    '## 口径',
    '',
    '- 只登记官方中文名/外文名/别名/来源，不生成 `variants`；未经审核的错形不会进入替换链。',
    '- 歌词只从公开 Wiki 的 `歌词`/`Lyrics` 段或 `{{Verse translation}}` 抽取；没有逐行文本的歌曲只保留来源链接。',
    '- `manual` / `unsupported` 的作品不是“已补全”，而是没有可审计的批量结构化入口；已有对象保持原状。',
    '',
  ].join('\n')
  writeFileSync(join(dataDir, 'wiki_coverage_after.md'), report, 'utf8')
  writeFileSync(join(dataDir, 'wiki_source_audit.json'), JSON.stringify({
    generated: new Date().toISOString(),
    works: WORK_CATALOG.map((w) => ({
      work: w.work,
      status: w.status,
      sources: w.sites.map((s) => ({ name: s.name, api: s.api, categories: s.categories ?? [], prefixes: s.prefixes ?? [] })),
      reason: w.reason ?? '',
    })),
  }, null, 2), 'utf8')

  const entitiesPath = join(sourceDir, 'entities.py')
  let entitiesPy = readFileSync(entitiesPath, 'utf8')
  if (!entitiesPy.includes('entities_wiki')) {
    const anchor = 'ENTITIES = list(ENTITIES_PART1) + list(ENTITIES_PART2)'
    if (!entitiesPy.includes(anchor)) throw new Error(`anchor not found in ${entitiesPath}`)
    entitiesPy = entitiesPy.replace(
      anchor,
      `${anchor}\nfrom .entities_wiki import ENTITIES_WIKI  # generated by tools/wiki/apply-knowledge.ts\nENTITIES.extend(ENTITIES_WIKI)`,
    )
    writeFileSync(entitiesPath, entitiesPy, 'utf8')
    console.log(`patched ${entitiesPath}`)
  }

  // 根单体脚本仍在使用自带的 ENTITIES 列表；它不能 import 包内相对模块，
  // 因此从 data/entities/wiki_entities.json 读取并追加。
  const monolithPath = join(opt.engine, 'subtitle_calib_merged.py')
  if (existsSync(monolithPath)) {
    let mono = readFileSync(monolithPath, 'utf8')
    if (!mono.includes('wiki_entities.json')) {
      const textMarker = '# ===== text.py ====='
      const textAt = mono.indexOf(textMarker)
      const closeAt = textAt >= 0 ? mono.lastIndexOf(']', textAt) : -1
      if (closeAt < 0) throw new Error(`monolith anchor not found: ${monolithPath}`)
      const block = `

# ===== wiki entities（由 tools/wiki/apply-knowledge.ts 生成）=====
try:
    import json as _vt_wiki_json
    import os as _vt_wiki_os
    import sys as _vt_wiki_sys
    _vt_wiki_path = _vt_wiki_os.path.join(_vt_wiki_os.path.dirname(_vt_wiki_os.path.abspath(__file__)), "data", "entities", "wiki_entities.json")
    if _vt_wiki_os.path.exists(_vt_wiki_path):
        with open(_vt_wiki_path, "r", encoding="utf-8") as _vt_wiki_fp:
            _vt_wiki_data = _vt_wiki_json.load(_vt_wiki_fp)
        ENTITIES.extend(
            Entity(
                canonical=str(_vt_item.get("canonical") or ""),
                modes=tuple(_vt_item.get("modes") or ()),
                en=str(_vt_item.get("en") or ""),
                ja=str(_vt_item.get("ja") or ""),
                ko=str(_vt_item.get("ko") or ""),
                category=str(_vt_item.get("category") or ""),
                aliases=tuple(_vt_item.get("aliases") or ()),
                note=str(_vt_item.get("note") or ""),
            )
            for _vt_item in _vt_wiki_data
            if _vt_item.get("canonical")
        )
except Exception as _vt_wiki_exc:
    print(f"[wiki] entities sidecar skipped: {_vt_wiki_exc}", file=_vt_wiki_sys.stderr)

`
      mono = mono.slice(0, closeAt + 1) + block + mono.slice(closeAt + 1)
      writeFileSync(monolithPath, mono, 'utf8')
      console.log(`patched ${monolithPath}`)
    }
  }
  console.log(`wrote ${join(sourceDir, 'entities_wiki.py')}`)
  console.log(`wrote ${dataDir}`)
}

try {
  main()
} catch (e) {
  console.error(e)
  process.exit(1)
}
