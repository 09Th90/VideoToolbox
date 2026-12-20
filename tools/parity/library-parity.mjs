#!/usr/bin/env node

/**
 * library 原生迁移差分门禁：Python oracle vs TS 实现。
 *
 *   node tools/parity/library-parity.mjs [--py-root <Python 仓根>]
 *
 * 流程：
 * 1. 在 .cache/round13/library/ 下构造两侧共享的同构临时媒体目录（中文名 / 点目录 /
 *    thumb_cache 目录 / 大小写扩展名 / 子目录 / 超长文件名），统一固定 mtime；
 * 2. 默认与冻结 golden 比对（跨平台归一化临时路径）；`--record` 时重跑 Python oracle 重录；
 * 3. TS 侧跑 `runLibraryScan` 与 `thumbCacheName`；
 * 4. golden / actual 落 docs/round13/parity/，交 compare.mjs 判红绿，退出码 0 = 对齐。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const readArg = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const repo = path.resolve(import.meta.dirname, '..', '..')
const pyRoot = readArg('--py-root', 'D:\\Agent Work\\软件开发\\视频工具箱')
const pySrc = path.join(pyRoot, 'src')

const cacheRoot = path.join(repo, '.cache', 'round13', 'library')
const fixtureRoot = path.join(cacheRoot, 'parity-fixture', 'media')
const dataRoot = path.join(cacheRoot, 'parity-dataroot')
const outDir = path.join(repo, 'docs', 'round13', 'parity')
fs.mkdirSync(outDir, { recursive: true })
fs.mkdirSync(fixtureRoot, { recursive: true })
fs.mkdirSync(dataRoot, { recursive: true })

// 清理上一轮产物（只动本门禁自己的缓存目录）。
fs.rmSync(fixtureRoot, { recursive: true, force: true })
fs.rmSync(dataRoot, { recursive: true, force: true })
fs.mkdirSync(fixtureRoot, { recursive: true })
fs.mkdirSync(dataRoot, { recursive: true })

const FIXED_MTIME = 1_700_000_000_000

const dummyFiles = [
  ['a 视频(1).mp4', 100],
  ['B 片段.MKV', 200],
  ['中文 名称.avi', 300],
  [path.join('子目录', 'c 镜头.mov'), 400],
  [path.join('子目录', '深层', 'd 镜头.flv'), 500],
  [path.join('.hidden', '隐藏.mp4'), 101],
  [path.join('thumb_cache', '旧图.mp4'), 102],
  ['笔记.txt', 103],
  ['超长文件名测试_这是一个非常长的视频文件名用来验证截取六十字符上限_结尾.webm', 600]
]

for (const [rel, size] of dummyFiles) {
  const full = path.join(fixtureRoot, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, Buffer.alloc(size, 0x61))
}

// 统一固定 mtime：命名里的时间戳两侧必须一致。
const stampTree = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) stampTree(full)
    else fs.utimesSync(full, new Date(FIXED_MTIME), new Date(FIXED_MTIME))
  }
}
stampTree(fixtureRoot)

const env = {
  ...process.env,
  VT_DATA_ROOT: dataRoot,
  VT_PARITY_FIXTURE: fixtureRoot,
  VT_LIB_DURATION_TIMEOUT: '15',
  // 夹具只有空壳/无效媒体：用 Node 本体充当探针（探测快速失败 → 时长 0.0），避免依赖本机 ffmpeg。
  VT_LIB_FFMPEG: process.execPath,
  VT_LIB_FFPROBE: process.execPath
}

const run = (cmd, cmdArgs, opts = {}) => {
  const r = spawnSync(cmd, cmdArgs, { encoding: 'utf8', env, ...opts })
  if (r.status !== 0) {
    console.error(`${cmd} 失败（exit ${r.status}）`)
    console.error((r.stderr || '').slice(-1500))
    process.exit(2)
  }
  return r.stdout
}

const goldenPath = path.join(outDir, 'library.golden.json')
const actualPath = path.join(outDir, 'library.actual.json')

// 临时目录的绝对路径随平台/克隆位置变化；归一到 <REPO> 占位符并统一分隔符后再比对。
const normalizePaths = (value) => {
  if (typeof value === 'string') {
    const slashed = value.replaceAll('\\', '/')
    return slashed.replace(/^.*?\/\.cache\/round13\/library\//, '<REPO>/.cache/round13/library/')
  }
  if (Array.isArray(value)) return value.map(normalizePaths)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizePaths(item)]))
  }
  return value
}

// 缩略图缓存名里的 8 位哈希来自视频绝对路径，跨平台必然不同；非 Windows
// 比对时把哈希折叠为占位符（Windows 本地仍逐位校验冻结哈希）。
const normalizeHashes = (value) => {
  if (typeof value === 'string') return value.replace(/__[0-9a-f]{8}__/g, '__<HASH>__')
  if (Array.isArray(value)) return value.map(normalizeHashes)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeHashes(item)]))
  }
  return value
}

if (process.argv.includes('--record')) {
  const oracle = path.join(import.meta.dirname, 'oracles', 'library_oracle.py')
  const goldenRaw = run('python', [oracle], { cwd: pySrc })
  fs.writeFileSync(goldenPath, JSON.stringify(normalizePaths(JSON.parse(goldenRaw)), null, 2) + '\n', 'utf8')
} else if (!fs.existsSync(goldenPath)) {
  console.error('[parity] 缺少冻结 golden：' + goldenPath)
  process.exit(1)
}

const actualRaw = run(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, 'library-actual.mts')], {
  cwd: repo
})
fs.writeFileSync(actualPath, JSON.stringify(normalizePaths(JSON.parse(actualRaw)), null, 2) + '\n', 'utf8')

let compareGoldenPath = goldenPath
let compareActualPath = actualPath
if (process.platform !== 'win32') {
  const writeNormalized = (source, target) => {
    const normalized = normalizeHashes(normalizePaths(JSON.parse(fs.readFileSync(source, 'utf8'))))
    fs.writeFileSync(target, JSON.stringify(normalized, null, 2) + '\n', 'utf8')
  }
  compareGoldenPath = path.join(cacheRoot, 'library.golden.compare.json')
  compareActualPath = path.join(cacheRoot, 'library.actual.compare.json')
  writeNormalized(goldenPath, compareGoldenPath)
  writeNormalized(actualPath, compareActualPath)
}

const compare = path.join(import.meta.dirname, 'compare.mjs')
const result = spawnSync(
  process.execPath,
  [compare, '--golden', compareGoldenPath, '--actual', compareActualPath],
  { encoding: 'utf8', cwd: repo }
)
process.stdout.write(result.stdout || '')
process.stderr.write(result.stderr || '')
process.exit(result.status ?? 1)
