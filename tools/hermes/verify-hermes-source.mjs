/**
 * 全量校验内置 vendor/hermes-agent：
 * 1. 文件集合与 manifest 完全一致（无多余文件、无 __pycache__ / .pyc、无缺失文件、无 .git）；
 * 2. 每个文件 SHA256 与 manifest 一致（manifest.sourceDir 存在时亦核对源仓原文件）；
 * 3. manifest 文件数与实际一致。
 *
 * 用法：node tools/hermes/verify-hermes-source.mjs
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const VENDOR = path.join(root, 'vendor', 'hermes-agent')
const MANIFEST_PATH = path.join(root, 'vendor', 'hermes-agent.manifest.json')

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.name === '.git') throw new Error(`内置内核目录不得包含 .git：${abs}`)
    if (entry.isDirectory()) walk(abs, base, out)
    else if (entry.isFile()) out.push(path.relative(base, abs).split(path.sep).join('/'))
    else throw new Error(`发现非普通文件：${abs}`)
  }
  return out
}

export function verifySource({ quiet = false, vendorDir = VENDOR, manifestPath = MANIFEST_PATH } = {}) {
  if (!fs.existsSync(manifestPath)) throw new Error(`缺少源码清单：${manifestPath}`)
  if (!fs.existsSync(vendorDir)) throw new Error(`缺少内置内核目录：${vendorDir}`)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const expected = new Map(manifest.files.map((f) => [f.path, f]))
  const actualFiles = walk(vendorDir).sort()
  const errors = []

  const actualSet = new Set(actualFiles)
  for (const p of actualFiles) {
    if (p.includes('__pycache__') || p.endsWith('.pyc')) errors.push(`发现字节码缓存：${p}`)
    if (!expected.has(p)) errors.push(`快照目录出现清单外文件：${p}`)
  }
  for (const p of expected.keys()) {
    if (!actualSet.has(p)) errors.push(`快照目录缺失文件：${p}`)
  }

  let mismatches = 0
  for (const [rel, meta] of expected) {
    const dest = path.join(vendorDir, rel)
    if (!fs.existsSync(dest)) continue
    const h = sha256(fs.readFileSync(dest))
    if (h !== meta.sha256) {
      mismatches++
      if (mismatches <= 20) errors.push(`哈希与清单不一致：${rel}`)
    }
    const src = manifest.sourceDir ? path.join(manifest.sourceDir, rel) : null
    if (src && fs.existsSync(src)) {
      const sh = sha256(fs.readFileSync(src))
      if (sh !== meta.sha256) errors.push(`与源仓原文件不一致：${rel}`)
    }
  }

  if (manifest.fileCount !== manifest.files.length || manifest.fileCount !== actualFiles.length) {
    errors.push(`文件计数不一致：manifest.fileCount=${manifest.fileCount} entries=${manifest.files.length} actual=${actualFiles.length}`)
  }
  if (errors.length > 0) {
    throw new Error(`源码快照校验失败（${errors.length} 项）：\n` + errors.slice(0, 30).join('\n'))
  }
  if (!quiet) {
    console.log(`OK: ${actualFiles.length} files byte-identical to manifest (${manifest.fileCount}), no extra/pyc files.`)
  }
  return { fileCount: actualFiles.length, sourceDir: manifest.sourceDir, sourceCommit: manifest.sourceCommit }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifySource()
}
