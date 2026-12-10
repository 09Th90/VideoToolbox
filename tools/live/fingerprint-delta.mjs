// @version 4.22.5

/**
 * C-4 收尾指纹 run-delta（Round9 I7）。
 *
 * 全量回归跑完后执行：对 baseline-before.json 列出的 55 项受保护文件重新取指纹
 * （sha256 + size + mtime_ticks，走捆绑 Python 桥，与基线同口径），逐位比对：
 *  - deltas：非允许补丁的数据 / 源码指纹差异（应为 0）；
 *  - allowedPatch：唯一允许差异 = src/features/live/service.py（C-1 最小补丁，单列）。
 *
 * 另附 electron/python/pythonw/ffmpeg/mpv 残留进程计数。
 *
 * 输出：docs/round9/logs/c-4-fingerprint-delta.json
 * 运行：node tools/live/fingerprint-delta.mjs
 */
'use strict'

import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'

import {
  BASELINE_FILE,
  PYTHON_ROOT,
  ALLOWED_PATCH_RELS,
  snapshotProtected,
  compareWithBaseline
} from './lib/harness.mjs'

const LOG_DIR = path.join(path.resolve(BASELINE_FILE, '..'))
const OUT_FILE = path.join(LOG_DIR, 'c-4-fingerprint-delta.json')

function residualProcesses() {
  const names = ['electron', 'python', 'pythonw', 'ffmpeg', 'mpv']
  const counts = Object.fromEntries(names.map((n) => [n, 0]))
  const samples = Object.fromEntries(names.map((n) => [n, []]))
  try {
    const out = execSync('tasklist /FO CSV /NH', { encoding: 'utf8', windowsHide: true })
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue
      const m = line.match(/^"([^"]+)"/)
      if (!m) continue
      const proc = m[1].toLowerCase()
      for (const n of names) {
        if (proc === n || proc.startsWith(n + '.')) {
          counts[n] += 1
          samples[n].push(m[1])
        }
      }
    }
  } catch {
    /* tasklist 不可用时留 0 */
  }
  return { counts, samples }
}

const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'))
const current = snapshotProtected()
const compare = compareWithBaseline(current)

const allowedRels = new Set(ALLOWED_PATCH_RELS.map((p) => p.split(path.sep).join('/')))
const files = (baseline.files || []).map((b) => {
  const cur = current[b.path]
  const rel = b.path.replace(PYTHON_ROOT + path.sep, '').split(path.sep).join('/')
  const fields = ['sha256', 'size', 'mtime_ticks']
  const changed = fields.some((f) => String(b[f]) !== String(cur?.[f]))
  return {
    rel,
    path: b.path,
    baseline: { sha256: b.sha256, size: b.size, mtime_ticks: b.mtime_ticks },
    current: cur ? { sha256: cur.sha256, size: cur.size, mtime_ticks: cur.mtime_ticks } : null,
    changed,
    allowedPatch: allowedRels.has(rel)
  }
})

const residual = residualProcesses()

const report = {
  generatedAt: new Date().toISOString(),
  baselineFile: path.relative(path.resolve(BASELINE_FILE, '..', '..', '..'), BASELINE_FILE),
  total: files.length,
  unchanged: files.filter((f) => !f.changed).length,
  changed: files.filter((f) => f.changed).length,
  deltas: compare.deltas,
  allowedPatch: compare.allowedPatch,
  dataFingerprintSame: compare.same,
  files,
  residualProcesses: residual
}

fs.mkdirSync(LOG_DIR, { recursive: true })
fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), 'utf8')

console.log(`指纹 run-delta：${report.unchanged}/${report.total} 未变；deltas=${report.deltas.length}；allowedPatch=${report.allowedPatch.length}`)
console.log(`数据指纹一致：${report.dataFingerprintSame}`)
console.log('残留进程：' + JSON.stringify(residual.counts))
if (report.deltas.length > 0) process.exitCode = 1
