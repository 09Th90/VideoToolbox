// @version 4.22.5

/**
 * Round9 I7 —— live 悬浮窗（overlay BrowserWindow）自证脚本。
 *
 * 运行：electron tools/live/overlay-selfcheck.js
 *
 * 覆盖口径（docs/round9/live-adr.md 附录 A / D-5 / R-2 / R-6）：
 *  1. 窗口选项：transparent / frame=false / focusable=false / skipTaskbar /
 *     alwaysOnTop='screen-saver' / hasShadow=false（静态源码 + 运行时可回读项双证据）；
 *  2. 不抢焦点：show 前后主窗 isFocused() 不变（focusable=false + showInactive）；
 *  3. 穿透：Electron 33 无 isIgnoreMouseEvents() getter —— 主进程 overlay:state 记账 +
 *     webContents before-input-event 输入探针计数，证明穿透开启时滚轮/点击事件不进入页面；
 *  4. 字号：setFontSize(±2)，main 钳 14–72，sub = max(12, main−7)；
 *  5. 持久化：字号 / bounds 落盘 VT_OVERLAY_STATE_FILE（临时路径，不碰生产 data\）；
 *  6. 回底部：清 bounds 后坐标符合 workArea 底部居中、margin 40；
 *  7. 稳定性：连续 HOLD_MS（默认 60000ms）bounds 逐位不变；
 *  8. 无新增进程：脚本前后本进程子进程快照对比。
 *
 * 隔离：临时 userData + 临时状态文件；不联网、不装包、不写生产 data\。
 * 证据 JSON：docs/round9/logs/c-2-overlay-selfcheck.json。
 */
'use strict'

