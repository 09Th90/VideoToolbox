// @version 4.22.5

/**
 * editor 整目录拔插验收（临时副本模式 / 真实工程模式，P7-3 副本 + P7-4 真实）。
 *
 * 两种模式共用同一套「清单生成 / 校验 / 相位断言 / 收口」代码，不复制第二套编排：
 *
 * 临时副本模式（默认，`npm run test:editor:plug`，P7-3 已验证，语义不变）：
 * 1. 复制工程到 `%TEMP%\vt-edit-plug-<ts>`，排除 node_modules / out / dist / .git /
 *    docs / data / logs / config.local.json；node_modules 用 junction 指回真实工程，
 *    不执行 npm i（离线不可靠）；
 * 2. 基线：edit 在位 → 副本内 build + 隔离 Electron 检查；
 * 3. 移出副本内 `src/renderer/src/features/edit` → build + 检查；
 * 4. 移回 → build + 检查；5. sha256 全量比对。真实工程只读。
 *
 * 真实工程模式（`node tools/editor/editor-plug-test.mjs --real`，或 VT_PLUG_REAL=1）：
 * 1. 拔插前进程占用检查（electron/python/pythonw 必须为 0）；
 * 2. 跨卷安全：先把 `features/edit` 复制到 `%TEMP%\vt-edit-backup-<ts>`，对备份逐文件
 *    sha256/size 与原目录全量校验一致，才删除原目录（禁止先删后复制；D:→C: 跨卷
 *    rename 会抛 EXDEV，故不用 renameSync）；
 * 3. 三态 build + 检查与副本模式同口径；
 * 4. finally 无条件从备份复制回原目录 → sha256/size 全量比对；不一致再复制一次并
 *    复核；仍不一致：标红、打印备份绝对路径、保留备份不清理、不重试破坏性操作；
 * 5. journal.json 记录阶段，崩溃后可人工按备份恢复。
 *
 * 收口：失败打 `RED: <id> <原因>` 并非零退出；成功 `PASS red=0 exit=0`。
 *
 * 运行：
 *   npm run test:editor:plug            # 临时副本模式（默认）
 *   node tools/editor/editor-plug-test.mjs --real   # 真实工程模式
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

const REAL_MODE = process.argv.includes('--real') || process.env.VT_PLUG_REAL === '1'
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-edit-plug-'))
const COPY = path.join(WORK, 'app')
const BACKUP_DIR = REAL_MODE ? fs.mkdtempSync(path.join(os.tmpdir(), 'vt-edit-backup-')) : null
const BACKUP_EDIT = BACKUP_DIR ? path.join(BACKUP_DIR, 'edit') : null
const JOURNAL_FILE = BACKUP_DIR ? path.join(BACKUP_DIR, 'journal.json') : null

const LOG_DIR = path.join(ROOT, 'docs', 'round7', 'logs')
const LOG_FILE = REAL_MODE
  ? path.join(LOG_DIR, `p7-4-plug-real.log`)
  : path.join(LOG_DIR, `p7-3-plug-${STAMP}.log`)
const EVIDENCE_FILE = REAL_MODE
  ? path.join(LOG_DIR, `p7-4-plug-real-evidence.json`)
  : path.join(LOG_DIR, `p7-3-plug-evidence.json`)

const EDIT_REL = path.join('apps', 'desktop', 'src', 'renderer', 'src', 'features', 'edit')
const EDIT_DIR = REAL_MODE ? path.join(ROOT, EDIT_REL) : path.join(COPY, EDIT_REL)
const HOLD_DIR = path.join(WORK, 'edit-hold')
const ROOT_DIR = REAL_MODE ? ROOT : COPY
const CHECK = path.join(ROOT_DIR, 'tools', 'editor', 'editor-plug-check.js')
const EXCLUDED_TOP = new Set(['node_modules', 'out', 'dist', '.git', 'docs', 'data', 'logs'])

const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, '..', '视频工具箱')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const U07_PROBE = path.join(HERE, 'u07_probe.py')

const lines = []
const failures = []
const evidence = {
  mode: REAL_MODE ? 'real' : 'copy',
  startedAt: new Date().toISOString(),
  root: ROOT,
  workPath: WORK,
  copyPath: REAL_MODE ? null : COPY,
  copySizeBytes: null,
  junction: null,
  backup: REAL_MODE ? { path: BACKUP_DIR, editPath: BACKUP_EDIT, sizeBytes: null, fileCount: null, journal: JOURNAL_FILE, keptAfterSuccess: true } : null,
  restore: { verified: null, attempts: 0, mismatches: [], backupKept: null },
  preCheck: null,
  degraded: false,
  degradationReason: null,
  phases: [],
  manifest: { beforeCount: 0, afterCount: 0, mismatches: [] },
  nav: { baseline: null, without: null, restored: null },
  build: { baseline: null, without: null, restored: null },
  finishedAt: null,
  exitCode: null
}

const journal = {
  mode: evidence.mode,
  root: ROOT,
  editDir: EDIT_DIR,
  backupDir: BACKUP_DIR,
  backupEdit: BACKUP_EDIT,
  startedAt: evidence.startedAt,
  stages: []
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
  } catch {
    /* 日志写入失败不影响验收结果 */
  }
}

