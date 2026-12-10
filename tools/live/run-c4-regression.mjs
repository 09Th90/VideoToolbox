// @version 4.22.5

/**
 * C-4 全量回归执行器（Round9 I7 / C-4）。
 *
 * 复制自 tools/pipeline/run-b3-regression.mjs：
 * - LOG_DIR 由 round8 硬编码改为 docs/round9/logs；
 * - SCRIPTS = 原 27 项（Round8 B-3 基线）+ 本轮 live 7 项；
 * - 单项失败不中断后续；退出码如实记录，非零即红，不放宽断言。
 * - 汇总写 docs/round9/logs/c-4-regression-summary.json（pass / red / pending 分列）。
 *
 * 注意：build / Electron 用例由本执行器串行调用（spawnSync），不会并发抢 out\ 与单实例。
 *
 * 用法：node tools/live/run-c4-regression.mjs
 */
'use strict'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawnSync, execSync } from 'node:child_process'
import { snapshotProtected, compareWithBaseline, loadBaseline } from './lib/harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const LOG_DIR = path.join(ROOT, 'docs', 'round9', 'logs')
fs.mkdirSync(LOG_DIR, { recursive: true })

// ---------------------------------------------------------------------------
// KB 隔离与指纹守卫（Round9 KB 事故后加固；产品 src/** 本轮冻结，只在 tools 侧兜底）
//
// - runner 级兜底 env：把同步状态目录 / 远端根 / 学习库全部指向 %TEMP% 影子，
//   并置双同步禁用开关。各 harness 自建临时目录并在子进程 env 里覆盖，此处只是
//   未走 harness 的入口的最后一道兜底。
// - 指纹守卫：跑前 / 跑后对真实 KB 只做读文件哈希（sha256 + size + mtime_ticks），
//   绝不 json.load 真 KB；前后不一致即整轮 RED，并把前后指纹写进 summary。
// ---------------------------------------------------------------------------
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, '..', '视频工具箱')).trim()
const REAL_KB = path.join(PYTHON_ROOT, 'subtitle_learned_kb.json')

const ISO_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-reg-iso-'))
const ISO_SYNC_DIR = path.join(ISO_ROOT, 'data', 'calib_sync')
const ISO_SYNC_ROOT = path.join(ISO_ROOT, 'data', 'calib_sync_remote')
const ISO_KB = path.join(ISO_ROOT, 'subtitle_learned_kb.json')
fs.mkdirSync(ISO_SYNC_DIR, { recursive: true })
fs.mkdirSync(ISO_SYNC_ROOT, { recursive: true })
// 真实 KB 只读复制到影子（字节复制，不解析内容）；影子库才是允许被回写的目标。
if (fs.existsSync(REAL_KB)) {
  fs.copyFileSync(REAL_KB, ISO_KB)
}

const isoEnv = {
  VT_DATA_ROOT: ISO_ROOT,
  VT_NO_SYNC: '1',
  VT_NO_CALIB_SYNC: '1',
  VT_SYNC_DIR: ISO_SYNC_DIR,
  VT_SYNC_ROOT: ISO_SYNC_ROOT,
  VT_SYNC_KB: ISO_KB,
  VT_TEST_KB_PATH: ISO_KB,
  VT_TEST_DATA_ROOT: ISO_ROOT,
  VT_TEST_REAL_KB: REAL_KB
}

// .NET DateTime.UtcNow.Ticks 口径（与 harness / Python 指纹一致）
const EPOCH_TICKS = 621355968000000000

function kbFingerprint () {
  if (!fs.existsSync(REAL_KB)) {
    return { exists: false, sha256: null, size: null, mtime_ticks: null }
  }
  const buf = fs.readFileSync(REAL_KB)
  const st = fs.statSync(REAL_KB)
  return {
    exists: true,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    size: buf.length,
    mtime_ticks: EPOCH_TICKS + Math.round(st.mtimeMs * 10000)
  }
}

