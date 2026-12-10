// @version 4.22.5

/**
 * pipeline 整目录拔插验收（Round8 B-3；临时副本 + junction + try/finally；不动真实工程）。
 * 照 tools/library/library-plug-test.mjs 同口径。
 *
 * 流程：
 * 1. 复制工程到 %TEMP%\vt-pipe-plug-<ts>（排除 node_modules / out / dist / .git / docs / data / logs），
 *    node_modules 用 junction 指回真实工程；
 * 2. 基线：pipeline 在位 → 副本内 build + 隔离 Electron 检查（7 导航、#page-pipeline 在场、七页非空）；
 * 3. 移出副本内 src/renderer/src/features/pipeline → build + 检查（6 导航、无 #page-pipeline、其余 6 页未塌陷、consoleErrors=0）；
 * 4. 移回 → build + 检查（7 导航、#page-pipeline 复原）；
 * 5. 逐文件 sha256/size 清单比对，mismatch 必须 0。
 *
 * 失败打 `RED: <id> <原因>` 并非零退出；成功 `PASS red=0 exit=0`。
 *
 * 运行：npm run test:pipeline:plug
 */
'use strict'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const require = createRequire(import.meta.url)
const ELECTRON = require('electron')

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-pipe-plug-'))
const COPY = path.join(WORK, 'app')
const CHECK = path.join(COPY, 'tools', 'pipeline', 'electron-pipeline-pages.js')
const LOG_DIR = path.join(ROOT, 'docs', 'round8', 'logs')
const LOG_FILE = path.join(LOG_DIR, `b-3-pipeline-plug-${STAMP}.log`)
const EVIDENCE_FILE = path.join(LOG_DIR, 'b-3-pipeline-plug-evidence.json')

const PIPE_REL = path.join('apps', 'desktop', 'src', 'renderer', 'src', 'features', 'pipeline')
const PIPE_DIR = path.join(COPY, PIPE_REL)
const HOLD_DIR = path.join(WORK, 'pipeline-hold')
const EXCLUDED_TOP = new Set([
  'node_modules', 'out', 'dist', '.git', 'docs', 'data', 'logs',
  'userData', 'engine', 'installer', '.cache'
])

const lines = []
const failures = []
const evidence = {
  startedAt: new Date().toISOString(),
  root: ROOT,
  copyPath: COPY,
  copySizeBytes: null,
  phases: [],
  nav: { baseline: null, without: null, restored: null },
  build: {},
  manifest: { beforeCount: 0, afterCount: 0, mismatches: [] },
  finishedAt: null,
  exitCode: null
}

function log(text) {
  lines.push(text)
  console.log(text)
}

function red(id, reason) {
  failures.push({ id, reason: String(reason) })
  log(`RED: ${id} ${reason}`)
}

function writeLog() {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.writeFileSync(LOG_FILE, lines.join('\n') + '\n', 'utf8')
  } catch { /* 日志失败不阻断结论 */ }
}

function writeEvidence() {
  try {
    evidence.finishedAt = new Date().toISOString()
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2), 'utf8')
  } catch { /* 证据落盘失败不阻断退出码口径 */ }
}

/** 手工递归拷贝：绕开本机 Node v22.23.2 上 fs.cpSync 递归目录树的 0xC0000005 问题。 */
function copyDirSync(src, dst, filter) {
  fs.mkdirSync(dst, { recursive: true })
  const walk = (current, relPrefix) => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      const rel = relPrefix ? path.join(relPrefix, entry.name) : entry.name
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!filter || filter(full, rel)) walk(full, rel)
      } else if (entry.isFile()) {
        if (filter && !filter(full, rel)) continue
        const target = path.join(dst, rel)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(full, target)
      }
    }
  }
  walk(src, '')
}

function copyProject() {
  copyDirSync(ROOT, COPY, (source, rel) => {
    const top = rel.split(path.sep)[0]
    if (EXCLUDED_TOP.has(top)) return false
    if (rel === 'config.local.json') return false
    return true
  })
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(COPY, 'node_modules'), 'junction')
}

function dirSize(dir) {
  let total = 0
  const walk = (current) => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) { try { total += fs.statSync(full).size } catch { /* ignore */ } }
    }
  }
  walk(dir)
  return total
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase()
}

