#!/usr/bin/env node

/**
 * split-run 迁移差分门禁：纯函数口径与 Python oracle 逐键对齐。
 *
 * 基准是源仓 `features/split/video_split.py` 本身（plan_split / parse_* /
 * classify / _target_ext / _copy_cmd / _encode_cmd / _unique / hms / stamp），
 * TS 侧是 `apps/desktop/src/main/services/split-core.ts`。
 *
 * 覆盖 ≥12 组：points 正常/重复/反序/含 00:00:00/越界/超近切点/只剩 0；
 * durations 正常/超片长/超短片/片尾追加/片尾余量过小/单段；混用语法报错；
 * _target_ext 白名单各分支；copy/encode argv 逐字节；_unique 从 _2 起；
 * hms/stamp 边界。
 *
 * 用法：node tools/parity/split-parity.mjs
 * 退出码：0 一致；1 有差异
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const PY_SRC = path.resolve(ROOT, '..', '视频工具箱', 'src')
const OUT_DIR = path.join(ROOT, 'docs', 'round13', 'parity')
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

const goldenFile = path.join(OUT_DIR, 'split.golden.json')
let golden
if (process.argv.includes('--record')) {
  const py = run('python', [path.join(ROOT, 'tools', 'parity', 'oracles', 'split_oracle.py')], {
    cwd: PY_SRC
  })
  if (py.code !== 0) {
    console.error('[parity] Python oracle 失败：' + (py.stderr || py.stdout).slice(0, 800))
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

const ts = run(NODE, ['--import', 'tsx', 'tools/parity/split-actual.mts'], { cwd: ROOT })
if (ts.code !== 0) {
  console.error('[parity] TS 侧失败：' + (ts.stderr || ts.stdout).slice(0, 800))
  process.exit(1)
}
const actual = jsonOf(ts.stdout, 'ts split core')

const actualFile = path.join(OUT_DIR, 'split.actual.json')
fs.writeFileSync(actualFile, JSON.stringify(actual, null, 2), 'utf8')

const diff = run(NODE, [COMPARE, '--golden', goldenFile, '--actual', actualFile], { cwd: ROOT })
if (diff.code === 0) {
  console.log('[parity] OK   split（points×7 / durations×6 / 混用 / 解析 / 白名单 / argv / 命名 / 时间格式）')
  process.exit(0)
}
console.log('[parity] FAIL split')
console.log(
  (diff.stdout || diff.stderr)
    .split('\n')
    .slice(0, 30)
    .map((line) => '   ' + line)
    .join('\n')
)
process.exit(1)
