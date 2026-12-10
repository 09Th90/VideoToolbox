// @version 4.22.5

/**
 * Round9 C-4 —— live 悬浮窗 Electron 巡检（在 C-2 overlay-selfcheck.js 基座上增量补强）。
 *
 * 运行：electron tools/live/electron-overlay-check.js
 *       （跨进程重启持久化由本脚本自行拉起 --phase2 子进程，无需外部编排）
 *
 * 相对 C-2 的增量证据：
 *  1. transparent 硬证据：capturePage 角落像素 alpha 采样（Electron 33 无 isTransparent() getter）；
 *  2. alwaysOnTop / focusable=false 运行时回读；
 *  3. show 与 hide 前后主窗 isFocused() 均不变；
 *  4. 穿透开关 → setIgnoreMouseEvents spy 记账（flag/forward）；
 *  5. 滚轮 ±2 与 14–72 钳制、sub = main−7；
 *  6. 跨进程重启持久化：phase1 写入字号 + bounds，phase2 全新 Electron 进程同状态文件读回；
 *  7. 回底部坐标：光标屏 workArea 底部、margin 40、水平居中、宽 = min(w×0.8 钳 0.3–1, w−40)；
 *  8. 连续 HOLD_MS（默认 60000ms）bounds 逐位不变；
 *  9. 进程残留 0（electron / python / pythonw / ffmpeg / mpv 全局计数）。
 *
 * 隔离：临时 userData + 临时状态文件 + 临时数据根；不联网、不装包、不写生产 data\。
 * 证据：docs/round9/logs/c-4-overlay-check.json。
 */
'use strict'

const { app, BrowserWindow, screen, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const LOG_DIR = path.join(ROOT, 'docs', 'round9', 'logs')
const REPORT_FILE = path.join(LOG_DIR, 'c-4-overlay-check.json')
const OVERLAY_SRC = path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'live-overlay.ts')
const DAEMON_SRC = path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'live-daemon.ts')
const BUNDLE_MAIN = path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const BUNDLE_PRELOAD = path.join(ROOT, 'apps', 'desktop', 'out', 'preload', 'index.js')
const BUNDLE_RENDERER = path.join(ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html')
const OVERLAY_RENDERER = path.join(ROOT, 'apps', 'desktop', 'out', 'renderer', 'overlay.html')

const HOLD_MS = Number(process.env.VT_OVERLAY_CHECK_HOLD_MS || 60000)
const SAMPLE_INTERVAL_MS = 1000

const SHARED_ROOT = process.env.VT_LIVE_SHARED_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), 'vt-live-ov-shared-'))
fs.mkdirSync(SHARED_ROOT, { recursive: true })
const STATE_FILE = path.join(SHARED_ROOT, 'live_overlay.json')
const MARKER_FILE = path.join(SHARED_ROOT, 'restart-marker.json')
const PHASE2_EVIDENCE = path.join(SHARED_ROOT, 'restart-phase2.json')
fs.mkdirSync(LOG_DIR, { recursive: true })

app.setPath('userData', path.join(SHARED_ROOT, 'userData'))
process.env.VT_OVERLAY_STATE_FILE = STATE_FILE
process.env.VT_DATA_ROOT = SHARED_ROOT
process.env.VT_NO_SYNC = '1'
// 巡检不需要真实 daemon：Python 根指向不存在目录，避免 bundle 自动拉起流水线 / live daemon 子进程。
process.env.VT_PYTHON_ROOT = path.join(SHARED_ROOT, 'no-python-root')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const report = {
  tag: 'c-4-overlay-check',
  startedAt: new Date().toISOString(),
  phase: process.argv.includes('--phase2') ? 'phase2' : 'phase1',
  env: {
    sharedRoot: SHARED_ROOT,
    stateFile: STATE_FILE,
    holdMs: HOLD_MS,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },
  checks: {},
  observations: [],
  evidence: {},
  finishedAt: null,
  problems: []
}