function hashDir(dir) {
  const out = []
  const walk = (current, relPrefix) => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      const rel = relPrefix ? path.join(relPrefix, entry.name) : entry.name
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) {
        const st = fs.statSync(full)
        out.push({ rel: rel.split(path.sep).join('/'), size: st.size, sha256: sha256File(full) })
      }
    }
  }
  walk(dir, '')
  out.sort((a, b) => a.rel.localeCompare(b.rel))
  return out
}

function manifestDiff(before, after) {
  const mapAfter = new Map(after.map((e) => [e.rel, e]))
  const mismatches = []
  const seen = new Set()
  for (const b of before) {
    seen.add(b.rel)
    const a = mapAfter.get(b.rel)
    if (!a) mismatches.push({ rel: b.rel, issue: 'missing-after-restore' })
    else if (a.size !== b.size) mismatches.push({ rel: b.rel, issue: `size ${b.size} -> ${a.size}` })
    else if (a.sha256 !== b.sha256) mismatches.push({ rel: b.rel, issue: 'sha256 changed' })
  }
  for (const a of after) if (!seen.has(a.rel)) mismatches.push({ rel: a.rel, issue: 'added-after-restore' })
  return mismatches
}

function parseModules(output) {
  const matches = [...String(output || '').matchAll(/(\d+)\s+modules?\s+transformed/gi)]
  const sum = matches.reduce((acc, m) => acc + Number(m[1]), 0)
  return sum > 0 ? sum : null
}

function runBuild(label) {
  log(`\n--- build: ${label} ---`)
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: COPY, encoding: 'utf8', shell: true, timeout: 300000, env: { ...process.env }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  const modules = parseModules(output)
  log(output.trim().slice(-2000))
  if (result.status !== 0) throw new Error(`build 失败（${label}，退出码 ${result.status}）`)
  return { status: result.status, modules }
}

