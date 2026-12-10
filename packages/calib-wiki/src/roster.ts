// @version 4.22.5

/** 名单链：四站抓取 -> 中文名精确匹配 -> 补丁/报告/运行时覆盖层。 */
import fs from 'node:fs'
import path from 'node:path'
import { UA_BOT } from './constants.js'
import { isLatin, normalizeTitle } from './query.js'
import { ROSTER_SITES } from './sites.js'
import type {
  RosterEntity,
  RosterMatch,
  RosterOverlay,
  RosterPatch,
  RosterRegistry,
  RosterReport,
  RosterWorkData
} from './types.js'
import { HttpClient } from './http/client.js'
import { allPagesPrefix, categoryMembers } from './mediawiki.js'

export interface RosterFetchOptions {
  pause?: number
  timeoutMs?: number
  http?: HttpClient
}

export interface RosterPayload {
  schema: 'calib-entity-wiki/1'
  generated: string
  sources: Record<string, { api: string; per_category: Record<string, number> }>
  report: RosterReport
  conflicts: Array<[string, string, string]>
  patches: RosterPatch[]
}

function refererOf(api: string): string {
  return api.replace(/\/api\.php$/, '/')
}

/** 抓一个 wiki 的分类 + 前缀名单；单类失败只记 error，不中断整站。 */
export async function fetchWork(work: string, options: RosterFetchOptions = {}): Promise<RosterWorkData> {
  const config = ROSTER_SITES[work]
  if (!config) throw new Error(`未知作品：${work}`)
  const http =
    options.http ??
    new HttpClient({
      timeoutMs: options.timeoutMs ?? 20000,
      pauseMs: Math.max(0, options.pause ?? 0.15) * 1000,
      userAgent: UA_BOT
    })
  const referer = refererOf(config.api)
  const categories = config.categories ?? (config.category ? [config.category] : [])
  const raw: string[] = []
  const perCategory: Record<string, number> = {}
  const names: string[] = []
  const seen = new Set<string>()
  const nameSources: Record<string, string[]> = {}
  let error = ''

  const add = (title: string, source: string): void => {
    for (const name of normalizeTitle(work, title)) {
      if (!seen.has(name)) {
        seen.add(name)
        names.push(name)
      }
      ;(nameSources[name] ??= []).push(source)
    }
  }

  for (const category of categories) {
    try {
      const got = await categoryMembers(http, config.api, category, { referer, timeoutMs: options.timeoutMs })
      perCategory[category] = got.length
      raw.push(...got)
      for (const title of got) add(title, `cat:${category}`)
    } catch (caught) {
      error = `${(caught as Error).name}: ${(caught as Error).message}`
      perCategory[category] = 0
    }
  }
  for (const prefix of config.prefixes ?? []) {
    try {
      const got = await allPagesPrefix(http, config.api, prefix, { referer, timeoutMs: options.timeoutMs })
      perCategory[`prefix:${prefix}`] = got.length
      raw.push(...got)
      for (const title of got) add(title, `prefix:${prefix}`)
    } catch (caught) {
      error = `${(caught as Error).name}: ${(caught as Error).message}`
      perCategory[`prefix:${prefix}`] = 0
    }
  }

  return { work, api: config.api, categories, perCategory, raw, names, nameSources, error }
}

/** 依次抓全部站点（顺序稳定，便于报告对拍）。 */
export async function fetchAllRoster(
  works: string[] = Object.keys(ROSTER_SITES),
  options: RosterFetchOptions = {}
): Promise<Record<string, RosterWorkData>> {
  const out: Record<string, RosterWorkData> = {}
  for (const work of works) out[work] = await fetchWork(work, options)
  return out
}

/** 只做「中文名 -> 作品」精确匹配；英文名（终末地）走对象库 en 字段。 */
export function matchRoster(reg: RosterRegistry, fetched: Record<string, RosterWorkData>): RosterMatch {
  const name2work: Record<string, string> = {}
  const name2conf: Record<string, 'high' | 'low'> = {}
  const ambiguous = new Set<string>()
  const conflicts: Array<[string, string, string]> = []

  for (const [work, data] of Object.entries(fetched)) {
    for (const name of data.names) {
      if (isLatin(name)) continue
      const sources = data.nameSources[name] ?? []
      const confidence: 'high' | 'low' = sources.some((source) => source.startsWith('cat:')) ? 'high' : 'low'
      const prev = name2work[name]
      if (prev && prev !== work) {
        conflicts.push([name, prev, work])
        // 两边都是高置信才算真歧义；低置信（名词注释类通用词）直接让位
        if (confidence === 'high' && name2conf[name] === 'high') {
          ambiguous.add(name)
          delete name2work[name]
          delete name2conf[name]
        } else if (confidence === 'high') {
          name2work[name] = work
          name2conf[name] = confidence
        }
        continue
      }
      if (!ambiguous.has(name)) {
        name2work[name] = work
        name2conf[name] = confidence
      }
    }
  }

  const en2work: Record<string, string> = {}
  for (const [work, data] of Object.entries(fetched)) {
    for (const name of data.names) {
      if (isLatin(name)) {
        const key = name.toLowerCase()
        if (!(key in en2work)) en2work[key] = work
      }
    }
  }

  const patches: RosterPatch[] = []
  const matched: Record<string, string> = {}
  for (const [id, entity] of reg) {
    let work = name2work[id]
    let confidence: RosterPatch['confidence'] = name2conf[id] ?? 'low'
    let evidence = work ? `分类匹配（${confidence}）` : ''
    if (!work && entity.en) {
      for (const part of String(entity.en).split('/')) {
        const probe = part.trim().toLowerCase()
        if (probe && probe in en2work) {
          work = en2work[probe]
          confidence = 'medium'
          evidence = `英文名匹配 en=${part.trim()}`
          break
        }
      }
    }
    if (work) {
      matched[id] = work
      patches.push({
        id,
        work,
        action: 'set-work',
        confidence,
        evidence,
        category: String(entity.category ?? '')
      })
    }
  }

  const unmatched = [...reg.keys()].filter((id) => !(id in matched))
  return { name2work, en2work, conflicts, matched, patches, unmatched }
}