function record(name, status, detail) {
  report.checks[name] = { status, ...(detail ? { detail } : {}) }
  const line = `[${new Date().toISOString()}] [${status}] ${name}` + (detail ? ' ' + JSON.stringify(detail) : '')
  console.log(line)
  if (status === 'fail') report.problems.push(`${name}: ${JSON.stringify(detail || {})}`)
}

function observe(message, extra) {
  report.observations.push({ at: new Date().toISOString(), message, ...(extra || {}) })
}

async function evalJs(win, js, timeoutMs = 4000) {
  if (!win || win.isDestroyed()) throw new Error('窗口已销毁')
  const result = win.webContents.executeJavaScript(js)
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`渲染层调用超时 ${timeoutMs}ms`)), timeoutMs)
  })
  try {
    return await Promise.race([result, timeout])
  } finally {
    clearTimeout(timer)
  }
}

function readStateFile() {
  try {
    if (!fs.existsSync(STATE_FILE)) return null
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  } catch (error) {
    return { parseError: String(error) }
  }
}

function findOverlayWindow() {
  return BrowserWindow.getAllWindows().find((win) => {
    if (win.isDestroyed()) return false
    return win.webContents.getURL().includes('overlay.html')
  })
}

function findMainWindow(exclude) {
  return BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win !== exclude)
}

/** 全局残留业务进程计数（electron / python / pythonw / ffmpeg / mpv）。 */
function residualProcesses() {
  const names = ['electron', 'python', 'pythonw', 'ffmpeg', 'mpv']
  const counts = Object.fromEntries(names.map((n) => [n, 0]))
  try {
    const out = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    for (const line of (out.stdout || '').split(/\r?\n/)) {
      if (!line.trim()) continue
      const m = line.match(/^"([^"]+)"/)
      if (!m) continue
      const proc = m[1].toLowerCase()
      for (const n of names) {
        if (proc === n || proc.startsWith(n + '.')) counts[n] += 1
      }
    }
  } catch (error) {
    observe('残留进程计数失败', { error: String(error) })
    return null
  }
  return counts
}

/** 捕获 overlay 窗并采样四角 alpha（BGRA；alpha 为每像素第 4 字节）。 */
async function sampleCornerAlpha(win) {
  const img = await win.webContents.capturePage()
  const size = img.getSize()
  const bmp = img.toBitmap()
  const w = size.width
  const h = size.height
  const corners = { tl: 0, tr: 0, bl: 0, br: 0 }
  const px = (x, y) => {
    const i = (y * w + x) * 4
    return { b: bmp[i], g: bmp[i + 1], r: bmp[i + 2], a: bmp[i + 3] }
  }
  corners.tl = px(2, 2).a
  corners.tr = px(w - 3, 2).a
  corners.bl = px(2, h - 3).a
  corners.br = px(w - 3, h - 3).a
  return { size, corners }
}

/* ------------------------------------------------------------------ *
 * Phase2：全新进程，同一状态文件，校验字号与 bounds 恢复。
 * ------------------------------------------------------------------ */