/**
 * 回归清单：npm 脚本名；suffix 用于日志文件名。optional 缺注册时记 pending。
 *
 * kbRisk 分级（Round9 KB 事故后）：
 * - static        不 spawn Python / 不 boot Electron 主进程（构建、类型、契约、纯单测）
 * - readonly-cli  真实 Python 但只走 status/info 等只读命令，不经 calibrate 同步入口
 * - harness       走各目录 lib/harness.mjs：临时数据根 + 双禁用 + 同步目录/KB 重定向 + shim
 * - electron-pinned  Electron 冒烟脚本自身钉全量隔离 env
 * - electron-fake  Electron 冒烟用 FAKE_CLI / 假 Python 根，无真实校准链路
 * - gap           未走 harness、自身也未钉全量隔离；历史上仅在补丁未落地时用于显式 skip。
 *                  2026-11-30 `kb-sync-isolation.patch` 落地后，test:ui 已归 electron-pinned，
 *                  当前清单无 gap 项。
 */
const SCRIPTS = [
  // ---- 原 Round8 B-3 基线 27 项（保持顺序，验证旧链路仍全绿）----
  { script: 'test:syntax', suffix: 'syntax', kbRisk: 'static' },
  { script: 'typecheck', suffix: 'typecheck', kbRisk: 'static' },
  { script: 'build', suffix: 'build', kbRisk: 'static' },
  { script: 'test:home', suffix: 'home', kbRisk: 'static' },
  { script: 'test:blocks:self', suffix: 'blocks-self', kbRisk: 'static' },
  { script: 'test:blocks:scan', suffix: 'blocks-scan', kbRisk: 'static' },
  { script: 'test:ipc', suffix: 'ipc', kbRisk: 'static' },
  { script: 'test:subtitle:contract', suffix: 'subtitle-contract', kbRisk: 'static' },
  { script: 'test:status-info', suffix: 'status-info', kbRisk: 'readonly-cli' },
  { script: 'test:settings', suffix: 'settings', kbRisk: 'static' },
  { script: 'test:calib', suffix: 'calib', kbRisk: 'harness' },
  { script: 'test:subtitle:python', suffix: 'subtitle-python', kbRisk: 'harness' },
  { script: 'test:media:unit', suffix: 'media-unit', kbRisk: 'static' },
  { script: 'test:media:python', suffix: 'media-python', kbRisk: 'harness' },
  { script: 'test:smoke', suffix: 'smoke', kbRisk: 'electron-pinned' },
  { script: 'test:ui', suffix: 'ui', kbRisk: 'electron-pinned' },
  { script: 'test:transparent', suffix: 'transparent', kbRisk: 'electron-pinned' },
  { script: 'test:library:python', suffix: 'library-python', kbRisk: 'harness' },
  { script: 'test:library:contract', suffix: 'library-contract', kbRisk: 'static' },
  { script: 'test:library:smoke', suffix: 'library-smoke', kbRisk: 'electron-pinned' },
  { script: 'test:library:plug', suffix: 'library-plug', kbRisk: 'electron-fake' },
  { script: 'test:editor:unit', suffix: 'editor-unit', kbRisk: 'static' },
  { script: 'test:editor:python', suffix: 'editor-python', kbRisk: 'harness' },
  { script: 'test:editor:electron', suffix: 'editor-electron', kbRisk: 'electron-pinned' },
  { script: 'test:pipeline:daemon', suffix: 'pipeline-daemon', kbRisk: 'static' },
  { script: 'test:pipeline:python', suffix: 'pipeline-python', kbRisk: 'harness' },
  { script: 'test:pipeline:e2e', suffix: 'pipeline-e2e', kbRisk: 'harness', optional: true },
  // ---- 本轮 Round9 I7 live 7 项 ----
  { script: 'test:live:contract', suffix: 'live-contract', kbRisk: 'static' },
  { script: 'test:live:python', suffix: 'live-python', kbRisk: 'harness' },
  { script: 'test:live:daemon', suffix: 'live-daemon', kbRisk: 'static' },
  { script: 'test:live:overlay-store', suffix: 'live-overlay-store', kbRisk: 'static' },
  { script: 'test:live:electron', suffix: 'live-electron', kbRisk: 'electron-fake' },
  { script: 'test:live:shots', suffix: 'live-shots', kbRisk: 'electron-pinned' },
  { script: 'test:live:plug', suffix: 'live-plug', kbRisk: 'electron-fake' }
]

