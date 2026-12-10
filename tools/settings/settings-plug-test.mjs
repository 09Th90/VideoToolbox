// @version 4.22.5

/**
 * settings 整目录拔插验收（临时副本 + try/finally 恢复）。
 *
 * 流程：
 * 1. 把工程复制到系统临时目录（排除 node_modules / out / docs / data，node_modules 用 junction）；
 * 2. 基线：有 settings 目录 → build + Electron 检查（8 导航、设置 6 入口）；
 * 3. 移出 src/renderer/src/features/settings → build + 检查（7 导航、设置导航消失、其余页可用）；
 * 4. finally 恢复目录 → build + 检查（设置页完整可用）。
 *
 * 失败时 finally 仍会恢复并重建正常版本；真实工程目录不会被移动。
 *
 * 运行：npm run test:settings:plug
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
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-plug-'))
const COPY = path.join(WORK, 'app')
const CHECK = path.join(COPY, 'tools', 'settings', 'plug-check.js')
const LOG_DIR = path.join(ROOT, 'docs', 'round2', 'logs')
const LOG_FILE = path.join(
  LOG_DIR,
  `settings-plug-${new Date().toISOString().replace(/[:.]/g, '-')}.log`
)

const SETTINGS_REL = path.join('apps', 'desktop', 'src', 'renderer', 'src', 'features', 'settings')
const SETTINGS_DIR = path.join(COPY, SETTINGS_REL)
const HOLD_DIR = path.join(WORK, 'settings-hold')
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

function runCheck(expectSettings, label) {
  log(`\n--- electron check: ${label} (expect settings=${expectSettings}) ---`)
  const result = spawnSync(ELECTRON, [CHECK], {
    cwd: COPY,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      PLUG_ROOT: COPY,
      PLUG_EXPECT_SETTINGS: expectSettings ? '1' : '0',
      ELECTRON_ENABLE_LOGGING: '0'
    }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  log(output.trim())
  if (result.status !== 0) throw new Error(`Electron 检查失败（${label}，退出码 ${result.status}）`)
}

let mainError = null
let removed = false
let normalBuildDone = false

try {
  copyProject()
  log(`临时副本: ${COPY}`)
  log(`日志: ${LOG_FILE}`)
  if (!fs.existsSync(path.join(SETTINGS_DIR, 'feature.json'))) {
    throw new Error('临时副本缺少 settings/feature.json，拒绝继续')
  }

  runBuild('baseline')
  runCheck(true, 'baseline')

  fs.renameSync(SETTINGS_DIR, HOLD_DIR)
  removed = true
  log(`\n已移出 settings 目录 → ${HOLD_DIR}`)

  runBuild('without-settings')
  runCheck(false, 'without-settings')

  fs.renameSync(HOLD_DIR, SETTINGS_DIR)
  removed = false
  log('\n已恢复 settings 目录')

  runBuild('restored')
  runCheck(true, 'restored')
  normalBuildDone = true
} catch (error) {
  mainError = error
} finally {
  if (removed && fs.existsSync(HOLD_DIR)) {
    try {
      if (fs.existsSync(SETTINGS_DIR)) {
        fs.renameSync(SETTINGS_DIR, path.join(WORK, 'settings-dir-conflict'))
      }
      fs.renameSync(HOLD_DIR, SETTINGS_DIR)
      removed = false
      log('\n[finally] 已恢复 settings 目录')
    } catch (restoreError) {
      log('[finally] 恢复 settings 目录失败：' + restoreError.message)
    }
  }

  if (!normalBuildDone) {
    try {
      log('\n[finally] 重建正常版本（带 settings）')
      runBuild('final-restore')
      runCheck(true, 'final-restore')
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
  log('\n=== SETTINGS PLUG TEST FAIL ===')
  log(mainError.message)
  process.exit(1)
}
log('\n=== SETTINGS PLUG TEST PASS ===')
log('有 settings：8 导航 / 6 入口；移出：7 导航且设置消失；恢复：8 导航 / 6 入口。')
process.exit(0)