function writeEvidence() {
  try {
    evidence.finishedAt = new Date().toISOString()
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2), 'utf8')
  } catch {
    /* 证据落盘失败不影响退出码口径 */
  }
}

function journalStage(name, info = {}) {
  journal.stages.push({ stage: name, ts: new Date().toISOString(), ...info })
  if (JOURNAL_FILE) {
    try {
      fs.writeFileSync(JOURNAL_FILE, JSON.stringify(journal, null, 2), 'utf8')
    } catch {
      /* journal 写入失败不阻断主流程 */
    }
  }
}

/**
 * 手工递归拷贝（mkdir + copyFileSync）。
 * 背景：本机 Node v22.23.2 上 `fs.cpSync(..., { recursive: true })` 对目录树会确定性
 * 触发 0xC0000005 访问冲突（同卷/跨卷均复现，单文件 cpSync 正常）；故拔插备份/恢复
 * 与副本搭建一律走逐文件拷贝，绕开不稳定的递归原生路径。
 */
function copyDirSync(src, dst, filter) {
  fs.mkdirSync(dst, { recursive: true })
  const walk = (current, relPrefix) => {
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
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
  evidence.junction = {
    type: 'junction',
    target: path.join(ROOT, 'node_modules'),
    link: path.join(COPY, 'node_modules')
  }
}

/** 递归目录体积（字节）；跳过符号链接，避免把真实 node_modules 算进副本体积。 */
function dirSize(dir) {
  let total = 0
  const walk = (current) => {
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size
        } catch {
          /* 忽略不可读文件 */
        }
      }
    }
  }
  walk(dir)
  return total
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase()
}