function loadPackageScripts() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  return pkg.scripts || {}
}

function residualProcesses() {
  const names = ['electron', 'python', 'pythonw', 'ffmpeg', 'mpv']
  const counts = {}
  for (const n of names) counts[n] = 0
  try {
    const out = execSync('tasklist /FO CSV /NH', { encoding: 'utf8', windowsHide: true })
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue
      const m = line.match(/^"([^"]+)"/)
      if (!m) continue
      const proc = m[1].toLowerCase()
      for (const n of names) {
        if (proc === n || proc.startsWith(n + '.')) counts[n] += 1
      }
    }
  } catch { /* tasklist 不可用时留 0 */ }
  return counts
}

function runOne(entry, scripts) {
  const logFile = path.join(LOG_DIR, `c-4-regression-${entry.suffix}.log`)
  const started = new Date().toISOString()
  const record = {
    script: entry.script,
    suffix: entry.suffix,
    kbRisk: entry.kbRisk || 'unknown',
    log: path.relative(ROOT, logFile),
    startedAt: started,
    exitCode: null,
    durationMs: null,
    pass: false,
    pending: false,
    skipped: false,
    note: ''
  }

  if (entry.skip) {
    record.skipped = true
    record.note = entry.skip.reason
    record.history = entry.skip.history
    fs.writeFileSync(
      logFile,
      `# ${entry.script}\n[SKIPPED] KB 隔离缺口，本轮不在真工程执行\n\n理由：${entry.skip.reason}\n历史：${entry.skip.history}\n`,
      'utf8'
    )
    console.log(`[SKIP ] ${entry.script} — ${entry.skip.reason}`)
    return record
  }
  if (entry.optional && !scripts[entry.script]) {
    record.pending = true
    record.note = '可选项未注册，记 pending，不计红'
    fs.writeFileSync(logFile, `# ${entry.script}\n${record.note}\n`, 'utf8')
    console.log(`[PENDING] ${entry.script} — ${record.note}`)
    return record
  }
  if (!scripts[entry.script]) {
    record.pending = true
    record.note = 'package.json 未注册该脚本'
    fs.writeFileSync(logFile, `# ${entry.script}\n${record.note}\n`, 'utf8')
    console.log(`[MISSING] ${entry.script} — ${record.note}`)
    return record
  }

  // 逐项 KB 指纹：写在项窗口内即可归因到该项（共享工作树可能有外部会话并发写，
  // 窗口归因把"哪一项在跑时被写"钉死，避免整轮 before/after 只能给出一个模糊的"变了"）。
  const kbItemBefore = kbFingerprint()
  const t0 = Date.now()
  const result = spawnSync('npm', ['run', entry.script], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
    shell: true,
    // runner 级兜底隔离 env；各 harness 子进程 env 会再覆盖为自己的临时目录。
    env: { ...process.env, CI: '1', ...isoEnv }
  })
  record.durationMs = Date.now() - t0
  record.exitCode = result.status == null ? -1 : result.status
  record.pass = record.exitCode === 0
  const kbItemAfter = kbFingerprint()
  record.kbItem = {
    before: kbItemBefore.sha256,
    after: kbItemAfter.sha256,
    changed: kbItemBefore.sha256 !== kbItemAfter.sha256 ||
      kbItemBefore.size !== kbItemAfter.size
  }
  if (record.kbItem.changed) {
    console.log(`[KB!!] ${entry.script} 窗口内真实学习库被改写 ${String(kbItemBefore.sha256).slice(0, 12)}→${String(kbItemAfter.sha256).slice(0, 12)}`)
  }
  const out = [
    `# ${entry.script}`,
    `startedAt: ${started}`,
    `durationMs: ${record.durationMs}`,
    `exitCode: ${record.exitCode}`,
    '',
    '--- stdout ---',
    result.stdout || '',
    '--- stderr ---',
    result.stderr || '',
    result.error ? `--- spawn error ---\n${String(result.error)}` : ''
  ].join('\n')
  fs.writeFileSync(logFile, out, 'utf8')
  console.log(`${record.pass ? '[PASS]' : '[RED] '} ${entry.script} exit=${record.exitCode} (${record.durationMs}ms)`)
  return record
}

