#!/usr/bin/env node

/**
 * merge-run 差分门禁：Python oracle golden vs TS merge-core 实际值。
 *
 * 场景（≥10）：
 *   perfect 同名+时长一致 / name_only 同名时长差大 / duration 不同名按时长 /
 *   m4a 优先于 weba / selection 命中与未命中 / force 纳入 name_only /
 *   ssa→ass 归一 / 非法字幕扩展名 warning / assMode burn·mkv·ignore /
 *   输出命名冲突 _1/_2 / audioType=auto 的 aac·非 aac 判定 / argv 四分支 + 重编码。
 *
 * 用法：node tools/parity/merge-parity.mjs
 * 退出码：0 一致；1 有差异
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const PY_SRC = path.resolve(ROOT, '..', '视频工具箱', 'src')
const FIXTURE_DIR = path.join(ROOT, '.cache', 'round13', 'merge', 'fixtures')
const CACHE_DIR = path.join(ROOT, '.cache', 'round13', 'merge')
const OUT_DIR = path.join(ROOT, 'docs', 'round13', 'parity')
const NODE = process.execPath
const COMPARE = path.join(ROOT, 'tools', 'parity', 'compare.mjs')

fs.mkdirSync(FIXTURE_DIR, { recursive: true })
fs.mkdirSync(OUT_DIR, { recursive: true })

// ---- 夹具：空壳媒体 + 字幕；时长由两侧同一张桩表决定 -----------------------
const FIXTURE_FILES = [
  'perfect.mp4', 'perfect.m4a', 'perfect.srt',
  'name_only.mp4', 'name_only.m4a',
  'dur_v.mp4', 'dur_a.m4a',
  'prio.mp4', 'prio.m4a', 'prio.weba',
  'sel.mp4', 'sel.m4a',
  'force.mp4', 'force.m4a',
  'sub.mp4', 'sub.m4a', 'sub.ssa',
  'bad.mp4', 'bad.m4a', 'bad.vtt',
  'ass.mp4', 'ass.m4a', 'ass.ass'
]
for (const name of FIXTURE_FILES) {
  const target = path.join(FIXTURE_DIR, name)
  if (!fs.existsSync(target)) fs.writeFileSync(target, 'x')
}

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

const env = {
  ...process.env,
  VT_MERGE_FIXTURE: FIXTURE_DIR,
  VT_MERGE_CACHE: CACHE_DIR
}

const goldenFile = path.join(OUT_DIR, 'merge.golden.json')
let golden
if (process.argv.includes('--record')) {
  const py = run('python', [path.join(ROOT, 'tools', 'parity', 'oracles', 'merge_oracle.py')], {
    cwd: PY_SRC,
    env
  })
  if (py.code !== 0) {
    console.error('[parity] Python oracle 失败：' + (py.stderr || py.stdout).slice(0, 1200))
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

// 旧基线来自 Windows；POSIX 下 path.resolve('D:\\...') 会多拼当前仓根前缀，比对前剥掉。
const stripRepoPrefix = (value) => {
  const prefix = ROOT.replaceAll('\\', '/') + '/'
  if (typeof value === 'string') return value.replaceAll(prefix, '')
  if (Array.isArray(value)) return value.map(stripRepoPrefix)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, stripRepoPrefix(item)]))
  }
  return value
}

const ts = run(NODE, ['--import', 'tsx', 'tools/parity/merge-actual.mts'], { cwd: ROOT, env })
if (ts.code !== 0) {
  console.error('[parity] TS 侧失败：' + (ts.stderr || ts.stdout).slice(0, 1200))
  process.exit(1)
}
const actual = stripRepoPrefix(jsonOf(ts.stdout, 'ts merge core'))

const actualFile = path.join(OUT_DIR, 'merge.actual.json')
fs.writeFileSync(actualFile, JSON.stringify(actual, null, 2), 'utf8')

const diff = run(NODE, [COMPARE, '--golden', goldenFile, '--actual', actualFile], { cwd: ROOT })
if (diff.code === 0) {
  console.log('[parity] OK   merge（scan / pair / selection / force / resolveSub / naming / argv / codecAuto）')
  process.exit(0)
}
console.log('[parity] FAIL merge')
console.log(
  (diff.stdout || diff.stderr)
    .split('\n')
    .slice(0, 40)
    .map((line) => '   ' + line)
    .join('\n')
)
process.exit(1)