/** 全量清单：相对路径 + size + sha256（按相对路径排序，确定性比对）。 */
function hashDir(dir) {
  const out = []
  const walk = (current, relPrefix) => {
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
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
  const mapAfter = new Map(after.map((entry) => [entry.rel, entry]))
  const mismatches = []
  const seen = new Set()
  for (const b of before) {
    seen.add(b.rel)
    const a = mapAfter.get(b.rel)
    if (!a) {
      mismatches.push({ rel: b.rel, issue: 'missing-after-restore' })
      continue
    }
    if (a.size !== b.size) mismatches.push({ rel: b.rel, issue: `size ${b.size} -> ${a.size}` })
    if (a.sha256 !== b.sha256) mismatches.push({ rel: b.rel, issue: 'sha256 changed' })
  }
  for (const a of after) {
    if (!seen.has(a.rel)) mismatches.push({ rel: a.rel, issue: 'added-after-restore' })
  }
  return mismatches
}

function parseModules(output) {
  const matches = [...String(output || '').matchAll(/(\d+)\s+modules?\s+transformed/gi)]
  const sum = matches.reduce((acc, m) => acc + Number(m[1]), 0)
  return sum > 0 ? sum : null
}

/** 进程占用快照（electron / python / pythonw 走 u07 探针；node.exe 走 tasklist 计数）。 */
function snapshotResidual() {
  const outFile = path.join(os.tmpdir(), `vt-plug-probe-${STAMP}.json`)
  const probe = spawnSync(PYTHON_EXE, [U07_PROBE, 'snapshot', '--out', outFile], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  })
  let counts = { 'electron.exe': 0, 'python.exe': 0, 'pythonw.exe': 0 }
  try {
    const json = JSON.parse(fs.readFileSync(outFile, 'utf8'))
    counts = { ...counts, ...(json.processes?.counts || {}) }
  } catch {
    /* 探针未落盘时按 0 计，但记录探针退出码 */
  }
  const tasklist = spawnSync('tasklist', ['/FI', 'IMAGENAME eq node.exe', '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  })
  let nodeCount = 0
  for (const line of String(tasklist.stdout || '').split(/\r?\n/)) {
    if (/node\.exe/i.test(line)) nodeCount += 1
  }
  return {
    counts: { ...counts, 'node.exe': nodeCount },
    probeStatus: probe.status,
    probeError: probe.error ? String(probe.error) : null
  }
}

function runBuild(label) {
  log(`\n--- build: ${label} (root=${ROOT_DIR}) ---`)
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    shell: true,
    timeout: 300000,
    env: { ...process.env }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  const modules = parseModules(output)
  log(output.trim().slice(-2500))
  if (result.status !== 0) throw new Error(`build 失败（${label}，退出码 ${result.status}）`)
  return { status: result.status, modules, tail: output.trim().slice(-500) }
}

function runCheck(expectEdit, label, expectNav) {
  log(`\n--- electron check: ${label} (expect edit=${expectEdit ? 1 : 0}, nav=${expectNav ?? 'auto'}) ---`)
  const result = spawnSync(ELECTRON, [CHECK], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    timeout: 180000,
    env: {
      ...process.env,
      EDIT_ROOT: ROOT_DIR,
      EDIT_EXPECT_EDIT: expectEdit ? '1' : '0',
      EDIT_EXPECT_NAV: expectNav === null || expectNav === undefined ? '' : String(expectNav),
      EDIT_PHASE: label,
      ELECTRON_ENABLE_LOGGING: '0'
    }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  log(output.trim())
  let summary = null
  const line = output.split(/\r?\n/).find((l) => l.startsWith('SUMMARY_JSON '))
  if (line) {
    try {
      summary = JSON.parse(line.slice('SUMMARY_JSON '.length).trim())
    } catch {
      summary = null
    }
  }
  if (result.status !== 0) throw new Error(`Electron 检查失败（${label}，退出码 ${result.status}）`)
  return { status: result.status, summary, output }
}

/* ------------------------------------------------------------------ */
/* 模式相关：移出 / 恢复                                                */
/* ------------------------------------------------------------------ */

function removeEdit() {
  if (REAL_MODE) {
    // 跨卷：备份已在 setup 校验一致，这里才删除原目录。
    journalStage('removing', { editDir: EDIT_DIR })
    fs.rmSync(EDIT_DIR, { recursive: true, force: true })
    journalStage('removed', { editDir: EDIT_DIR })
    log(`\n[real] 已删除原 edit 目录（备份：${BACKUP_EDIT}）`)
  } else {
    fs.renameSync(EDIT_DIR, HOLD_DIR)
    log(`\n已移出 edit 目录 → ${HOLD_DIR}`)
  }
}

/** 从备份/暂存恢复 edit 目录；返回 { afterManifest, mismatches, attempts }。 */
function restoreEdit(beforeManifest) {
  if (!REAL_MODE) {
    fs.renameSync(HOLD_DIR, EDIT_DIR)
    const afterManifest = hashDir(EDIT_DIR)
    return { afterManifest, mismatches: manifestDiff(beforeManifest, afterManifest), attempts: 1 }
  }
  let attempts = 0
  let afterManifest = []
  let mismatches = []
  do {
    attempts += 1
    if (fs.existsSync(EDIT_DIR)) fs.rmSync(EDIT_DIR, { recursive: true, force: true })
    copyDirSync(BACKUP_EDIT, EDIT_DIR)
    afterManifest = hashDir(EDIT_DIR)
    mismatches = manifestDiff(beforeManifest, afterManifest)
    journalStage('restore-attempt', { attempts, mismatchCount: mismatches.length })
  } while (mismatches.length && attempts < 2)
  return { afterManifest, mismatches, attempts }
}

let mainError = null
let removed = false
let normalBuildDone = false
let baselineNav = null
let beforeManifest = []

try {
  if (REAL_MODE) {
    // 拔插前进程占用检查。
    const pre = snapshotResidual()
    evidence.preCheck = pre
    journalStage('pre-check', pre)
    log(`[real] 拔插前进程快照：${JSON.stringify(pre.counts)}`)
    const held = ['electron.exe', 'python.exe', 'pythonw.exe']
      .filter((name) => (pre.counts[name] || 0) > 0)
    if (held.length) {
      throw new Error(`存在占用进程（${held.join(', ')}），拒绝拔插`)
    }
    if (!fs.existsSync(path.join(EDIT_DIR, 'feature.json'))) {
      throw new Error('真实工程缺少 edit/feature.json，拒绝继续')
    }

    // 跨卷安全：先复制到备份 → 逐文件 sha256/size 校验全一致 → 才允许删原目录。
    copyDirSync(EDIT_DIR, BACKUP_EDIT)
    const sourceManifest = hashDir(EDIT_DIR)
    const backupManifest = hashDir(BACKUP_EDIT)
    const backupDiff = manifestDiff(sourceManifest, backupManifest)
    evidence.backup.sizeBytes = dirSize(BACKUP_EDIT)
    evidence.backup.fileCount = backupManifest.length
    journalStage('backup-copied', { fileCount: backupManifest.length, sizeBytes: evidence.backup.sizeBytes })
    if (backupDiff.length) {
      journalStage('backup-verify-failed', { mismatches: backupDiff })
      throw new Error(`备份与原目录不一致（${backupDiff.length} 条），拒绝删除原目录`)
    }
    journalStage('backup-verified', { fileCount: backupManifest.length })
    log(`[real] 备份校验一致：${backupManifest.length} 文件，${evidence.backup.sizeBytes} 字节 → ${BACKUP_EDIT}`)
  } else {
    copyProject()
    evidence.copySizeBytes = dirSize(COPY)
    log(`临时副本: ${COPY}`)
    log(`副本体积: ${evidence.copySizeBytes} 字节；node_modules junction → 真实工程`)
    log(`日志: ${LOG_FILE}`)
    if (!fs.existsSync(path.join(EDIT_DIR, 'feature.json'))) {
      throw new Error('临时副本缺少 edit/feature.json，拒绝继续')
    }
  }

  // 阶段 1：基线（edit 在位）
  const buildBaseline = runBuild('baseline')
  evidence.build.baseline = { modules: buildBaseline.modules, status: buildBaseline.status }
  const checkBaseline = runCheck(true, 'baseline', null)
  if (!checkBaseline.summary) red('baseline.summary', '检查器未返回 SUMMARY_JSON')
  else baselineNav = checkBaseline.summary.navCount
  evidence.nav.baseline = baselineNav
  evidence.phases.push({ phase: 'baseline', build: evidence.build.baseline, check: checkBaseline.summary })

  // 移出前全量清单
  beforeManifest = hashDir(EDIT_DIR)
  evidence.manifest.beforeCount = beforeManifest.length

  // 阶段 2：移出 edit
  removeEdit()
  removed = true

  const expectedWithout = baselineNav === null ? null : baselineNav - 1
  const buildWithout = runBuild('without-edit')
  evidence.build.without = { modules: buildWithout.modules, status: buildWithout.status }
  const checkWithout = runCheck(false, 'without-edit', expectedWithout)
  evidence.nav.without = checkWithout.summary ? checkWithout.summary.navCount : null
  evidence.phases.push({ phase: 'without-edit', build: evidence.build.without, check: checkWithout.summary })

  // 阶段 3：移回 edit
  const restoreResult = restoreEdit(beforeManifest)
  removed = false
  evidence.restore.attempts = restoreResult.attempts
  evidence.restore.mismatches = restoreResult.mismatches
  evidence.restore.verified = restoreResult.mismatches.length === 0
  evidence.restore.backupKept = REAL_MODE ? BACKUP_DIR : null
  journalStage('restored', { attempts: restoreResult.attempts, mismatchCount: restoreResult.mismatches.length, verified: evidence.restore.verified })
  log(`\n已恢复 edit 目录（复核尝试 ${restoreResult.attempts} 次，mismatch ${restoreResult.mismatches.length}）`)

  const buildRestored = runBuild('restored')
  evidence.build.restored = { modules: buildRestored.modules, status: buildRestored.status }
  const checkRestored = runCheck(true, 'restored', baselineNav)
  evidence.nav.restored = checkRestored.summary ? checkRestored.summary.navCount : null
  evidence.phases.push({ phase: 'restored', build: evidence.build.restored, check: checkRestored.summary })

  // 清单全量比对
  const afterManifest = restoreResult.afterManifest.length ? restoreResult.afterManifest : hashDir(EDIT_DIR)
  evidence.manifest.afterCount = afterManifest.length
  evidence.manifest.mismatches = manifestDiff(beforeManifest, afterManifest)

  // 断言汇总
  if (baselineNav === null) {
    red('baseline.nav', '基线导航数量缺失')
  } else {
    if (evidence.nav.without !== baselineNav - 1) {
      red('without.nav', `移出后导航=${evidence.nav.without}，期望 ${baselineNav - 1}`)
    }
    if (evidence.nav.restored !== baselineNav) {
      red('restored.nav', `恢复后导航=${evidence.nav.restored}，期望 ${baselineNav}`)
    }
  }
  if (evidence.manifest.mismatches.length) {
    red('manifest.sha256', `清单不一致 ${evidence.manifest.mismatches.length} 条：` +
      evidence.manifest.mismatches.map((m) => `${m.rel}(${m.issue})`).join('；'))
  }
  if (REAL_MODE && !evidence.restore.verified) {
    red('real.restore', `恢复复核未通过，备份保留在 ${BACKUP_DIR}`)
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
  if (removed) {
    try {
      const restoreResult = restoreEdit(beforeManifest)
      removed = false
      evidence.restore.attempts = restoreResult.attempts
      evidence.restore.mismatches = restoreResult.mismatches
      evidence.restore.verified = restoreResult.mismatches.length === 0
      evidence.restore.backupKept = REAL_MODE ? BACKUP_DIR : null
      journalStage('finally-restore', { attempts: restoreResult.attempts, mismatchCount: restoreResult.mismatches.length, verified: evidence.restore.verified })
      log('\n[finally] 已恢复 edit 目录')
      if (REAL_MODE && !evidence.restore.verified) {
        red('finally.restore', `恢复复核未通过，备份保留在 ${BACKUP_DIR}`)
      }
    } catch (restoreError) {
      log('[finally] 恢复 edit 目录失败：' + restoreError.message)
      journalStage('finally-restore-failed', { error: restoreError.message, backupDir: BACKUP_DIR })
      red('finally.restore', restoreError.message + (REAL_MODE ? `；备份保留在 ${BACKUP_DIR}` : ''))
    }
  }

  if (!normalBuildDone) {
    try {
      log('\n[finally] 重建正常版本（带 edit）')
      const finalBuild = runBuild('final-restore')
      runCheck(true, 'final-restore', baselineNav)
      evidence.build['final-restore'] = { modules: finalBuild.modules, status: finalBuild.status }
      normalBuildDone = true
    } catch (finalError) {
      log('[finally] 重建正常版本失败：' + finalError.message)
      red('finally.rebuild', finalError.message)
      if (!mainError) mainError = finalError
    }
  }

  writeEvidence()

  if (REAL_MODE) {
    // 真实模式：备份目录按计划保留，不清理；journal 已落盘。
    journalStage('finish', { verified: evidence.restore.verified, exitCode: failures.length ? 1 : 0 })
    log(`\n[real] 备份目录保留：${BACKUP_DIR}`)
  } else {
    try {
      fs.rmSync(WORK, { recursive: true, force: true })
    } catch (cleanupError) {
      log('[清理] 临时目录删除失败（不影响真实工程）：' + cleanupError.message)
    }
  }
  // 真实模式下 WORK 仅为空暂存槽位，一并回收；备份目录不在此列。
  if (REAL_MODE) {
    try {
      fs.rmSync(WORK, { recursive: true, force: true })
    } catch {
      /* 空槽位清理失败不影响结论 */
    }
  }
}

writeLog()

if (failures.length) {
  evidence.exitCode = 1
  writeEvidence()
  log('\n=== EDITOR PLUG TEST FAIL ===')
  log(`RED count=${failures.length}`)
  for (const item of failures) log(`RED: ${item.id} ${item.reason}`)
  if (REAL_MODE && BACKUP_DIR) log(`备份绝对路径：${BACKUP_DIR}`)
  process.exit(1)
}

evidence.exitCode = 0
writeEvidence()
log('\n=== EDITOR PLUG TEST PASS ===')
log(`模式=${evidence.mode}；在位/移出/恢复导航=${evidence.nav.baseline}/${evidence.nav.without}/${evidence.nav.restored}；` +
  `清单 ${evidence.manifest.beforeCount} 条，mismatch ${evidence.manifest.mismatches.length}。`)
if (REAL_MODE) log(`备份目录：${BACKUP_DIR}`)
log('PASS red=0 exit=0')
process.exit(0)