function main() {
  const scripts = loadPackageScripts()
  const protectedBefore = snapshotProtected()
  const kbBefore = kbFingerprint()
  const results = []
  for (const entry of SCRIPTS) results.push(runOne(entry, scripts))
  const kbAfter = kbFingerprint()
  const protectedAfter = snapshotProtected()
  const protectedCompare = compareWithBaseline(protectedAfter)

  const kbGuard = {
    realKb: REAL_KB,
    before: kbBefore,
    after: kbAfter,
    changed: !(
      kbBefore.exists === kbAfter.exists &&
      kbBefore.sha256 === kbAfter.sha256 &&
      kbBefore.size === kbAfter.size &&
      kbBefore.mtime_ticks === kbAfter.mtime_ticks
    ),
    note: '只做读文件哈希比对，不 json.load 真 KB；changed=true 即整轮 RED'
  }

  // 全 55 项受保护文件守卫：新漂移（deltas）判红；已登记漂移与 C-1 补丁单列不计红。
  const protectedGuard = {
    total: (loadBaseline().files || []).length,
    deltas: protectedCompare.deltas,
    allowedPatch: protectedCompare.allowedPatch,
    documentedDrift: protectedCompare.documentedDrift,
    ok: protectedCompare.deltas.length === 0,
    note: '受保护文件=KB/生产 data/引擎冻结文件/calib_core 数据；deltas 非空即整轮 RED'
  }

  const skipped = results.filter((r) => r.skipped)
  // 写入窗口归因：共享工作树上若有外部会话并发写，至少能钉住"哪一项在跑时被写"。
  const kbWriteWindows = results.filter((r) => r.kbItem?.changed)
    .map((r) => ({ script: r.script, before: r.kbItem.before, after: r.kbItem.after }))
  const summary = {
    startedAt: results[0]?.startedAt || new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    total: results.length,
    pass: results.filter((r) => r.pass).length,
    red: results.filter((r) => !r.pass && !r.pending && !r.skipped).length,
    pending: results.filter((r) => r.pending).length,
    skipped: skipped.map((r) => ({
      script: r.script, suffix: r.suffix, kbRisk: r.kbRisk,
      reason: r.note, history: r.history
    })),
    baselineRound8Count: 27,
    liveRound9Count: results.length - 27,
    kbGuard,
    kbWriteWindows,
    protectedGuard,
    items: results,
    residualProcessesAfter: residualProcesses()
  }
  fs.writeFileSync(path.join(LOG_DIR, 'c-4-regression-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  fs.writeFileSync(
    path.join(LOG_DIR, 'c-4-kb-guard.json'),
    JSON.stringify({ kbGuard, protectedGuard }, null, 2), 'utf8'
  )
  console.log(`\n=== 回归汇总：${summary.pass}/${summary.total} pass，红 ${summary.red}，待补 ${summary.pending}，跳过 ${skipped.length} ===`)
  if (kbGuard.changed) {
    console.log(`[KB-GUARD] 真实学习库指纹发生变化！before=${kbBefore.sha256} after=${kbAfter.sha256}`)
  } else {
    console.log(`[KB-GUARD] 真实学习库指纹未变化：${kbAfter.sha256}`)
  }
  if (protectedGuard.ok) {
    console.log(`[GUARD] 受保护文件无新增漂移（已登记漂移 ${protectedGuard.documentedDrift.length}，补丁 ${protectedGuard.allowedPatch.length}）`)
  } else {
    console.log(`[GUARD] 受保护文件出现新增漂移 ${protectedGuard.deltas.length} 项：` + protectedGuard.deltas.map((d) => d.rel).join(', '))
  }
  console.log('残留进程：' + JSON.stringify(summary.residualProcessesAfter))
  if (summary.red > 0 || kbGuard.changed || !protectedGuard.ok) process.exitCode = 1
}

// 仅直跑时执行；被 import（如加载自检）不得触发全量回归。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
