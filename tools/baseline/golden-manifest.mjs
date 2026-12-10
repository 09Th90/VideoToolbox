#!/usr/bin/env node
// @version 4.22.5

/**
 * 黄金语料基线清单（P0-T12）。
 *
 * 目标：把仓库里可复现的字幕样本固化成内容哈希清单，任何字符级漂移都能被发现。
 * 只做静态盘点，不调用 LLM、不跑校准；期望变更集合在 P4/P7 的评测 harness 里补。
 *
 * 用法：
 *   node tools/baseline/golden-manifest.mjs           # 生成/更新 docs/baseline/golden-manifest.json
 *   node tools/baseline/golden-manifest.mjs --check   # 校验当前文件与清单一致
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const FIXTURES = path.join(ROOT, 'tools', 'fixtures')
const OUTPUT = path.join(ROOT, 'docs', 'baseline', 'golden-manifest.json')

/** 12 个校准模式（与 apps/desktop/src/shared/calib-modes.ts 对齐）。 */
const MODES = ['bi', 'ja', 'jpe', 'ko', 'ak', 'akko', 'endo', 'zho', 'pgr', 'pgren', 'wwoc', 'react']

function modeOf(file) {
  const base = path.basename(file, '.srt')
  if (base === 'fixture_bi') return { mode: 'bi', variant: 'baseline' }
  if (base === 'fixture_bi_crlf') return { mode: 'bi', variant: 'crlf' }
  if (base === 'fixture_endo') return { mode: 'endo', variant: 'baseline' }
  if (base === 'fixture_fixen') return { mode: 'bi', variant: 'fix-en' }
  const match = /^mode_([a-z]+)$/.exec(base)
  if (match) return { mode: match[1], variant: 'baseline' }
  return { mode: 'unknown', variant: 'unknown' }
}

function sha256(buffer) {
  return `sha256:${createHash('sha256').update(buffer).digest('hex')}`
}

function inspect(file) {
  const buffer = fs.readFileSync(file)
  const text = buffer.toString('utf8')
  const hasBom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
  const crlf = (text.match(/\r\n/g) || []).length
  const lf = (text.match(/(?<!\r)\n/g) || []).length
  const eol = crlf > 0 && lf > 0 ? 'mixed' : crlf > 0 ? 'crlf' : 'lf'
  const cueCount = text.split(/\r?\n\r?\n/).filter((block) => /^\d+\s*$/m.test(block) && /-->/.test(block)).length
  const { mode, variant } = modeOf(file)
  return {
    file: path.relative(ROOT, file).replace(/\\/g, '/'),
    mode,
    variant,
    bytes: buffer.length,
    sha256: sha256(buffer),
    bom: hasBom,
    eol,
    cueCount
  }
}

function build() {
  const files = fs
    .readdirSync(FIXTURES)
    .filter((name) => name.toLowerCase().endsWith('.srt'))
    .sort()
    .map((name) => inspect(path.join(FIXTURES, name)))

  const covered = MODES.filter((mode) => files.some((entry) => entry.mode === mode))
  const missing = MODES.filter((mode) => !covered.includes(mode))
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    fixturesDir: 'tools/fixtures',
    modes: MODES,
    coverage: { covered, missing },
    variants: {
      fixation: files.some((entry) => entry.variant === 'fix-en'),
      crlf: files.some((entry) => entry.eol === 'crlf'),
      bom: files.some((entry) => entry.bom)
    },
    files
  }
}

const manifest = build()
if (process.argv.includes('--check')) {
  if (!fs.existsSync(OUTPUT)) {
    console.error(`清单不存在：${path.relative(ROOT, OUTPUT)}`)
    process.exit(1)
  }
  const saved = JSON.parse(fs.readFileSync(OUTPUT, 'utf8'))
  const savedMap = new Map(saved.files.map((entry) => [entry.file, entry]))
  const problems = []
  for (const entry of manifest.files) {
    const previous = savedMap.get(entry.file)
    if (!previous) problems.push(`新增样本未入清单：${entry.file}`)
    else if (previous.sha256 !== entry.sha256) problems.push(`哈希漂移：${entry.file}`)
  }
  for (const previous of saved.files) {
    if (!manifest.files.some((entry) => entry.file === previous.file)) problems.push(`样本缺失：${previous.file}`)
  }
  if (problems.length > 0) {
    console.error('=== GOLDEN MANIFEST FAIL ===')
    for (const problem of problems) console.error(` - ${problem}`)
    process.exit(1)
  }
  console.log(`=== GOLDEN MANIFEST OK === ${manifest.files.length} 个样本，缺失模式：${manifest.coverage.missing.join(', ') || '无'}`)
} else {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true })
  fs.writeFileSync(OUTPUT, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  console.log(`written: ${path.relative(ROOT, OUTPUT)}`)
  console.log(`fixtures=${manifest.files.length} covered=${manifest.coverage.covered.length}/12 missing=${manifest.coverage.missing.join(',') || 'none'}`)
}
