// @version 4.22.5

/**
 * media 三积木整目录拔插验收（临时副本 + try/finally 恢复；照 home-plug-test.mjs）。
 *
 * 流程（每步都是 build + Electron 检查）：
 * 1. 基线：download / merge / split 全在位 → 7 导航、默认 #page-home、
 *    download 宿主页含 merge + split 两个 data-panel-slot；
 * 2. 移出 features/download → 6 导航、宿主页消失（merge/split 板块随之缺席）、默认页回退；
 * 3. 恢复 download → 回到 7 导航 + 双板块；
 * 4. 移出 features/merge → 导航仍 7（panel 不进导航）、merge 板块缺席、split 在位；
 * 5. 恢复 merge → 移出 features/split → split 板块缺席、merge 在位；
 * 6. 恢复 → 重建复检（双板块齐全）。
 *
 * 真实工程目录不会被移动（只动临时副本）；失败时 finally 仍会恢复并重建正常版本。
 * 日志：docs/round5/logs/p5b-plug-<时间戳>.log
 *
 * 运行：npm run test:media:plug
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const require = createRequire(import.meta.url)
const ELECTRON = require('electron')

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-media-plug-'))
const COPY = path.join(WORK, 'app')
const CHECK = path.join(COPY, 'tools', 'home', 'home-electron-check.js')
const LOG_DIR = path.join(ROOT, 'docs', 'round5', 'logs')
const LOG_FILE = path.join(
  LOG_DIR,
  `p5b-plug-${new Date().toISOString().replace(/[:.]/g, '-')}.log`
)

const FEATURES_REL = path.join('apps', 'desktop', 'src', 'renderer', 'src', 'features')
const featureDir = (id) => path.join(COPY, FEATURES_REL, id)
const HOLD = (id) => path.join(WORK, `hold-${id}`)
const EXCLUDED_TOP = new Set(['node_modules', 'out', 'dist', '.git', 'docs', 'data', 'logs'])

const lines = []
function log(text) {
  lines.push(text)
  console.log(text)
}

function writeLog() {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.writeFileSync(LOG_FILE, lines.join('\n') + '\n', 'utf8')
  } catch {
    /* 日志写入失败不影响验收结果 */
  }
}

function copyProject() {
  fs.cpSync(ROOT, COPY, {
    recursive: true,
    filter: (source) => {
      const rel = path.relative(ROOT, source)
      if (!rel) return true
      const top = rel.split(path.sep)[0]
      if (EXCLUDED_TOP.has(top)) return false
      if (rel === 'config.local.json') return false
      return true
    }
  })
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(COPY, 'node_modules'), 'junction')
}

function runBuild(label) {
  log(`\n--- build: ${label} ---`)
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: COPY,
    encoding: 'utf8',
    shell: true,
    timeout: 300000,
    env: { ...process.env }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  log(output.trim().slice(-2500))
  if (result.status !== 0) throw new Error(`build 失败（${label}，退出码 ${result.status}）`)
}

/** panel 断言口径：present / absent 为宿主页 data-panel-slot 的期望。 */
function runCheck(label, { panelPresent = '', panelAbsent = '' } = {}) {
  log(`\n--- electron check: ${label} (panel present=[${panelPresent}] absent=[${panelAbsent}]) ---`)
  const result = spawnSync(ELECTRON, [CHECK], {
    cwd: COPY,
    encoding: 'utf8',
    timeout: 180000,
    env: {
      ...process.env,
      HOME_ROOT: COPY,
      HOME_EXPECT_HOME: '1',
      HOME_PANEL_HOST: 'download',
      HOME_PANEL_PRESENT: panelPresent,
      HOME_PANEL_ABSENT: panelAbsent,
      ELECTRON_ENABLE_LOGGING: '0'
    }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  log(output.trim())
  if (result.status !== 0) throw new Error(`Electron 检查失败（${label}，退出码 ${result.status}）`)
}

function removeFeature(id) {
  const from = featureDir(id)
  const to = HOLD(id)
  if (!fs.existsSync(path.join(from, 'feature.json'))) {
    throw new Error(`临时副本缺少 ${id}/feature.json，拒绝继续`)
  }
  fs.renameSync(from, to)
  log(`\n已移出 features/${id} → ${to}`)
}

function restoreFeature(id) {
  fs.renameSync(HOLD(id), featureDir(id))
  log(`已恢复 features/${id}`)
}

let mainError = null
const removed = new Set()
let normalBuildDone = false

try {
  copyProject()
  log(`临时副本: ${COPY}`)
  log(`日志: ${LOG_FILE}`)
  for (const id of ['download', 'merge', 'split']) {
    if (!fs.existsSync(path.join(featureDir(id), 'feature.json'))) {
      throw new Error(`临时副本缺少 ${id}/feature.json，拒绝继续`)
    }
  }

  runBuild('baseline')
  runCheck('baseline', { panelPresent: 'merge,split' })

  // 1. 移出 download：宿主页与两个 panel 板块一起消失，导航 6、默认页回退。
  removeFeature('download')
  removed.add('download')
  runBuild('without-download')
  runCheck('without-download', { panelAbsent: 'merge,split' })
  restoreFeature('download')
  removed.delete('download')
  runBuild('restored-download')
  runCheck('restored-download', { panelPresent: 'merge,split' })

  // 2. 移出 merge：导航仍 7（panel 不进导航），merge 板块缺席、split 在位。
  removeFeature('merge')
  removed.add('merge')
  runBuild('without-merge')
  runCheck('without-merge', { panelPresent: 'split', panelAbsent: 'merge' })
  restoreFeature('merge')
  removed.delete('merge')

  // 3. 移出 split：split 板块缺席、merge 在位。
  removeFeature('split')
  removed.add('split')
  runBuild('without-split')
  runCheck('without-split', { panelPresent: 'merge', panelAbsent: 'split' })
  restoreFeature('split')
  removed.delete('split')

  // 4. 最终重建复检：三积木齐全。
  runBuild('final-restore')
  runCheck('final-restore', { panelPresent: 'merge,split' })
  normalBuildDone = true
} catch (error) {
  mainError = error
} finally {
  for (const id of [...removed]) {
    try {
      if (fs.existsSync(featureDir(id))) {
        fs.renameSync(featureDir(id), path.join(WORK, `${id}-dir-conflict`))
      }
      restoreFeature(id)
      removed.delete(id)
      log(`\n[finally] 已恢复 features/${id}`)
    } catch (restoreError) {
      log(`[finally] 恢复 features/${id} 失败：` + restoreError.message)
    }
  }

  if (!normalBuildDone) {
    try {
      log('\n[finally] 重建正常版本（三积木在位）')
      runBuild('final-restore-retry')
      runCheck('final-restore-retry', { panelPresent: 'merge,split' })
      normalBuildDone = true
    } catch (finalError) {
      log('[finally] 重建正常版本失败：' + finalError.message)
      if (!mainError) mainError = finalError
    }
  }

  try {
    fs.rmSync(WORK, { recursive: true, force: true })
  } catch (cleanupError) {
    log('[清理] 临时目录删除失败（不影响真实工程）：' + cleanupError.message)
  }
}

writeLog()
if (mainError) {
  log('\n=== MEDIA PLUG TEST FAIL ===')
  log(mainError.message)
  process.exit(1)
}
log('\n=== MEDIA PLUG TEST PASS ===')
log('基线：7 导航 + merge/split 双板块；移出 download：6 导航、宿主与板块缺席、默认页回退；')
log('移出 merge / split：导航仍 7、对应板块缺席而另一板块在位；恢复后双板块齐全。')
process.exit(0)
