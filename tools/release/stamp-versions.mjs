#!/usr/bin/env node
// @version 4.22.5
/**
 * 全仓文件版本标识与《文件版本清单》生成器。
 *
 * 目标：让仓库里每个已跟踪文件都能回答“它属于哪一版”。
 *
 * 做法：
 *   1. 首行打标：对当前版本、且有安全注释语法的文件，在首行（或 frontmatter /
 *      shebang / #requires / doctype 之后）写入 `@version <版本>`，幂等改写。
 *   2. 全量清单：用 `git ls-files -s` 的 index blob SHA-1 生成《文件版本清单.md》，
 *      覆盖全部已跟踪文件；JSON/二进制/逐字节夹具/历史归档/第三方原件逐条登记
 *      原因，不强行插入注释。
 *
 * 用法：
 *   node tools/release/stamp-versions.mjs --stamp      # 打标
 *   node tools/release/stamp-versions.mjs --manifest   # 生成清单（要求 tracked 文件已暂存）
 *   node tools/release/stamp-versions.mjs --check      # 只校验，不写入
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const MANIFEST = '文件版本清单.md'
const MANIFEST_ABS = path.join(ROOT, MANIFEST)
const MAX_STAMP_BYTES = 2 * 1024 * 1024

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const VERSION = String(pkg.version || '')
if (!/^\d+\.\d+\.\d+/.test(VERSION)) {
  console.error(`无法从 package.json 读取合法版本号：${VERSION || '(空)'}`)
  process.exit(2)
}

const mode = process.argv.includes('--stamp')
  ? 'stamp'
  : process.argv.includes('--manifest')
    ? 'manifest'
    : process.argv.includes('--check')
      ? 'check'
      : null
if (!mode) {
  console.error('用法：node tools/release/stamp-versions.mjs --stamp | --manifest | --check')
  process.exit(2)
}

const STYLE_BY_EXT = {
  '.ts': ['// ', ''],
  '.tsx': ['// ', ''],
  '.mts': ['// ', ''],
  '.cts': ['// ', ''],
  '.js': ['// ', ''],
  '.jsx': ['// ', ''],
  '.mjs': ['// ', ''],
  '.cjs': ['// ', ''],
  '.cs': ['// ', ''],
  '.css': ['/* ', ' */'],
  '.py': ['# ', ''],
  '.ps1': ['# ', ''],
  '.psm1': ['# ', ''],
  '.yml': ['# ', ''],
  '.yaml': ['# ', ''],
  '.bat': ['rem ', ''],
  '.cmd': ['rem ', ''],
  '.html': ['<!-- ', ' -->'],
  '.htm': ['<!-- ', ' -->'],
  '.md': ['<!-- ', ' -->']
}

const NO_MARKER_REASON = {
  '.json': 'JSON 无注释语法',
  '.jsonl': 'JSONL 无注释语法',
  '.srt': 'SRT 逐字节夹具，禁改',
  '.diff': '补丁逐字节原件',
  '.patch': '补丁逐字节原件',
  '.png': '二进制（界面截图）',
  '.jpg': '二进制',
  '.jpeg': '二进制',
  '.ico': '二进制（图标）',
  '.exe': '二进制（可执行文件）',
  '.zip': '二进制（压缩包）',
  '.7z': '二进制（压缩包）',
  '.txt': '纯文本无安全注释语法',
  '.nvmrc': 'Node 版本文件，禁改',
  '.manifest': 'XML 清单，禁改',
  '.err': '运行日志，禁改'
}

const HISTORY_PREFIXES = ['docs/round', 'docs/baseline/', 'docs/gates/', 'docs/parity/', 'docs/round9/recovery/', 'history/']
const HISTORY_FILES = new Set(['docs/release/v4.20.5-dev.md'])
const CURRENT_DOC_EXCEPTIONS = new Set(['docs/round13/pipeline-state-machine.md'])
const GENERATED_PREFIXES = ['.agents/skills/', '.claude/skills/']
const GENERATED_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'SKILL.md', 'package-lock.json'])
const RUNTIME_PREFIXES = ['data/']
const RUNTIME_FILES = new Set(['subtitle_learned_kb.json', 'inbox/.gitkeep', 'outbox/.gitkeep'])
const THIRD_PARTY_HINTS = ['license', 'copying', '许可', '组件来源']

