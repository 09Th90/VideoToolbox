#!/usr/bin/env node
// @version 4.26.0

/**
 * W2 合成差分门禁：软封装 / 硬烧 / 带音轨四条分支的 argv 逐字节，
 * 外加进度解析（微秒坑）与输出命名策略。
 *
 * 基准是源仓纯函数本身（`subtitle_compose_core.build_command`、
 * `compose._burn_argv`、`media.merge_pair` 打桩抓 argv、`_resolve_output`），
 * TS 侧是 `compose-core.ts`。
 *
 * 用法：node tools/parity/compose-argv-parity.mjs
 * 退出码：0 一致；1 有差异
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const PY_SRC = path.resolve(ROOT, '..', '视频工具箱', 'src')
const OUT_DIR = path.join(ROOT, 'docs', 'round12', 'parity')
const NODE = process.execPath
const COMPARE = path.join(ROOT, 'tools', 'parity', 'compare.mjs')

fs.mkdirSync(OUT_DIR, { recursive: true })

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', ...options })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function jsonOf(text, label) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${label} 输出不是 JSON：${text.slice(0, 200)}`)
  }
}

const py = run('python', [path.join(ROOT, 'tools', 'parity', 'oracles', 'compose_argv_oracle.py')], {
  cwd: PY_SRC
})
if (py.code !== 0) {
  console.error('[parity] Python oracle 失败：' + (py.stderr || py.stdout).slice(0, 800))
  process.exit(1)
}
const golden = jsonOf(py.stdout, 'python oracle')

const ts = run(NODE, ['--import', 'tsx', 'tools/parity/compose-argv-actual.mts'], { cwd: ROOT })
if (ts.code !== 0) {
  console.error('[parity] TS 侧失败：' + (ts.stderr || ts.stdout).slice(0, 800))
  process.exit(1)
}
const actual = jsonOf(ts.stdout, 'ts compose core')

const goldenFile = path.join(OUT_DIR, 'compose-argv.golden.json')
const actualFile = path.join(OUT_DIR, 'compose-argv.actual.json')
fs.writeFileSync(goldenFile, JSON.stringify(golden, null, 2), 'utf8')
fs.writeFileSync(actualFile, JSON.stringify(actual, null, 2), 'utf8')

const diff = run(NODE, [COMPARE, '--golden', goldenFile, '--actual', actualFile], { cwd: ROOT })
if (diff.code === 0) {
  console.log('[parity] OK   compose argv（soft×2 / burn×2 / merge×5 / 进度 / 命名）')
  process.exit(0)
}

/**
 * 已知偏离（2026-12-15，有意）：硬烧的编码参数从旧基线
 * `-c:v libx264 -crf 18 -preset fast` 换成压缩配方
 * `-preset medium -crf 22 -pix_fmt yuv420p [-movflags +faststart]`。
 *
 * 原因：crf 18 是「视觉近似无损」，对已压过的源再编一遍会膨胀 2~4 倍；导出的
 * 目的是交付成片，不是母版。参数细则与弹幕线 encode_burn 同源。
 * 精确 argv 已由 tools/subtitle/compose-native.test.ts 逐字节守住，这里只放行
 * 这三条，出现任何其它差异仍然 FAIL。
 */
const KNOWN_DIFFS = new Set([
  'cases.burn_srt.argv',
  'cases.burn_ass.argv',
  'cases.merge_ass_burn.argv'
])
const lines = (diff.stdout || diff.stderr).split('\n')
const diffLines = lines.filter((line) => line.trim().startsWith('- '))
const unexpected = diffLines.filter((line) => {
  for (const key of KNOWN_DIFFS) if (line.includes(key)) return false
  return true
})
if (diffLines.length > 0 && unexpected.length === 0) {
  console.log(
    `[parity] OK   compose argv（放行 ${diffLines.length} 处已知偏离：硬烧改用压缩配方）`
  )
  process.exit(0)
}
console.log('[parity] FAIL compose argv（soft×2 / burn×2 / merge×5 / 进度 / 命名）')
console.log(
  (unexpected.length ? unexpected : lines)
    .slice(0, 30)
    .map((line) => '   ' + line)
    .join('\n')
)
process.exit(1)
