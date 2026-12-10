#!/usr/bin/env node
// @version 4.22.5

/**
 * 名单链 CLI：从四个 wiki 抓角色/词条名单，补全对象库的作品归属。
 *
 * 用法（等价原版 `python src/calib_entity/cli.py wiki`）：
 *   npm run wiki:roster
 *   npm run wiki:roster -- --work 鸣潮 --work 战双帕弥什 --json
 *   npm run wiki:roster -- --apply-tags
 *
 * 默认读取同级原版工程 `<repo>/../视频工具箱` 的对象库（只读），
 * 产物写回它的 `data/entities/`，schema 与原版完全一致。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  buildReport,
  buildWorkOverlay,
  fetchAllRoster,
  loadRegistryJson,
  matchRoster,
  saveJson,
  type RosterPayload
} from '../../packages/calib-wiki/src/index'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_ENGINE = path.resolve(ROOT, 'engine')

interface Args {
  works: string[]
  registry?: string
  engine: string
  out: string
  overlayOut: string
  applyTags: boolean
  pause: number
  limit: number
  json: boolean
  python: string
}

function parseArgs(argv: string[]): Args {
  const engine = path.resolve(process.env.VT_PYTHON_ROOT || DEFAULT_ENGINE)
  const args: Args = {
    works: [],
    engine,
    out: path.join(engine, 'data', 'entities', 'wiki_supplement.json'),
    overlayOut: path.join(engine, 'data', 'entities', 'wiki_work_overlay.json'),
    applyTags: false,
    pause: 0.35,
    limit: 15,
    json: false,
    python: process.env.VT_PYTHON_EXE || 'py'
  }
  let outExplicit = false
  let overlayExplicit = false
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = (): string => {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error(`${flag} 需要一个值`)
      i += 1
      return next
    }
    switch (flag) {
      case '--work':
        args.works.push(value())
        break
      case '--registry':
        args.registry = path.resolve(value())
        break
      case '--engine':
        args.engine = path.resolve(value())
        if (!outExplicit) args.out = path.join(args.engine, 'data', 'entities', 'wiki_supplement.json')
        if (!overlayExplicit) args.overlayOut = path.join(args.engine, 'data', 'entities', 'wiki_work_overlay.json')
        break
      case '--out':
        args.out = path.resolve(value())
        outExplicit = true
        break
      case '--overlay-out':
        args.overlayOut = path.resolve(value())
        overlayExplicit = true
        break
      case '--apply-tags':
        args.applyTags = true
        break
      case '--pause':
        args.pause = Number(value())
        break
      case '--limit':
        args.limit = Number(value())
        break
      case '--json':
        args.json = true
        break
      case '--python':
        args.python = value()
        break
      case '-h':
      case '--help':
        printHelp()
        process.exit(0)
        break
      default:
        throw new Error(`未知参数：${flag}`)
    }
  }
  if (!Number.isFinite(args.pause) || args.pause < 0) throw new Error('--pause 必须是非负数')
  if (!Number.isFinite(args.limit) || args.limit < 0) throw new Error('--limit 必须是非负数')
  return args
}

function printHelp(): void {
  console.log(`名单链：从四个 wiki 抓名单，补全对象库作品归属

选项：
  --work <作品>       可重复；缺省抓全部（明日方舟/战双帕弥什/鸣潮/终末地）
  --registry <json>   直接读对象库导出（calib-entity/1），不调 Python
  --engine <dir>      引擎根（默认 <repo>/engine；可用 VT_PYTHON_ROOT）
  --out <json>        补丁报告（默认 <engine>/data/entities/wiki_supplement.json）
  --overlay-out <f>   运行时覆盖层（默认 <engine>/data/entities/wiki_work_overlay.json）
  --apply-tags        把 high/medium 补丁写入覆盖层
  --pause <sec>       请求间隔（默认 0.35）
  --limit <n>         控制台最多打印多少条补丁（默认 15）
  --json              机器可读输出
  --python <exe>      Python 解释器（默认 py）`)
}

/** 无 --registry 时只读调原版对象库；必须 use_overlay=False，否则 before 会被上次覆盖层污染。 */
function exportRegistryFromPython(args: Args): Map<string, { en?: string; category?: string }> {
  const engine = args.engine
  if (!fs.existsSync(path.join(engine, 'subtitle_calib_merged.py'))) {
    throw new Error(`原版工程不存在或缺少 subtitle_calib_merged.py：${engine}（可用 --engine 指定）`)
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-wiki-roster-'))
  const outFile = path.join(tempDir, 'entities.json')
  const script = [
    'import json, os, sys',
    'root = os.environ["VT_ENGINE_ROOT"]',
    'sys.path.insert(0, os.path.join(root, "src"))',
    'from calib_entity import spec',
    'reg = spec.build_registry(spec.load_engine(), use_overlay=False)',
    'data = {"schema": "calib-entity/1", "objects": [reg[k].to_dict() for k in reg]}',
    'with open(os.environ["VT_REG_OUT"], "w", encoding="utf-8") as f:',
    '    json.dump(data, f, ensure_ascii=False)'
  ].join('\n')
  const command = args.python
  const prefix = /(?:^|[\\/])py(?:\.exe)?$/i.test(command) ? ['-3.12'] : []
  const result = spawnSync(command, [...prefix, '-c', script], {
    cwd: engine,
    env: {
      ...process.env,
      VT_ENGINE_ROOT: engine,
      VT_REG_OUT: outFile,
      VT_NO_SYNC: '1',
      PYTHONIOENCODING: 'utf-8'
    },
    encoding: 'utf8'
  })
  try {
    if (result.error) throw result.error
    if (result.status !== 0) {
      throw new Error(`对象库导出失败（${command} ${prefix.join(' ')}）：${(result.stderr || result.stdout || '').trim().slice(0, 400)}`)
    }
    return loadRegistryJson(outFile)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

function render(report: RosterPayload['report'], payload: RosterPayload, limit: number): void {
  console.log(
    `对象 ${report.objects} | 作品标注 ${report.work_tagged_before} ` +
      `(${report.work_tagged_before_pct}%) -> ${report.work_tagged_after} (${report.work_tagged_after_pct}%)`
  )
  console.log(`  wiki 命中 ${report.work_matched_by_wiki}：${JSON.stringify(report.wiki_counts)}`)
  console.log(
    `  置信度 ${JSON.stringify(report.patch_confidence)}` +
      (payload.conflicts.length ? `，冲突 ${payload.conflicts.length}` : '')
  )
  for (const patch of payload.patches.slice(0, limit)) {
    const flag = patch.confidence === 'high' ? '✓' : patch.confidence === 'medium' ? '·' : '?'
    console.log(`  ${flag} ${patch.id.padEnd(12)} -> ${patch.work.padEnd(6)} [${patch.confidence}] ${patch.evidence}`)
  }
  if (payload.patches.length > limit) console.log(`  … 另有 ${payload.patches.length - limit} 条`)
  if (Object.keys(report.wiki_errors).length) {
    console.log(`  wiki 错误：${JSON.stringify(report.wiki_errors)}`)
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const reg = args.registry ? loadRegistryJson(args.registry) : exportRegistryFromPython(args)
  const works = args.works.length ? args.works : undefined
  const fetched = await fetchAllRoster(works, { pause: args.pause })
  const matched = matchRoster(reg, fetched)
  const report = buildReport(reg, fetched, matched.matched, matched.patches)
  const payload: RosterPayload = {
    schema: 'calib-entity-wiki/1',
    generated: new Date().toISOString().slice(0, 19),
    sources: Object.fromEntries(
      Object.entries(fetched).map(([work, data]) => [work, { api: data.api, per_category: data.perCategory }])
    ),
    report,
    conflicts: matched.conflicts,
    patches: matched.patches
  }

  if (args.json) {
    console.log(JSON.stringify({ report, conflicts: matched.conflicts, patches: matched.patches }, null, 2))
  } else {
    render(report, payload, args.limit)
  }

  saveJson(payload, args.out)
  console.log(`补丁已写入：${args.out}`)

  if (args.applyTags) {
    const overlay = buildWorkOverlay({ generated: payload.generated, patches: matched.patches })
    saveJson(overlay, args.overlayOut)
    console.log(
      `作品覆盖层已写入：${args.overlayOut}（${Object.keys(overlay.tags).length} 个对象，跳过 ${JSON.stringify(overlay.skipped)}）`
    )
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