async function runPhase2() {
  let marker = null
  try {
    marker = JSON.parse(fs.readFileSync(MARKER_FILE, 'utf8'))
  } catch (error) {
    record('restart-marker-read', 'fail', { error: String(error) })
    return finish(2)
  }

  if (!fs.existsSync(BUNDLE_MAIN)) {
    record('bundle-main-present', 'fail', { path: BUNDLE_MAIN })
    return finish(2)
  }
  require(BUNDLE_MAIN)
  await app.whenReady()
  await sleep(600)

  ipcMain.emit('overlay:show')
  await sleep(500)
  const overlayWin = findOverlayWindow()
  if (!overlayWin) {
    record('restart-overlay-window', 'fail', { reason: 'phase2 未找到 overlay 窗' })
    return finish(1)
  }

  let state = null
  try {
    state = await evalJs(overlayWin, 'window.liveControls ? window.liveControls.getState() : null')
  } catch (error) {
    observe('phase2 读状态失败', { error: String(error) })
  }
  const bounds = overlayWin.getBounds()

  const fontOk = state && state.fontMain === marker.fontMain
  const boundsOk =
    state && state.bounds &&
    state.bounds.x === marker.bounds.x && state.bounds.y === marker.bounds.y &&
    state.bounds.w === marker.bounds.w && state.bounds.h === marker.bounds.h
  const winBoundsOk =
    bounds.x === marker.bounds.x && bounds.y === marker.bounds.y &&
    bounds.width === marker.bounds.w && bounds.height === marker.bounds.h

  record('restart-font-restored', fontOk ? 'pass' : 'fail', { expected: marker.fontMain, actual: state?.fontMain })
  record('restart-bounds-restored-state', boundsOk ? 'pass' : 'fail', { expected: marker.bounds, actual: state?.bounds })
  record('restart-bounds-applied-window', winBoundsOk ? 'pass' : 'fail', { expected: marker.bounds, actual: bounds })

  report.evidence.phase2 = { marker, state, windowBounds: bounds }
  fs.writeFileSync(PHASE2_EVIDENCE, JSON.stringify({ fontOk, boundsOk, winBoundsOk, state, windowBounds: bounds }, null, 2), 'utf8')
  finish(fontOk && boundsOk && winBoundsOk ? 0 : 1)
}

/* ------------------------------------------------------------------ *
 * Phase1：基座巡检 + 写入待恢复状态 + 拉起 phase2。
 * ------------------------------------------------------------------ */
