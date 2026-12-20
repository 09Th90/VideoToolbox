#!/usr/bin/env node

/**
 * W2 字幕导出差分门禁：保存▾（5 格式）× 字幕排布▾（4 排布）。
 *
 * Python v3.4.0 的 ASRData 是唯一基准：本脚本跑 `subtitle_export_oracle.py`
 * 产出 srt/txt/ass/json 的逐字节文本（LF 归一）+ vtt 的不支持结论，
 * 再跑 TS 侧 `serializeSubtitle` 比对。
 *
 * 用法：node tools/parity/subtitle-export-parity.mjs
 * 退出码：0 一致；1 有差异
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const PY_ROOT = path.resolve(ROOT, '..', '视频工具箱')
const PY_SRC = path.join(PY_ROOT, 'src')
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

const goldenFile = path.join(OUT_DIR, 'subtitle-export.golden.json')
let golden
if (process.argv.includes('--record')) {
  const py = run('python', [path.join(ROOT, 'tools', 'parity', 'oracles', 'subtitle_export_oracle.py')], {
    cwd: PY_SRC
  })
  if (py.code !== 0) {
    console.error('[parity] Python oracle 失败：' + (py.stderr || py.stdout).slice(0, 600))
    process.exit(1)
  }
  golden = jsonOf(py.stdout, 'python oracle')
  fs.writeFileSync(goldenFile, JSON.stringify(golden, null, 2), 'utf8')
} else {
  if (!fs.existsSync(goldenFile)) {
    console.error('[parity] 缺少冻结 golden：' + goldenFile)
    process.exit(1)
  }
  golden = jsonOf(fs.readFileSync(goldenFile, 'utf8'), 'frozen golden')
}

const ts = run(NODE, ['--import', 'tsx', 'tools/parity/subtitle-export-actual.mts'], { cwd: ROOT })
if (ts.code !== 0) {
  console.error('[parity] TS 导出失败：' + (ts.stderr || ts.stdout).slice(0, 600))
  process.exit(1)
}
const actual = jsonOf(ts.stdout, 'ts export')

const actualFile = path.join(OUT_DIR, 'subtitle-export.actual.json')
fs.writeFileSync(actualFile, JSON.stringify(actual, null, 2), 'utf8')

const diff = run(NODE, [COMPARE, '--golden', goldenFile, '--actual', actualFile], { cwd: ROOT })
if (diff.code === 0) {
  console.log('[parity] OK   字幕导出（保存▾ 5 格式 × 排布▾ 4 排布）')
  process.exit(0)
}
console.log('[parity] FAIL 字幕导出（保存▾ 5 格式 × 排布▾ 4 排布）')
console.log(
  (diff.stdout || diff.stderr)
    .split('\n')
    .slice(0, 30)
    .map((line) => '   ' + line)
    .join('\n')
)
process.exit(1)