const CAT_LABEL = {
  current: '当前版本',
  historical: '历史归档',
  thirdParty: '第三方/合规原件',
  generated: '生成文件',
  runtime: '运行期数据/占位'
}
const CAT_VERSION = {
  current: `v${VERSION}`,
  historical: '历史归档',
  thirdParty: '第三方/合规',
  generated: '生成文件',
  runtime: '运行期'
}
const CAT_ORDER = ['current', 'historical', 'thirdParty', 'generated', 'runtime']

function git(args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: ROOT,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024
  })
}

function trackedFiles() {
  return git(['ls-files', '-z']).toString('utf8').split('\0').filter(Boolean)
}

function indexBlobs() {
  const out = git(['ls-files', '-s', '-z']).toString('utf8')
  const map = new Map()
  for (const entry of out.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t')
    if (tab < 0) continue
    const meta = entry.slice(0, tab).split(' ')
    const rel = entry.slice(tab + 1)
    if (meta.length >= 2) map.set(rel, meta[1])
  }
  return map
}

function unstagedFiles() {
  return git(['diff', '--name-only', '-z']).toString('utf8').split('\0').filter(Boolean)
}

function styleFor(rel) {
  if (rel === '.gitignore') return ['# ', '']
  return STYLE_BY_EXT[path.extname(rel).toLowerCase()] || null
}

function classify(rel) {
  if (rel.startsWith('docs/') && CURRENT_DOC_EXCEPTIONS.has(rel)) return 'current'
  if (RUNTIME_FILES.has(rel) || RUNTIME_PREFIXES.some((p) => rel.startsWith(p))) return 'runtime'
  if (GENERATED_FILES.has(rel) || GENERATED_PREFIXES.some((p) => rel.startsWith(p))) return 'generated'
  const base = path.basename(rel).toLowerCase()
  if (THIRD_PARTY_HINTS.some((h) => base.includes(h))) return 'thirdParty'
  if (HISTORY_FILES.has(rel) || HISTORY_PREFIXES.some((p) => rel.startsWith(p))) return 'historical'
  return 'current'
}