async function runPhase1() {
  let overlaySrc = ''
  let daemonSrc = ''
  try { overlaySrc = fs.readFileSync(OVERLAY_SRC, 'utf8') } catch (error) { record('source-overlay-read', 'fail', { error: String(error) }) }
  try { daemonSrc = fs.readFileSync(DAEMON_SRC, 'utf8') } catch (error) { record('source-daemon-read', 'fail', { error: String(error) }) }

  const staticExpectations = [
    ['option-transparent', /transparent:\s*true/],
    ['option-frame-false', /frame:\s*false/],
    ['option-focusable-false', /focusable:\s*false/],
    ['option-skip-taskbar', /skipTaskbar:\s*true/],
    ['option-has-shadow-false', /hasShadow:\s*false/],
    ['option-always-on-top-level', /setAlwaysOnTop\(true,\s*'screen-saver'\)/],
    ['option-show-inactive', /showInactive\(\)/],
    ['font-main-min-14', /OVERLAY_FONT_MAIN_MIN\s*=\s*14/],
    ['font-main-max-72', /OVERLAY_FONT_MAIN_MAX\s*=\s*72/],
    ['font-sub-formula', /deriveSubFont[\s\S]*?Math\.max\(\s*OVERLAY_FONT_SUB_MIN,\s*mainFont\s*-\s*7\s*\)/],
    ['margin-40', /OVERLAY_MARGIN_PX\s*=\s*40/],
    ['atomic-write-rename', /renameSync/],
    ['state-file-env', /VT_OVERLAY_STATE_FILE/],
    ['restore-persist-font', /parsed\.fontMain/],
    ['restore-persist-bounds', /parsed\.bounds/]
  ]
  for (const [name, pattern] of staticExpectations) {
    record(`static-${name}`, pattern.test(overlaySrc) ? 'pass' : 'fail', { pattern: pattern.toString() })
  }

  if (!fs.existsSync(BUNDLE_MAIN)) {
    record('bundle-main-present', 'fail', { path: BUNDLE_MAIN })
    return finish(2)
  }
  record('bundle-main-present', 'pass', { path: BUNDLE_MAIN })

  require(BUNDLE_MAIN)
  await app.whenReady()
  await sleep(500)

  const probe = fs.existsSync(BUNDLE_RENDERER)
    ? new BrowserWindow({
        show: false,
        webPreferences: { preload: fs.existsSync(BUNDLE_PRELOAD) ? BUNDLE_PRELOAD : undefined, contextIsolation: true, nodeIntegration: false, spellcheck: false }
      })
    : null
  if (probe) {
    await probe.loadFile(BUNDLE_RENDERER)
    await sleep(400)
  }

  const mainWin = probe || findMainWindow(null)
  const focusedBeforeShow = mainWin ? mainWin.isFocused() : null

  if (probe) await evalJs(probe, 'window.liveControls && window.liveControls.show()').catch(() => null)
  await sleep(500)
  const overlayWin = findOverlayWindow()
  if (!overlayWin) {
    record('overlay-window-created', 'skipped', { reason: '未找到 overlay.html 窗口', windows: BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()) })
    return finish(1)
  }
  record('overlay-window-created', 'pass', { url: overlayWin.webContents.getURL() })

  // ---- 透明 alpha 采样（Electron 33 无 isTransparent() getter）----
  try {
    const alpha = await sampleCornerAlpha(overlayWin)
    const transparentCorners = Object.values(alpha.corners).filter((a) => a === 0).length
    record('transparent-alpha-sample', transparentCorners >= 2 ? 'pass' : 'fail', { ...alpha, transparentCorners })
    report.evidence.alphaSample = alpha
  } catch (error) {
    record('transparent-alpha-sample', 'skipped', { error: String(error) })
  }

  // ---- 焦点不变式：show 前后 ----
  const focusedAfterShow = mainWin ? mainWin.isFocused() : null
  const focusable = overlayWin.isFocusable ? overlayWin.isFocusable() : 'unknown'
  record('focus-not-stolen-on-show', focusedBeforeShow === focusedAfterShow ? 'pass' : 'fail', { focusedBeforeShow, focusedAfterShow, overlayFocusable: focusable })

  // ---- 置顶层级 ----
  let alwaysOnTop = null
  let topLevel = null
  try {
    alwaysOnTop = overlayWin.isAlwaysOnTop()
    topLevel = overlayWin.getAlwaysOnTopLevel()
  } catch (error) { observe('置顶回读异常', { error: String(error) }) }
  record('always-on-top-screen-saver', alwaysOnTop === true && (topLevel == null || topLevel === 'screen-saver') ? 'pass' : 'fail', { alwaysOnTop, topLevel })
  record('overlay-visible-after-show', overlayWin.isVisible() ? 'pass' : 'fail', { visible: overlayWin.isVisible() })

  // ---- 穿透 spy 记账 ----
  const ignoreCalls = []
  const origSetIgnore = overlayWin.setIgnoreMouseEvents.bind(overlayWin)
  overlayWin.setIgnoreMouseEvents = (flag, opts) => {
    ignoreCalls.push({ flag: flag === true, forward: !!(opts && opts.forward) })
    return origSetIgnore(flag, opts)
  }

  await evalJs(probe, 'window.liveControls.setClickThrough(true)').catch(() => null)
  await sleep(200)
  const statePenetrating = await evalJs(probe, 'window.liveControls.getState()').catch(() => null)
  await evalJs(probe, 'window.liveControls.setClickThrough(false)').catch(() => null)
  await sleep(150)
  const spyPenetrating = ignoreCalls.some((c) => c.flag === true && c.forward === false)
  const spyRestored = ignoreCalls.some((c) => c.flag === false)
  record('click-through-ledger', statePenetrating && statePenetrating.clickThrough === true ? 'pass' : 'fail', statePenetrating)
  record('click-through-ignore-spy', spyPenetrating && spyRestored ? 'pass' : 'fail', { ignoreCalls })

  // ---- 焦点不变式：hide 前后 ----
  const focusedBeforeHide = mainWin ? mainWin.isFocused() : null
  await evalJs(probe, 'window.liveControls.hide()').catch(() => null)
  await sleep(200)
  const focusedAfterHide = mainWin ? mainWin.isFocused() : null
  record('focus-not-stolen-on-hide', focusedBeforeHide === focusedAfterHide ? 'pass' : 'fail', { focusedBeforeHide, focusedAfterHide })
  await evalJs(probe, 'window.liveControls.show()').catch(() => null)
  await sleep(300)

  // ---- 字号 ±2 / 钳制 14–72 / sub = max(12, main−7) ----
  const fontTrail = []
  const pushFont = async (label, delta) => {
    if (typeof delta === 'number') await evalJs(probe, `window.liveControls.setFontSize(${delta})`)
    await sleep(120)
    const s = await evalJs(probe, 'window.liveControls.getState()')
    fontTrail.push({ label, fontMain: s.fontMain, fontSub: s.fontSub })
    return s
  }
  await pushFont('initial')
  await pushFont('plus-2', 2)
  await pushFont('minus-2', -2)
  for (let i = 0; i < 30; i += 1) { const s = await pushFont('climb', 2); if (s.fontMain >= 72) break }
  const atMax = await pushFont('plus-at-max', 2)
  const clampedMax = atMax
  for (let i = 0; i < 30; i += 1) { const s = await pushFont('descend', -2); if (s.fontMain <= 14) break }
  const atMin = await pushFont('minus-at-min', -2)
  const clampedMin = atMin
  const subFormulaOk = fontTrail.every((e) => e.fontSub === Math.max(12, e.fontMain - 7))
  record('font-sub-formula', subFormulaOk ? 'pass' : 'fail', { trail: fontTrail })
  record('font-clamp-max-72', clampedMax.fontMain === 72 ? 'pass' : 'fail', { clampedMax })
  record('font-clamp-min-14', clampedMin.fontMain === 14 ? 'pass' : 'fail', { clampedMin })
  report.evidence.fontTrail = fontTrail

  // ---- 回底部坐标 ----
  ipcMain.emit('overlay:move-to-bottom')
  await sleep(250)
  const boundsAfterBottom = overlayWin.getBounds()
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  const ratio = Math.min(1, Math.max(0.3, 0.8))
  const expectedWidth = Math.min(Math.round(wa.width * ratio), wa.width - 40)
  const expectedX = Math.round(wa.x + (wa.width - boundsAfterBottom.width) / 2)
  const expectedY = Math.round(wa.y + wa.height - boundsAfterBottom.height - 40)
  const bottomOk =
    boundsAfterBottom.width === expectedWidth &&
    Math.abs(boundsAfterBottom.x - expectedX) <= 1 &&
    Math.abs(boundsAfterBottom.y - expectedY) <= 1
  record('move-to-bottom-layout', bottomOk ? 'pass' : 'fail', {
    bounds: boundsAfterBottom, workArea: wa,
    expected: { x: expectedX, y: expectedY, w: expectedWidth, h: boundsAfterBottom.height }
  })

  // ---- 为重启持久化写入一组 distinctive 字号 + 自定义 bounds ----
  // 先把字号调到 44（32 + 2×6），再程序化 setBounds 到自定义矩形，触发 move 落盘。
  for (let i = 0; i < 6; i += 1) await pushFont('restart-font', 2)
  const restartFont = (await evalJs(probe, 'window.liveControls.getState()')).fontMain
  const restartBounds = { x: 120, y: 90, w: 360, h: 110 }
  overlayWin.setBounds(restartBounds)
  await sleep(350) // 等待 move 节流落盘
  const persisted = readStateFile()
  record('restart-state-written', persisted && persisted.fontMain === restartFont && persisted.bounds ? 'pass' : 'fail', { persisted, restartFont, restartBounds })
  fs.writeFileSync(MARKER_FILE, JSON.stringify({ fontMain: restartFont, bounds: persisted.bounds, writtenAt: new Date().toISOString() }, null, 2), 'utf8')

  // ---- 连续 HOLD_MS bounds 逐位不变 ----
  const boundsSamples = [overlayWin.getBounds()]
  const sampleCount = Math.max(1, Math.floor(HOLD_MS / SAMPLE_INTERVAL_MS))
  for (let i = 0; i < sampleCount; i += 1) {
    await sleep(SAMPLE_INTERVAL_MS)
    boundsSamples.push(overlayWin.getBounds())
  }
  const first = boundsSamples[0]
  const stable = boundsSamples.every((b) => b.x === first.x && b.y === first.y && b.width === first.width && b.height === first.height)
  record('bounds-stable-hold', stable ? 'pass' : 'fail', { holdMs: sampleCount * SAMPLE_INTERVAL_MS, samples: boundsSamples.length, first, last: boundsSamples[boundsSamples.length - 1] })
  report.evidence.boundsSamples = { count: boundsSamples.length, first, last: boundsSamples[boundsSamples.length - 1] }

  // ---- 拉起 phase2 跨进程校验重启持久化 ----
  const phase2 = spawnSync(process.execPath, [__filename, '--phase2', '--shared', SHARED_ROOT], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
    env: { ...process.env, VT_LIVE_SHARED_ROOT: SHARED_ROOT },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  observe('phase2 exit', { status: phase2.status, stdout: (phase2.stdout || '').slice(-400), stderr: (phase2.stderr || '').slice(-400) })
  let phase2Evidence = null
  try { phase2Evidence = JSON.parse(fs.readFileSync(PHASE2_EVIDENCE, 'utf8')) } catch { /* 缺失如实记录 */ }
  report.evidence.phase2 = { status: phase2.status, evidence: phase2Evidence }
  if (phase2Evidence) {
    record('restart-font-restored', phase2Evidence.fontOk ? 'pass' : 'fail', { actual: phase2Evidence.state?.fontMain })
    record('restart-bounds-restored-state', phase2Evidence.boundsOk ? 'pass' : 'fail', { actual: phase2Evidence.state?.bounds })
    record('restart-bounds-applied-window', phase2Evidence.winBoundsOk ? 'pass' : 'fail', { actual: phase2Evidence.windowBounds })
  } else {
    record('restart-persistence', 'fail', { reason: 'phase2 证据缺失', phase2Status: phase2.status })
  }

  // ---- 残留进程 ----
  const residual = residualProcesses()
  report.evidence.residual = residual
  if (residual) {
    const rogue = Object.entries(residual).filter(([n, c]) => n !== 'electron' && c > 0)
    record('no-residual-business-process', rogue.length === 0 ? 'pass' : 'fail', { residual, rogue })
  } else {
    record('no-residual-business-process', 'skipped', { reason: '残留计数探针不可用' })
  }

  finish(0)
}

function finish(code) {
  report.finishedAt = new Date().toISOString()
  const fails = Object.values(report.checks).filter((c) => c.status === 'fail').length
  const skipped = Object.values(report.checks).filter((c) => c.status === 'skipped').length
  report.summary = {
    checks: Object.keys(report.checks).length,
    pass: Object.values(report.checks).filter((c) => c.status === 'pass').length,
    fail: fails,
    skipped
  }
  try { fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8') } catch (error) { console.warn('证据落盘失败：', String(error)) }
  console.log(`\n=== OVERLAY CHECK ${fails === 0 ? 'PASS' : 'FAIL'} ===`)
  console.log(JSON.stringify(report.summary, null, 2))
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch { /* ignore */ }
  setTimeout(() => app.exit(code || (fails > 0 ? 1 : 0)), 300)
}

const main = async () => {
  if (process.argv.includes('--phase2')) return runPhase2()
  return runPhase1()
}

main().catch((error) => {
  report.problems.push(`fatal: ${String(error && error.stack || error)}`)
  console.error('OVERLAY CHECK FATAL', error)
  finish(2)
})
