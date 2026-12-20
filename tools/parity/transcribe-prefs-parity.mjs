#!/usr/bin/env node

/**
 * W2 转录页偏好差分门禁：Python v3.4.0 是行为基准，TS 是待验收实现。
 *
 * 对比三项（顺序、取值、文案逐字）：
 *  1. 识别语言下拉 19 项（含历史混写标签，如「日本語」「Italian」）
 *  2. 输出格式枚举 SRT / ASS / VTT / TXT / All
 *  3. 引擎档位显示名 本地 / 云端
 *
 * 用法：node tools/parity/transcribe-prefs-parity.mjs
 * 退出码：0 一致；1 有差异（差异会打印）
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

const goldenFile = path.join(OUT_DIR, 'transcribe-prefs.golden.json')
let golden
if (process.argv.includes('--record')) {
  const py = run('python', [path.join(ROOT, 'tools', 'parity', 'oracles', 'transcribe_prefs_oracle.py'), PY_SRC], {
    cwd: PY_SRC
  })
  if (py.code !== 0) {
    console.error('[parity] Python oracle 失败：' + (py.stderr || py.stdout).slice(0, 400))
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

const ts = run(NODE, ['--import', 'tsx', 'tools/parity/transcribe-prefs-actual.mts'], { cwd: ROOT })
if (ts.code !== 0) {
  console.error('[parity] TS 侧常量读取失败：' + (ts.stderr || ts.stdout).slice(0, 400))
  process.exit(1)
}
const actual = jsonOf(ts.stdout, 'ts prefs')

const actualFile = path.join(OUT_DIR, 'transcribe-prefs.actual.json')
fs.writeFileSync(actualFile, JSON.stringify(actual, null, 2), 'utf8')

const diff = run(NODE, [COMPARE, '--golden', goldenFile, '--actual', actualFile], { cwd: ROOT })
if (diff.code === 0) {
  console.log('[parity] OK   转录页偏好（语言 / 格式 / 档位）')
  process.exit(0)
}
console.log('[parity] FAIL 转录页偏好（语言 / 格式 / 档位）')
console.log(
  (diff.stdout || diff.stderr)
    .split('\n')
    .slice(0, 24)
    .map((line) => '   ' + line)
    .join('\n')
)
process.exit(1)