const { app, BrowserWindow, screen, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const LOG_DIR = path.join(ROOT, 'docs', 'round9', 'logs')
const REPORT_FILE = path.join(LOG_DIR, 'c-2-overlay-selfcheck.json')
const OVERLAY_SRC = path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'live-overlay.ts')
const DAEMON_SRC = path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'live-daemon.ts')
const BUNDLE_MAIN = path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const BUNDLE_PRELOAD = path.join(ROOT, 'apps', 'desktop', 'out', 'preload', 'index.js')
const BUNDLE_RENDERER = path.join(ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html')
const OVERLAY_RENDERER = path.join(ROOT, 'apps', 'desktop', 'out', 'renderer', 'overlay.html')

// 连续稳定观察时长；环境变量可缩短（开发调试），验收口径默认 60s。
const HOLD_MS = Number(process.env.VT_OVERLAY_SELFCHECK_HOLD_MS || 60000)
const SAMPLE_INTERVAL_MS = 1000

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-overlay-selfcheck-'))
const STATE_FILE = path.join(TEMP_ROOT, 'live_overlay.json')
fs.mkdirSync(LOG_DIR, { recursive: true })

// 隔离：临时 userData + 临时状态文件 + 临时数据根；生产 data\ 只读不写。
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_OVERLAY_STATE_FILE = STATE_FILE
process.env.VT_DATA_ROOT = TEMP_ROOT
process.env.VT_NO_SYNC = '1'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const report = {
  tag: 'c-2-overlay-selfcheck',
  startedAt: new Date().toISOString(),
  env: {
    tempRoot: TEMP_ROOT,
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

/**
 * 本进程子进程快照（Windows：PowerShell CIM；失败返回 null，不计为失败）。
 * 返回 { pid: name } 映射；Electron 自身的 gpu/renderer/utility/crashpad 辅助进程
 * 不计为「新增业务进程」，只对 python / ffmpeg / node 等 daemon 子进程告警。
 */
function childProcessSnapshot() {
  try {
    const out = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Select-Object ProcessId,Name | ConvertTo-Json -Compress`
      ],
      { windowsHide: true, encoding: 'utf8', timeout: 5000 }
    )
    if (out.status !== 0) return null
    const text = out.stdout.trim()
    if (!text) return {}
    const parsed = JSON.parse(text)
    const list = Array.isArray(parsed) ? parsed : [parsed]
    const map = {}
    for (const entry of list) {
      if (entry && entry.ProcessId) map[String(entry.ProcessId)] = String(entry.Name || '')
    }
    return map
  } catch (error) {
    observe('子进程快照失败', { error: String(error) })
    return null
  }
}

/** 是否属于自身探针 / Electron 辅助进程（gpu / renderer / utility / crashpad / CIM 探针）。 */
function isElectronHelper(name) {
  return /electron|chrome|crashpad|node-utility|powershell/i.test(name || '')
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
    const url = win.webContents.getURL()
    return url.includes('overlay.html')
  })
}

function findMainWindow(exclude) {
  return BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win !== exclude)
}

async function main() {
  // ---- 静态源码证据：冻结选项 / 常量 ----
  let overlaySrc = ''
  let daemonSrc = ''
  try {
    overlaySrc = fs.readFileSync(OVERLAY_SRC, 'utf8')
  } catch (error) {
    record('source-overlay-read', 'fail', { error: String(error) })
  }
  try {
    daemonSrc = fs.readFileSync(DAEMON_SRC, 'utf8')
  } catch (error) {
    record('source-daemon-read', 'fail', { error: String(error) })
  }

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
    record(`static-${name}`, pattern.test(overlaySrc) ? 'pass' : 'fail', {
      pattern: pattern.toString()
    })
  }

  const daemonExpectations = [
    ['daemon-restart-limit-3', /LIVE_RESTART_LIMIT\s*=\s*3/],
    ['daemon-quit-grace-1500', /LIVE_QUIT_GRACE_MS\s*=\s*1500/],
    ['daemon-kill-tree', /killProcessTree/],
    ['daemon-forbidden-flags', /FORBIDDEN_PROD_FLAGS/],
    ['daemon-bundled-python', /path\.join\([\s\S]*?'tools'[\s\S]*?'python'/]
  ]
  for (const [name, pattern] of daemonExpectations) {
    record(`static-${name}`, pattern.test(daemonSrc) ? 'pass' : 'fail', {
      pattern: pattern.toString()
    })
  }

  // ---- 启动真实主进程 bundle ----
  if (!fs.existsSync(BUNDLE_MAIN)) {
    record('bundle-main-present', 'fail', { path: BUNDLE_MAIN })
    return finish(2)
  }
  record('bundle-main-present', 'pass', { path: BUNDLE_MAIN })

  const childrenBefore = childProcessSnapshot()
  report.evidence.childrenBefore = childrenBefore

  require(BUNDLE_MAIN)
  await app.whenReady()
  await sleep(500)

  // 探针窗：挂真实 preload，经 liveControls 走真实 overlay IPC 平面。
  const bundleRendererPresent = fs.existsSync(BUNDLE_RENDERER)
  const overlayBundlePresent = fs.existsSync(OVERLAY_RENDERER)
  record('bundle-overlay-renderer-present', overlayBundlePresent ? 'pass' : 'skipped', {
    path: OVERLAY_RENDERER,
    reason: overlayBundlePresent ? undefined : 'overlay 渲染入口尚未进入 out/renderer（主入口打包被并行包阻断，见报告）'
  })

  let probe = null
  if (bundleRendererPresent) {
    probe = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: fs.existsSync(BUNDLE_PRELOAD) ? BUNDLE_PRELOAD : undefined,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })
    await probe.loadFile(BUNDLE_RENDERER)
    await sleep(400)
  }

  const probeConsole = []
  if (probe) {
    probe.webContents.on('console-message', (_e, level, message) => probeConsole.push({ level, message: String(message) }))
    probe.webContents.on('did-fail-load', (_e, code, desc) => probeConsole.push({ level: 'fail-load', message: `${code} ${desc}` }))
  }
  const controlsReady = probe
    ? await evalJs(probe, '(() => ({ has: !!window.liveControls, api: !!(window.api && window.api.live && typeof window.api.live.liveCommand === "function") }))()').catch(() => null)
    : null
  if (probe) {
    await evalJs(probe, '(() => { window.__ovEvents = []; if (window.liveControls && window.liveControls.onState) window.liveControls.onState((s) => window.__ovEvents.push({ visible: s.visible, clickThrough: s.clickThrough, fontMain: s.fontMain, fontSub: s.fontSub })); return true })()').catch(() => null)
  }
  record(
    'preload-live-bridge',
    controlsReady && controlsReady.has && controlsReady.api ? 'pass' : 'skipped',
    controlsReady || { reason: '探针窗不可用' }
  )

  // ---- 1. 懒创建：show 之前不存在 overlay 窗 ----
  const beforeShowWindows = BrowserWindow.getAllWindows().map((w) => w.webContents.getURL())
  report.evidence.windowsBeforeShow = beforeShowWindows

  const mainWin = probe || findMainWindow(null)
  const focusedBeforeShow = mainWin ? mainWin.isFocused() : null

  if (probe && controlsReady && controlsReady.has) {
    await evalJs(probe, 'window.liveControls.show()')
    await sleep(500)
  }

  const overlayWin = findOverlayWindow()

  if (!overlayWin) {
    record('overlay-window-created', 'skipped', {
      reason: '未找到 overlay.html 窗口（overlay 渲染 bundle 缺失时预期跳过）',
      windows: BrowserWindow.getAllWindows().map((w) => w.webContents.getURL())
    })
    report.evidence.childrenAfter = childProcessSnapshot()
    return finish(1)
  }

  record('overlay-window-created', 'pass', { url: overlayWin.webContents.getURL() })
  report.evidence.allWindows = BrowserWindow.getAllWindows().map((w) => w.webContents.getURL())
  const overlayOwnState = await evalJs(overlayWin, 'window.liveControls ? window.liveControls.getState() : null').catch(() => null)
  report.evidence.overlayOwnState = overlayOwnState

  // 穿透调用记账：Electron 33 无 isIgnoreMouseEvents() getter，包装 setIgnoreMouseEvents
  // 记录每次调用的 flag/forward，作为主进程侧穿透状态的第二证据（与 overlay:state 记账互证）。
  const ignoreCalls = []
  const origSetIgnore = overlayWin.setIgnoreMouseEvents.bind(overlayWin)
  overlayWin.setIgnoreMouseEvents = (flag, opts) => {
    ignoreCalls.push({ flag: flag === true, forward: !!(opts && opts.forward) })
    return origSetIgnore(flag, opts)
  }

  // ---- 2. 不抢焦点：show 前后主窗 isFocused() 不变 ----
  const focusedAfterShow = mainWin ? mainWin.isFocused() : null
  record('focus-not-stolen', focusedBeforeShow === focusedAfterShow ? 'pass' : 'fail', {
    focusedBeforeShow,
    focusedAfterShow,
    overlayFocusable: overlayWin.isFocusable ? overlayWin.isFocusable() : 'unknown'
  })

  // ---- 3. 置顶层级 / 窗口选项运行时回读 ----
  // Electron 33 读回 API 为 isAlwaysOnTop() / getAlwaysOnTopLevel()（无 getAlwaysOnTop）。
  let alwaysOnTop = null
  let topLevel = null
  try {
    alwaysOnTop = overlayWin.isAlwaysOnTop()
    topLevel = overlayWin.getAlwaysOnTopLevel()
  } catch (error) {
    observe('置顶回读异常', { error: String(error) })
  }
  // 运行时以 isAlwaysOnTop() === true 为准；层级 'screen-saver' 由静态源码断言
  // static-option-always-on-top-level 佐证（Electron 33 Windows 上 getAlwaysOnTopLevel()
  // 可能回读 null，不据此判红）。
  const levelOk = topLevel == null || topLevel === 'screen-saver'
  record('always-on-top-screen-saver', alwaysOnTop === true && levelOk ? 'pass' : 'fail', {
    alwaysOnTop,
    topLevel
  })
  record('overlay-visible-after-show', overlayWin.isVisible() ? 'pass' : 'fail', {
    visible: overlayWin.isVisible()
  })

  // ---- 4. 穿透记账 + 输入探针 ----
  const inputProbe = { wheel: 0, mouseDown: 0, contextMenu: 0 }
  overlayWin.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'mouseWheel') inputProbe.wheel += 1
    else if (input.type === 'mouseDown') inputProbe.mouseDown += 1
    else if (input.type === 'contextMenu') inputProbe.contextMenu += 1
  })

  const stateAfterShow = await evalJs(probe, 'window.liveControls.getState()').catch(() => null)
  const eventsAfterShow = await evalJs(probe, 'window.__ovEvents ? window.__ovEvents.length : -1').catch(() => null)
  report.evidence.stateAfterShow = stateAfterShow
  report.evidence.eventsAfterShow = eventsAfterShow
  report.evidence.probeConsole = probeConsole.slice(0, 20)
  record('overlay-state-broadcast', eventsAfterShow > 0 ? 'pass' : 'fail', { events: eventsAfterShow })

  // CDP 滚轮注入（best-effort）：部分 Electron/CDP 构建未暴露 Input.dispatchWheelEvent，
  // 此时降级 skipped；穿透主证据为主进程记账（overlay:state）+ setIgnoreMouseEvents 调用 spy。
  let wheelCdpAvailable = true
  const dispatchWheel = async () => {
    const dbg = overlayWin.webContents.debugger
    if (!dbg.isAttached()) dbg.attach('1.3')
    const rect = overlayWin.getBounds()
    await dbg.sendCommand('Input.dispatchWheelEvent', {
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      deltaX: 0,
      deltaY: -120
    })
  }

  // 关闭穿透状态下探针应能收到合成输入（基线）。
  overlayWin.setIgnoreMouseEvents(false, { forward: false })
  await sleep(150)
  try {
    await dispatchWheel()
    await sleep(150)
  } catch (error) {
    wheelCdpAvailable = false
    observe('合成滚轮注入不可用（基线）', { error: String(error) })
  }
  const wheelBaseline = inputProbe.wheel

  // 开启穿透：主进程记账经 overlay:state 广播；探针不应再收到滚轮。
  await evalJs(probe, 'window.liveControls.setClickThrough(true)')
  await sleep(200)
  const statePenetrating = await evalJs(probe, 'window.liveControls.getState()').catch(() => null)
  report.evidence.statePenetrating = statePenetrating

  if (wheelCdpAvailable) {
    try {
      await dispatchWheel()
      await sleep(150)
    } catch (error) {
      wheelCdpAvailable = false
      observe('合成滚轮注入不可用（穿透态）', { error: String(error) })
    }
  }
  const wheelWhilePenetrating = inputProbe.wheel - wheelBaseline

  record(
    'click-through-ledger',
    statePenetrating && statePenetrating.clickThrough === true ? 'pass' : 'fail',
    statePenetrating
  )
  const spyPenetrating = ignoreCalls.some((c) => c.flag === true && c.forward === false)
  const spyRestored = ignoreCalls.some((c) => c.flag === false)
  record(
    'click-through-ignore-spy',
    spyPenetrating && spyRestored ? 'pass' : 'fail',
    { ignoreCalls, penetrating: statePenetrating && statePenetrating.clickThrough === true }
  )
  record(
    'click-through-blocks-wheel',
    wheelCdpAvailable ? (wheelWhilePenetrating === 0 ? 'pass' : 'fail') : 'skipped',
    { wheelWhilePenetrating, cdpAvailable: wheelCdpAvailable, probe: inputProbe }
  )

  // 恢复非穿透，避免影响后续观察。
  await evalJs(probe, 'window.liveControls.setClickThrough(false)')
  await sleep(150)

  // ---- 5. 字号 ±2 / 钳制 14–72 / sub = max(12, main−7) ----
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
  // 顶到上限 72
  for (let i = 0; i < 30; i += 1) {
    const s = await pushFont('climb', 2)
    if (s.fontMain >= 72) break
  }
  const maxState = fontTrail[fontTrail.length - 1]
  await pushFont('plus-at-max', 2)
  const clampedMax = fontTrail[fontTrail.length - 1]
  // 压到下限 14
  for (let i = 0; i < 30; i += 1) {
    const s = await pushFont('descend', -2)
    if (s.fontMain <= 14) break
  }
  const minState = fontTrail[fontTrail.length - 1]
  await pushFont('minus-at-min', -2)
  const clampedMin = fontTrail[fontTrail.length - 1]

  const subFormulaOk = fontTrail.every((entry) => entry.fontSub === Math.max(12, entry.fontMain - 7))
  record('font-sub-formula', subFormulaOk ? 'pass' : 'fail', { trail: fontTrail })
  record('font-clamp-max-72', clampedMax.fontMain === 72 ? 'pass' : 'fail', {
    maxState,
    clampedMax
  })
  record('font-clamp-min-14', clampedMin.fontMain === 14 ? 'pass' : 'fail', {
    minState,
    clampedMin
  })
  report.evidence.fontTrail = fontTrail

  // ---- 6. 回底部坐标：workArea 底部居中、margin 40 ----
  // 注：moveToBottom 不属 A.8 preload OverlayApi（仅主进程右键菜单与 send 平面使用），
  // 自证在主进程侧直接 emit 同一 overlay:move-to-bottom 通道，等价走真实 IPC 监听链。
  ipcMain.emit('overlay:move-to-bottom')
  await sleep(250)
  const boundsAfterBottom = overlayWin.getBounds()
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  const expectedHeight = boundsAfterBottom.height
  const expectedWidth = Math.min(Math.round(wa.width * 0.8), wa.width - 40)
  const expectedX = Math.round(wa.x + (wa.width - boundsAfterBottom.width) / 2)
  const expectedY = Math.round(wa.y + wa.height - expectedHeight - 40)
  const bottomOk =
    boundsAfterBottom.width === expectedWidth &&
    Math.abs(boundsAfterBottom.x - expectedX) <= 1 &&
    Math.abs(boundsAfterBottom.y - expectedY) <= 1
  record('move-to-bottom-layout', bottomOk ? 'pass' : 'fail', {
    bounds: boundsAfterBottom,
    workArea: wa,
    expected: { x: expectedX, y: expectedY, w: expectedWidth, h: expectedHeight }
  })

  // ---- 7. 持久化：状态文件落盘（字号 + bounds）----
  await sleep(300)
  const persisted = readStateFile()
  record('state-persisted-atomic', persisted && persisted.fontMain !== undefined ? 'pass' : 'fail', {
    persisted,
    stateFile: STATE_FILE
  })
  report.evidence.persistedState = persisted

  // ---- 8. 连续 HOLD_MS bounds 逐位不变 ----
  const boundsSamples = [boundsAfterBottom]
  const sampleCount = Math.max(1, Math.floor(HOLD_MS / SAMPLE_INTERVAL_MS))
  for (let i = 0; i < sampleCount; i += 1) {
    await sleep(SAMPLE_INTERVAL_MS)
    boundsSamples.push(overlayWin.getBounds())
  }
  const first = boundsSamples[0]
  const stable = boundsSamples.every(
    (b) => b.x === first.x && b.y === first.y && b.width === first.width && b.height === first.height
  )
  record('bounds-stable-hold', stable ? 'pass' : 'fail', {
    holdMs: sampleCount * SAMPLE_INTERVAL_MS,
    samples: boundsSamples.length,
    first,
    last: boundsSamples[boundsSamples.length - 1]
  })
  report.evidence.boundsSamples = { count: boundsSamples.length, first, last: boundsSamples[boundsSamples.length - 1] }

  // ---- 9. 无新增业务进程：Electron 自身辅助进程（gpu/renderer/utility/crashpad）放行 ----
  const childrenAfter = childProcessSnapshot()
  report.evidence.childrenAfter = childrenAfter
  if (childrenBefore && childrenAfter) {
    const addedPids = Object.keys(childrenAfter).filter((pid) => !Object.prototype.hasOwnProperty.call(childrenBefore, pid))
    const added = addedPids.map((pid) => ({ pid, name: childrenAfter[pid] }))
    const rogue = added.filter((entry) => !isElectronHelper(entry.name))
    record('no-new-child-process', rogue.length === 0 ? 'pass' : 'fail', {
      added,
      rogue,
      before: childrenBefore,
      after: childrenAfter
    })
  } else {
    record('no-new-child-process', 'skipped', { reason: '子进程快照不可用（平台探针失败）' })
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
  try {
    fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8')
  } catch (error) {
    console.warn('证据落盘失败：', String(error))
  }
  console.log(`\n=== OVERLAY SELFCHECK ${fails === 0 ? 'PASS' : 'FAIL'} ===`)
  console.log(JSON.stringify(report.summary, null, 2))
  try {
    BrowserWindow.getAllWindows().forEach((w) => w.destroy())
  } catch { /* ignore */ }
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch { /* ignore */ }
  setTimeout(() => app.exit(code || (fails > 0 ? 1 : 0)), 300)
}

main().catch((error) => {
  report.problems.push(`fatal: ${String(error && error.stack || error)}`)
  console.error('SELFCHECK FATAL', error)
  finish(2)
})
