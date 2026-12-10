// @version 4.22.5

/**
 * test:subtitle:plug —— subtitle 整目录拔插验收（临时副本 + try/finally 恢复）。
 *
 * 流程：
 * 1. 复制工程到系统临时目录（排除 node_modules / out / docs / data，node_modules 用 junction）；
 * 2. 基线：subtitle 在位 → build + Electron 检查（7 导航、字幕 5 段、设置 10 卡、home 在位）；
 * 3. 移出 src/renderer/src/features/subtitle → build + 检查（6 导航、无 #page-subtitle、
 *    home 与设置页不回归）；
 * 4. finally 恢复 subtitle → build + 检查（回到 7 导航 / 5 段）。
 *
 * 真实工程目录不会被移动；失败时 finally 仍会恢复并重建正常版本。
 * 运行：npm run test:subtitle:plug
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

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-subtitle-plug-'))
const COPY = path.join(WORK, 'app')
const CHECK = path.join(COPY, 'tools', 'home', 'home-electron-check.js')
const LOG_DIR = path.join(ROOT, 'docs', 'round4', 'logs')
const LOG_FILE = path.join(
  LOG_DIR,
  `subtitle-plug-${new Date().toISOString().replace(/[:.]/g, '-')}.log`
)
const EXCLUDED_TOP = new Set(['node_modules', 'out', 'dist', '.git', 'docs', 'data', 'logs'])

const SUBTITLE_REL = path.join('apps', 'desktop', 'src', 'renderer', 'src', 'features', 'subtitle')
const SUBTITLE_DIR = path.join(COPY, SUBTITLE_REL)
const HOLD_DIR = path.join(WORK, 'subtitle-hold')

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

function runCheck(expectSubtitle, label) {
  log(`\n--- electron check: ${label} (expect subtitle=${expectSubtitle ? 1 : 0}) ---`)
  const result = spawnSync(ELECTRON, [CHECK], {
    cwd: COPY,
    encoding: 'utf8',
    timeout: 180000,
    env: {
      ...process.env,
      HOME_ROOT: COPY,
      HOME_EXPECT_HOME: '1',
      HOME_EXPECT_SUBTITLE: expectSubtitle ? '1' : '0',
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
  if (!fs.existsSync(path.join(SUBTITLE_DIR, 'feature.json'))) {
    throw new Error('临时副本缺少 subtitle/feature.json，拒绝继续')
  }

  runBuild('baseline')
  runCheck(true, 'baseline')

  fs.renameSync(SUBTITLE_DIR, HOLD_DIR)
  removed = true
  log(`\n已移出 subtitle 目录 → ${HOLD_DIR}`)

  runBuild('without-subtitle')
  runCheck(false, 'without-subtitle')

  fs.renameSync(HOLD_DIR, SUBTITLE_DIR)
  removed = false
  log('\n已恢复 subtitle 目录')

  runBuild('restored')
  runCheck(true, 'restored')
  normalBuildDone = true
} catch (error) {
  mainError = error
} finally {
  if (removed && fs.existsSync(HOLD_DIR)) {
    try {
      if (fs.existsSync(SUBTITLE_DIR)) {
        fs.renameSync(SUBTITLE_DIR, path.join(WORK, 'subtitle-dir-conflict'))
      }
      fs.renameSync(HOLD_DIR, SUBTITLE_DIR)
      removed = false
      log('\n[finally] 已恢复 subtitle 目录')
    } catch (restoreError) {
      log('[finally] 恢复 subtitle 目录失败：' + restoreError.message)
    }
  }

  if (!normalBuildDone) {
    try {
      log('\n[finally] 重建正常版本（带 subtitle）')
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
  log('\n=== SUBTITLE PLUG TEST FAIL ===')
  log(mainError.message)
  process.exit(1)
}
log('\n=== SUBTITLE PLUG TEST PASS ===')
log('有 subtitle：7 导航 / 5 段；移出：6 导航且字幕页消失；恢复：7 导航 / 5 段。')
process.exit(0)
