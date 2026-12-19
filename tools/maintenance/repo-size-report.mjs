#!/usr/bin/env node
// @version 4.24.0

/**
 * 受跟踪文件体积报告（按索引里的 blob 体积统计，Git LFS 指针按指针文本计）。
 *
 * 用法：
 *   node tools/maintenance/repo-size-report.mjs
 *   node tools/maintenance/repo-size-report.mjs --top 50
 *   node tools/maintenance/repo-size-report.mjs --json
 */
import { execFileSync } from 'node:child_process'

const args = process.argv.slice(2)
function option(name, fallback) {
  const index = args.indexOf(`--${name}`)
  if (index < 0 || index + 1 >= args.length) return fallback
  return args[index + 1]
}
const top = Math.max(1, Number(option('top', '30')) || 30)
const asJson = args.includes('--json')

const indexRaw = execFileSync('git', ['ls-files', '-s', '-z'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024
})
const entries = []
for (const record of indexRaw.split('\0')) {
  if (!record) continue
  const tab = record.indexOf('\t')
  if (tab < 0) continue
  const meta = record.slice(0, tab).trim().split(/\s+/)
  const hash = meta[1]
  const path = record.slice(tab + 1)
  if (hash && path) entries.push({ hash, path })
}

const uniqueHashes = [...new Set(entries.map((entry) => entry.hash))]
const sizes = new Map()
if (uniqueHashes.length > 0) {
  const checked = execFileSync('git', ['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
    input: uniqueHashes.join('\n') + '\n',
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  for (const line of checked.split('\n')) {
    const [hash, size] = line.trim().split(/\s+/)
    if (hash && size && /^\d+$/.test(size)) sizes.set(hash, Number(size))
  }
}

let totalBytes = 0
const files = entries.map((entry) => {
  const bytes = sizes.get(entry.hash) ?? 0
  totalBytes += bytes
  return { path: entry.path, bytes }
})
files.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
const topFiles = files.slice(0, top)

if (asJson) {
  console.log(JSON.stringify({ totalFiles: files.length, totalBytes, top: topFiles }, null, 2))
} else {
  console.log(`受跟踪文件：${files.length} 个，总计 ${(totalBytes / 1024 / 1024).toFixed(2)} MiB（索引 blob，LFS 按指针体积计）`)
  console.log(`Top ${topFiles.length}：`)
  for (const file of topFiles) {
    const size = `${(file.bytes / 1024).toFixed(1)} KiB`.padStart(12)
    console.log(`${size}  ${file.path}`)
  }
}