function stripCr(line) {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

function markerVersion(line) {
  const m = stripCr(line).match(/@version\s+([0-9A-Za-z._-]+)/i)
  return m ? m[1] : null
}

function isMarkerLine(line) {
  return /^\s*(?:\/\/|#|;|\/\*|<!--|rem\s+)?\s*@version\s+/i.test(stripCr(line))
}

function markerFor(rel) {
  const style = styleFor(rel)
  if (!style) return null
  return `${style[0]}@version ${VERSION}${style[1]}`
}

function insertIndex(rel, lines) {
  let i = 0
  const first = stripCr(lines[0] || '').trim()
  if (first.startsWith('#!')) i = 1
  if (/^#.*coding[:=]/.test(stripCr(lines[i] || ''))) i += 1
  if (first.startsWith('<?xml')) i = 1
  if (first.toLowerCase().startsWith('<!doctype')) i = 1
  if (rel.toLowerCase().endsWith('.bat') || rel.toLowerCase().endsWith('.cmd')) {
    if (stripCr(lines[0] || '').trim().toLowerCase() === '@echo off') i = 1
  }
  if (rel.toLowerCase().endsWith('.ps1') || rel.toLowerCase().endsWith('.psm1')) {
    while (i < lines.length && /^#requires\b/i.test(stripCr(lines[i]).trim())) i += 1
  }
  if (rel.toLowerCase().endsWith('.md')) {
    if (stripCr(lines[0] || '').trim() === '---') {
      for (let j = 1; j < lines.length; j += 1) {
        if (stripCr(lines[j]).trim() === '---') {
          i = j + 1
          break
        }
      }
    }
  }
  return i
}

function stampOne(rel, write) {
  const abs = path.join(ROOT, rel)
  if (!fs.existsSync(abs)) return { status: 'skip', reason: '工作区文件缺失' }
  const buf = fs.readFileSync(abs)
  if (buf.includes(0)) return { status: 'skip', reason: '二进制（含 NUL）' }
  if (buf.length > MAX_STAMP_BYTES) return { status: 'skip', reason: '文件过大（>2MB）' }

  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  const text = buf.toString('utf8').replace(/^\uFEFF/, '')
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split('\n')
  const wanted = markerFor(rel)
  if (!wanted) return { status: 'skip', reason: NO_MARKER_REASON[path.extname(rel).toLowerCase()] || '无注释语法' }

  for (let i = 0; i < Math.min(lines.length, 8); i += 1) {
    if (!isMarkerLine(lines[i])) continue
    const current = markerVersion(lines[i])
    if (current === VERSION) return { status: 'same', line: i + 1 }
    if (!write) return { status: 'replace', line: i + 1, from: current }
    const hadCr = lines[i].endsWith('\r')
    lines[i] = wanted + (hadCr ? '\r' : '')
    fs.writeFileSync(abs, (hasBom ? '\uFEFF' : '') + lines.join('\n'), 'utf8')
    return { status: 'replace', line: i + 1, from: current }
  }

  const idx = insertIndex(rel, lines)
  if (!write) return { status: 'insert', line: idx + 1 }
  lines.splice(idx, 0, wanted + eol)
  fs.writeFileSync(abs, (hasBom ? '\uFEFF' : '') + lines.join('\n'), 'utf8')
  return { status: 'insert', line: idx + 1 }
}

function scan() {
  const tracked = trackedFiles()
  const results = new Map()
  for (const rel of tracked) {
    if (rel === MANIFEST) continue
    const cat = classify(rel)
    if (cat !== 'current') {
      results.set(rel, { cat, status: 'skip', reason: catReason(cat) })
      continue
    }
    const style = styleFor(rel)
    if (!style) {
      results.set(rel, { cat, status: 'skip', reason: NO_MARKER_REASON[path.extname(rel).toLowerCase()] || '无注释语法' })
      continue
    }
    const r = stampOne(rel, mode === 'stamp')
    results.set(rel, { cat, ...r })
  }
  return { tracked, results }
}

function catReason(cat) {
  return {
    historical: '历史归档',
    thirdParty: '第三方/合规原件',
    generated: '生成文件',
    runtime: '运行期数据'
  }[cat] || '非当前版本'
}

function markLabel(row) {
  if (row.status === 'same' || row.status === 'insert' || row.status === 'replace') return '已打标'
  return `未打标：${row.reason || '无注释语法'}`
}

function buildManifest(scanResult) {
  const tracked = scanResult.tracked.filter((rel) => rel !== MANIFEST).sort()
  const blobs = indexBlobs()
  const rows = { current: [], historical: [], thirdParty: [], generated: [], runtime: [] }

  for (const rel of tracked) {
    const row = scanResult.results.get(rel) || { cat: classify(rel), status: 'skip', reason: '未扫描' }
    const abs = path.join(ROOT, rel)
    const size = fs.existsSync(abs) ? fs.statSync(abs).size : 0
    rows[row.cat].push({
      rel,
      version: CAT_VERSION[row.cat],
      mark: row.cat === 'current' ? markLabel(row) : `未打标：${catReason(row.cat)}`,
      sha: blobs.get(rel) || '-',
      size
    })
  }

  const lines = []
  lines.push(`<!-- @version ${VERSION} -->`)
  lines.push('')
  lines.push('# 文件版本清单')
  lines.push('')
  lines.push(`- **当前版本**：v${VERSION}`)
  lines.push('- **生成方式**：`node tools/release/stamp-versions.mjs --manifest`（自动生成，请勿手工编辑）')
  lines.push('- **覆盖范围**：`git ls-files` 的全部已跟踪文件；本清单自身首行打标，因自引用不列入下表 SHA 统计。')
  lines.push('- **SHA-1 口径**：下表为 **git blob SHA-1**（index / HEAD 同口径），可直接与 GitHub tree 上的同名文件逐条比对；普通文件 SHA-1 与此不相等。')
  lines.push(`- **标记口径**：当前版本中可安全注释的文件首行带 \`@version ${VERSION}\`；JSON / 二进制 / 逐字节夹具 / 历史归档 / 第三方原件在表中登记原因与 blob SHA，不强行插入注释。`)
  lines.push('')
  lines.push(`分类说明：**当前版本**＝构成 v${VERSION} 的自研代码、脚本、配置与文档；**历史归档**＝早期轮次快照或旧版发布说明，不属当前版本；**第三方/合规原件**＝上游或法律原件，保持逐字节原样；**生成文件**＝由常量/工具生成，保持同源；**运行期数据/占位**＝程序运行时生成，不入版本管理。`)
  lines.push('')
  lines.push('## 统计')
  lines.push('')
  lines.push('| 分类 | 文件数 |')
  lines.push('| --- | ---: |')
  for (const cat of CAT_ORDER) lines.push(`| ${CAT_LABEL[cat]} | ${rows[cat].length} |`)
  lines.push(`| **合计** | **${tracked.length}** |`)
  lines.push('')

  for (const cat of CAT_ORDER) {
    lines.push(`## ${CAT_LABEL[cat]}（${rows[cat].length} 个）`)
    lines.push('')
    lines.push('| # | 文件 | 所属版本 | 版本标记 | git blob SHA-1（= GitHub） | 字节 |')
    lines.push('|---|------|----------|----------|---------------------------|------|')
    rows[cat].forEach((row, i) => {
      lines.push(`| ${i + 1} | \`${row.rel}\` | ${row.version} | ${row.mark} | \`${row.sha}\` | ${row.size} |`)
    })
    lines.push('')
  }

  lines.push('---')
  lines.push('')
  lines.push(`合计 **${tracked.length}** 个已跟踪文件（不含本清单自身）。`)
  lines.push('')
  fs.writeFileSync(MANIFEST_ABS, lines.join('\n'), 'utf8')
  return { total: tracked.length, counts: Object.fromEntries(CAT_ORDER.map((c) => [c, rows[c].length])) }
}

function checkManifest(scanResult) {
  if (!fs.existsSync(MANIFEST_ABS)) {
    console.error(`缺少 ${MANIFEST}`)
    return 1
  }
  const tracked = scanResult.tracked.filter((rel) => rel !== MANIFEST)
  const blobs = indexBlobs()
  const text = fs.readFileSync(MANIFEST_ABS, 'utf8')
  const rows = new Map()
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\|\s*\d+\s*\|\s*`([^`]+)`\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*`([0-9a-f]{40})`\s*\|\s*(\d+)\s*\|/)
    if (m) rows.set(m[1], { version: m[2].trim(), mark: m[3].trim(), sha: m[4], size: Number(m[5]) })
  }
  const errors = []
  if (rows.size !== tracked.length) errors.push(`清单行数 ${rows.size} ≠ 已跟踪文件数 ${tracked.length}`)
  for (const rel of tracked) {
    if (!rows.has(rel)) errors.push(`清单缺少：${rel}`)
    const sha = blobs.get(rel)
    if (sha && rows.has(rel) && rows.get(rel).sha !== sha) errors.push(`blob SHA 不一致：${rel}`)
  }
  for (const rel of rows.keys()) {
    if (!tracked.includes(rel)) errors.push(`清单多出未跟踪文件：${rel}`)
  }
  if (errors.length) {
    console.error(`清单校验失败（${errors.length} 项）：`)
    for (const e of errors.slice(0, 30)) console.error(`  - ${e}`)
    return 1
  }
  console.log(`清单校验通过：${rows.size} 个文件，blob SHA-1 与 index 一致。`)
  return 0
}

function summarize(scanResult) {
  const counts = { current: 0, historical: 0, thirdParty: 0, generated: 0, runtime: 0 }
  const stamp = { same: 0, insert: 0, replace: 0, skip: 0 }
  for (const row of scanResult.results.values()) {
    counts[row.cat] += 1
    stamp[row.status] = (stamp[row.status] || 0) + 1
  }
  console.log(`版本 v${VERSION}；已跟踪 ${scanResult.tracked.length} 个文件（不含清单）。`)
  console.log(`  当前版本 ${counts.current} / 历史 ${counts.historical} / 第三方 ${counts.thirdParty} / 生成 ${counts.generated} / 运行期 ${counts.runtime}`)
  console.log(`  已最新 ${stamp.same || 0} / 新插入 ${stamp.insert || 0} / 改写 ${stamp.replace || 0} / 不打标 ${stamp.skip || 0}`)
}

function main() {
  if (mode === 'manifest') {
    const dirty = unstagedFiles()
    if (dirty.length) {
      console.error(`工作区有 ${dirty.length} 个已跟踪文件未暂存，清单 SHA 会记录旧 index。请先 git add，或先 stash 本地产物：`)
      for (const f of dirty.slice(0, 15)) console.error(`  - ${f}`)
      return 1
    }
    const scanResult = scan()
    const built = buildManifest(scanResult)
    console.log(`清单已生成：${MANIFEST}，共 ${built.total} 个文件。`)
    for (const cat of CAT_ORDER) console.log(`  ${CAT_LABEL[cat]}：${built.counts[cat]}`)
    return 0
  }

  const scanResult = scan()
  summarize(scanResult)

  if (mode === 'check') {
    let bad = 0
    for (const [rel, row] of scanResult.results) {
      if (row.status === 'insert' || row.status === 'replace') {
        bad += 1
        if (bad <= 20) console.error(`  待修正：${rel}（${row.status}${row.from ? ` ← ${row.from}` : ''}）`)
      }
    }
    if (bad) {
      console.error(`有 ${bad} 个当前版本文件未带 @version ${VERSION}。`)
      return 1
    }
    return checkManifest(scanResult)
  }

  return 0
}

process.exitCode = main()
