#!/usr/bin/env node
// @version 4.22.5

/**
 * 手动清理运行期临时残留（默认只处理本应用前缀 vt- / vt_）。
 *
 * 用法：
 *   node tools/maintenance/clean-temp.mjs                 # 系统 Temp + 仓库 userData/tmp，24h 前
 *   node tools/maintenance/clean-temp.mjs --dry-run       # 只列出将删除的条目
 *   node tools/maintenance/clean-temp.mjs --age-hours 1   # 缩短保留期
 *   node tools/maintenance/clean-temp.mjs --dir D:\tmp    # 追加扫描目录
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)

function option(name, fallback) {
  const index = args.indexOf(`--${name}`)
  if (index < 0 || index + 1 >= args.length) return fallback
  return args[index + 1]
}

const dryRun = args.includes('--dry-run')
const ageHours = Number(option('age-hours', '24'))
const maxEntries = Number(option('max', '5000'))
const extraDirs = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dir' && args[i + 1]) extraDirs.push(args[i + 1])
}

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const dirs = [process.env.TEMP, process.env.TMP, path.join(repoRoot, 'userData', 'tmp'), ...extraDirs].filter(
  Boolean
)
const cutoff = Date.now() - ageHours * 60 * 60 * 1000
const prefixes = ['vt-', 'vt_']

let scanned = 0
let deleted = 0
let failed = 0
let freed = 0

for (const dir of [...new Set(dirs.map((item) => path.resolve(item)))]) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    continue
  }
  for (const entry of entries) {
    if (deleted >= maxEntries) break
    if (!prefixes.some((prefix) => entry.name.toLowerCase().startsWith(prefix))) continue
    const target = path.join(dir, entry.name)
    let stat
    try {
      stat = fs.statSync(target)
    } catch {
      continue
    }
    if (stat.mtimeMs > cutoff) continue
    scanned += 1
    if (dryRun) {
      console.log(`[dry-run] ${target}`)
      continue
    }
    try {
      if (stat.isDirectory()) {
        const size = dirSize(target)
        fs.rmSync(target, { recursive: true, force: true })
        freed += size
      } else {
        freed += stat.size
        fs.rmSync(target, { force: true })
      }
      deleted += 1
    } catch (error) {
      failed += 1
      console.warn(`[skip] ${target}: ${error.message}`)
    }
  }
}

function dirSize(dir) {
  let total = 0
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const target = path.join(dir, entry.name)
    if (entry.isDirectory()) total += dirSize(target)
    else {
      try {
        total += fs.statSync(target).size
      } catch {
        /* 文件可能已被其他进程删除 */
      }
    }
  }
  return total
}

if (dryRun) {
  console.log(`\n[dry-run] 命中 ${scanned} 项，未删除。`)
} else {
  console.log(
    `清理完成：命中 ${scanned}，删除 ${deleted}，失败 ${failed}，释放 ${(freed / 1024 / 1024).toFixed(1)} MB`
  )
}