function runCheck(expectPipeline, label, expectNav) {
  log(`\n--- electron check: ${label} (expect pipeline=${expectPipeline ? 1 : 0}, nav=${expectNav ?? 'auto'}) ---`)
  const result = spawnSync(ELECTRON, [CHECK], {
    cwd: COPY, encoding: 'utf8', timeout: 180000,
    env: {
      ...process.env,
      PIPELINE_ROOT: COPY,
      PIPELINE_EXPECT: expectPipeline ? '1' : '0',
      PIPELINE_EXPECT_NAV: expectNav === null || expectNav === undefined ? '' : String(expectNav),
      ELECTRON_ENABLE_LOGGING: '0'
    }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  log(output.trim())
  let summary = null
  const line = output.split(/\r?\n/).find((l) => l.startsWith('SUMMARY_JSON '))
  if (line) {
    try { summary = JSON.parse(line.slice('SUMMARY_JSON '.length).trim()) } catch { summary = null }
  }
  if (result.status !== 0) throw new Error(`Electron 检查失败（${label}，退出码 ${result.status}）`)
  return { status: result.status, summary, output }
}

let mainError = null
let removed = false
let normalBuildDone = false
let beforeManifest = []

try {
  copyProject()
  evidence.copySizeBytes = dirSize(COPY)
  log(`临时副本: ${COPY}`)
  log(`副本体积: ${evidence.copySizeBytes} 字节；node_modules junction → 真实工程`)
  log(`日志: ${LOG_FILE}`)
  if (!fs.existsSync(path.join(PIPE_DIR, 'feature.json'))) {
    throw new Error('临时副本缺少 pipeline/feature.json，拒绝继续')
  }

  const buildBaseline = runBuild('baseline')
  evidence.build.baseline = { modules: buildBaseline.modules, status: buildBaseline.status }
  const checkBaseline = runCheck(true, 'baseline', null)
  if (!checkBaseline.summary) red('baseline.summary', '检查器未返回 SUMMARY_JSON')
  else evidence.nav.baseline = checkBaseline.summary.navCount
  evidence.phases.push({ phase: 'baseline', build: evidence.build.baseline, check: checkBaseline.summary })

  beforeManifest = hashDir(PIPE_DIR)
  evidence.manifest.beforeCount = beforeManifest.length

  fs.renameSync(PIPE_DIR, HOLD_DIR)
  removed = true
  log(`\n已移出 pipeline 目录 → ${HOLD_DIR}`)

  const expectedWithout = evidence.nav.baseline === null ? null : evidence.nav.baseline - 1
  const buildWithout = runBuild('without-pipeline')
  evidence.build.without = { modules: buildWithout.modules, status: buildWithout.status }
  const checkWithout = runCheck(false, 'without-pipeline', expectedWithout)
  evidence.nav.without = checkWithout.summary ? checkWithout.summary.navCount : null
  evidence.phases.push({ phase: 'without-pipeline', build: evidence.build.without, check: checkWithout.summary })

  fs.renameSync(HOLD_DIR, PIPE_DIR)
  removed = false
  log('\n已恢复 pipeline 目录')

  const buildRestored = runBuild('restored')
  evidence.build.restored = { modules: buildRestored.modules, status: buildRestored.status }
  const checkRestored = runCheck(true, 'restored', evidence.nav.baseline)
  evidence.nav.restored = checkRestored.summary ? checkRestored.summary.navCount : null
  evidence.phases.push({ phase: 'restored', build: evidence.build.restored, check: checkRestored.summary })

  const afterManifest = hashDir(PIPE_DIR)
  evidence.manifest.afterCount = afterManifest.length
  evidence.manifest.mismatches = manifestDiff(beforeManifest, afterManifest)

  if (evidence.nav.baseline === null) {
    red('baseline.nav', '基线导航数量缺失')
  } else {
    if (evidence.nav.without !== evidence.nav.baseline - 1) {
      red('without.nav', `移出后导航=${evidence.nav.without}，期望 ${evidence.nav.baseline - 1}`)
    }
    if (evidence.nav.restored !== evidence.nav.baseline) {
      red('restored.nav', `恢复后导航=${evidence.nav.restored}，期望 ${evidence.nav.baseline}`)
    }
  }
  if (evidence.manifest.mismatches.length) {
    red('manifest.sha256', `清单不一致 ${evidence.manifest.mismatches.length} 条：` +
      evidence.manifest.mismatches.map((m) => `${m.rel}(${m.issue})`).join('；'))
  }
  for (const phase of evidence.phases) {
    if (phase.check && phase.check.consoleErrors && phase.check.consoleErrors.length) {
      red(`${phase.phase}.console`, `console.error ${phase.check.consoleErrors.length} 条`)
    }
  }
  normalBuildDone = true
} catch (error) {
  mainError = error
  red('plug.flow', error && error.message ? error.message : String(error))
} finally {
  if (removed && fs.existsSync(HOLD_DIR)) {
    try {
      if (fs.existsSync(PIPE_DIR)) fs.renameSync(PIPE_DIR, path.join(WORK, 'pipeline-dir-conflict'))
      fs.renameSync(HOLD_DIR, PIPE_DIR)
      removed = false
      log('\n[finally] 已恢复 pipeline 目录')
    } catch (restoreError) {
      log('[finally] 恢复 pipeline 目录失败：' + restoreError.message)
      red('finally.restore', restoreError.message)
    }
  }
  if (!normalBuildDone) {
    try {
      log('\n[finally] 重建正常版本（带 pipeline）')
      const finalBuild = runBuild('final-restore')
      runCheck(true, 'final-restore', evidence.nav.baseline)
      evidence.build['final-restore'] = { modules: finalBuild.modules, status: finalBuild.status }
      normalBuildDone = true
    } catch (finalError) {
      log('[finally] 重建正常版本失败：' + finalError.message)
      red('finally.rebuild', finalError.message)
      if (!mainError) mainError = finalError
    }
  }
  try { fs.rmSync(WORK, { recursive: true, force: true }) } catch (cleanupError) {
    log('[清理] 临时目录删除失败（不影响真实工程）：' + cleanupError.message)
  }
}

writeLog()
if (failures.length) {
  evidence.exitCode = 1
  writeEvidence()
  log('\n=== PIPELINE PLUG TEST FAIL ===')
  log(`RED count=${failures.length}`)
  for (const item of failures) log(`RED: ${item.id} ${item.reason}`)
  process.exit(1)
}

evidence.exitCode = 0
writeEvidence()
log('\n=== PIPELINE PLUG TEST PASS ===')
log(`在位/移出/恢复导航=${evidence.nav.baseline}/${evidence.nav.without}/${evidence.nav.restored}；` +
  `清单 ${evidence.manifest.beforeCount} 条，mismatch ${evidence.manifest.mismatches.length}。`)
log('PASS red=0 exit=0')
process.exit(0)