const WORK_TAGS = ['鸣潮', '明日方舟', '终末地', '战双', '崩坏：星穹铁道', '少女前线2：追放', '重返未来1999', '宝可梦', '边狱巴士', '最终幻想14', '影之刃零', '燕云十六声', '塞尔达传说', '韵律源点', '忘却前夜', '星之救援者', '不完全燃烧', '最终幻想:共鸣']

function pct(value: number, total: number): number {
  return total ? Math.round((value / total) * 1000) / 10 : 0
}

/** 报告：before 只统计源库 category（绝不能把上次覆盖层算进来）。 */
export function buildReport(reg: RosterRegistry, fetched: Record<string, RosterWorkData>, matched: Record<string, string>, patches: RosterPatch[] = []): RosterReport {
  const total = reg.size
  let before = 0
  for (const entity of reg.values()) {
    const category = String(entity.category ?? '')
    if (WORK_TAGS.some((work) => category.includes(work))) before += 1
  }
  const confidence: Record<'high' | 'medium' | 'low', number> = { high: 0, medium: 0, low: 0 }
  let newly = 0
  for (const patch of patches) {
    confidence[patch.confidence] = (confidence[patch.confidence] ?? 0) + 1
    if (!patch.category) newly += 1
  }
  const after = before + newly
  const wikiCounts: Record<string, number> = {}
  const wikiErrors: Record<string, string> = {}
  for (const [work, data] of Object.entries(fetched)) {
    wikiCounts[work] = data.names.length
    if (data.error) wikiErrors[work] = data.error
  }
  return {
    objects: total,
    work_tagged_before: before,
    work_tagged_before_pct: pct(before, total),
    work_matched_by_wiki: Object.keys(matched).length,
    work_newly_tagged: newly,
    work_tagged_after: after,
    work_tagged_after_pct: pct(after, total),
    patch_confidence: confidence,
    wiki_counts: wikiCounts,
    wiki_errors: wikiErrors
  }
}

/** 覆盖层只收 high/medium 且原本无 category 的真补全。 */
export function buildWorkOverlay(
  payload: { generated?: string; patches?: RosterPatch[] },
  minConfidence: Array<'high' | 'medium' | 'low'> = ['high', 'medium']
): RosterOverlay {
  const tags: Record<string, string> = {}
  const skipped: Record<'low' | 'already_tagged' | 'bad_patch', number> = {
    low: 0,
    already_tagged: 0,
    bad_patch: 0
  }
  for (const patch of payload.patches ?? []) {
    if (!patch || patch.action !== 'set-work') {
      skipped.bad_patch += 1
      continue
    }
    if (!minConfidence.includes(patch.confidence)) {
      skipped.low += 1
      continue
    }
    if (patch.category) {
      // 源库已有 category 的条目只做印证，不写入覆盖层，避免改动既有语义
      skipped.already_tagged += 1
      continue
    }
    const id = String(patch.id ?? '').trim()
    const work = String(patch.work ?? '').trim()
    if (!id || !work) {
      skipped.bad_patch += 1
      continue
    }
    tags[id] = work
  }
  return {
    schema: 'calib-entity-work-overlay/1',
    generated: new Date().toISOString().slice(0, 19),
    min_confidence: minConfidence,
    tags,
    skipped,
    source: payload.generated ?? ''
  }
}

/** 2 空格缩进 + 末尾换行的 JSON 落盘（与原版 save 一致）。 */
export function saveJson(payload: unknown, filePath: string): string {
  const absolute = path.resolve(filePath)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return absolute
}

/** 读对象库导出（`calib-entity/1`）或裸对象数组，转成 id -> entity。 */
export function loadRegistryJson(filePath: string): RosterRegistry {
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8')) as
    | { objects?: Array<Record<string, unknown>> }
    | Array<Record<string, unknown>>
  const objects = Array.isArray(data) ? data : (data.objects ?? [])
  const reg: RosterRegistry = new Map()
  for (const item of objects) {
    const id = String(item.id ?? item.canonical ?? '').trim()
    if (!id) continue
    reg.set(id, item as RosterEntity)
  }
  return reg
}
