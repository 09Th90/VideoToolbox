// @version 4.22.5

// U-07 原型验证探针：系统级点击归属 / 键盘焦点 / 100% 与 200% DPI rect 逐像素 /
// 接缝 / 进程收口。独立可复跑，非生产代码，不进 build/tsconfig，不改任何 src/ 业务代码。
//
// 编排（主进程）：
//   1. 隔离 env（临时 userData + VT_DATA_ROOT + VT_NO_SYNC / VT_NO_CALIB_SYNC）；
//   2. 透明无边框 BrowserWindow 加载本地探针页 u07-probe.html；
//   3. 按 player-daemon.ts 真实 spawn 参数与 stdio JSON 行协议起真 daemon；
//   4. rect（physicalRectOf 同口径）→ load → play → 5 次连续 resize 复测；
//   5. 双态对照：host 透明态（SendInput 点击 / Space、前台判定、rect 实测、截图）
//      → host 不透明态（#000，复刻 .ed-video-host；仅几何与截图对照，不再注入输入）；
//   6. 回收 DOM 事件日志；quit daemon 后收口检查；
//   7. 落单跑 sidecar；汇总所有 DPI 阶段 / 复跑轮次合并 p6-u07-verdict.json。
//
// 复跑命令（第三方照此重现；完整说明见 docs/round7/p6-u07-report.md）：
//   node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 1 --phase dpr1 --run-index 1
//   node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 1 --phase dpr1 --run-index 2
//   node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 2 --phase dpr2 --run-index 1
//   node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 2 --phase dpr2 --run-index 2
//
// 注意：200% 为 Chromium --force-device-scale-factor=2 模拟，非系统显示缩放改写。
'use strict'

const { app, BrowserWindow, screen } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

// ------------------------------------------------------------------
// 路径（默认相对工程布局，环境变量可覆盖，口径同 player-daemon.ts）
// ------------------------------------------------------------------
const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT ||
  path.resolve(ROOT, '..', '视频工具箱')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE ||
  path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const DAEMON_ENTRY = (process.env.VT_PLAYER_SERVICE_ENTRY ||
  path.join(PYTHON_ROOT, 'src', 'features', '_player_daemon.py')).trim()
const MPV_DIR = (process.env.VT_MPV_DIR ||
  path.join(PYTHON_ROOT, 'tools', 'mpv')).trim()
const MEDIA = (process.env.U07_MEDIA ||
  path.join(PYTHON_ROOT, 'data', 'tmp', 'spike_media', 'gen.mp4')).trim()

const LOG_DIR = path.join(ROOT, 'docs', 'round7', 'logs')
const SHOT_DIR = path.join(ROOT, 'docs', 'round7', 'spike-shots')
const HTML_PAGE = path.join(__dirname, 'u07-probe.html')
const PY_PROBE = path.join(__dirname, 'u07_probe.py')
const DAEMON_HASH_TARGET = DAEMON_ENTRY

fs.mkdirSync(LOG_DIR, { recursive: true })
fs.mkdirSync(SHOT_DIR, { recursive: true })

// ------------------------------------------------------------------
// CLI 参数
// ------------------------------------------------------------------
function argValue(name, fallback) {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`))
  if (eq) return eq.slice(name.length + 3)
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]
  return fallback
}
// 阶段：dpr1=强制 sf1（模拟 100%）；dpr2=强制 sf2（200% 系统上叠成 400%）；
// dpr2real=不强制 scale factor，取系统真实 200%（主证据）。
const PHASE = argValue('phase', 'dpr1')
const RUN_INDEX = argValue('run-index', '1')
const STAGE = argValue('stage', 'post')   // pre=补丁前 HTCLIENT 对照；post=穿透补丁后
const RUN_TAG = argValue('tag', `${PHASE}-r${RUN_INDEX}`)
const CLICK_THROUGH = argValue('click-through', STAGE === 'pre' ? 'off' : 'on')
const SF_RAW = argValue('scale-factor', PHASE === 'dpr2' ? '2' : PHASE === 'dpr1' ? '1' : '')
const RUN_SIDECAR = path.join(LOG_DIR, `p6-u07-${RUN_TAG}.json`)
const VERDICT = path.join(LOG_DIR, 'p6-u07-verdict.json')
const PROBE_LOG = path.join(LOG_DIR, 'p6-u07-probe.log')
const MOUSE_LOG = path.join(LOG_DIR, `p6-u07-${RUN_TAG}-mouse.jsonl`)

// 各阶段窗口默认尺寸（CSS 逻辑像素），保证落在逻辑屏内；可用 CLI 覆盖。
const WIN_DEFAULTS = {
  dpr1: { w: 1120, h: 700, x: 60, y: 60 },
  dpr2: { w: 900, h: 560, x: 60, y: 60 },
  dpr2real: { w: 1120, h: 700, x: 60, y: 60 },
}
const WD = WIN_DEFAULTS[PHASE] || WIN_DEFAULTS.dpr1
const WIN_W = Number(argValue('window-w', String(WD.w)))
const WIN_H = Number(argValue('window-h', String(WD.h)))
const WIN_X = Number(argValue('window-x', String(WD.x)))
const WIN_Y = Number(argValue('window-y', String(WD.y)))
const RESIZE_SEQ = PHASE === 'dpr2'
  ? [{ width: 860, height: 520 }, { width: 700, height: 540 },
     { width: 880, height: 480 }, { width: 760, height: 500 },
     { width: 900, height: 560 }]
  : [{ width: 1080, height: 720 }, { width: 900, height: 900 },
     { width: 1200, height: 680 }, { width: 1000, height: 760 },
     { width: 1120, height: 700 }]

// ------------------------------------------------------------------
// 隔离：临时 userData + 临时数据根，学习库 / 真实用户配置零写入
// ------------------------------------------------------------------
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-u07-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = TEMP_ROOT
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

// 200% 模拟：必须在 app ready 前挂命令行开关；dpr2real 不挂，取系统真实缩放。
if (SF_RAW) app.commandLine.appendSwitch('force-device-scale-factor', SF_RAW)

// ------------------------------------------------------------------
// 日志
// ------------------------------------------------------------------
function mlog(tag, obj) {
  const line = `[${new Date().toISOString()}] [${RUN_TAG}] ${tag} ` +
    (typeof obj === 'string' ? obj : JSON.stringify(obj))
  fs.appendFileSync(PROBE_LOG, line + '\n')
  console.log(line)
}

function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch (error) {
    return `unavailable: ${error.message}`
  }
}

// ------------------------------------------------------------------
// physicalRectOf：与 src/shared/player-contract.ts 逐字同口径
// dpr 先四舍五入到 2 位小数，CSS 坐标 × dpr 后取整
// ------------------------------------------------------------------
function physicalRectOf(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const dpr = Number(payload.dpr)
  if (!Number.isFinite(dpr) || dpr <= 0) return null
  const scaled = Math.round(dpr * 100) / 100
  const axis = (key) => {
    const value = Number(payload[key])
    if (!Number.isFinite(value) || value < 0) return null
    return Math.round(value * scaled)
  }
  const x = axis('x'); const y = axis('y'); const w = axis('w'); const h = axis('h')
  if ([x, y, w, h].some((v) => v === null)) return null
  return { x, y, w, h }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ------------------------------------------------------------------
// daemon 子进程（spawn 参数 / env 口径照 createChildTransport）
// ------------------------------------------------------------------
let py = null
let pyReady = false
let cmdId = 1
const waiters = new Map()
let daemonPid = null
let readyFrame = null
const daemonFrames = []

function spawnDaemon(hwnd) {
  const args = [DAEMON_ENTRY, '--parent-hwnd', String(hwnd), '--mpv-dir', MPV_DIR]
  // 鼠标命中消息 sidecar（门控调试）；穿透开关按 stage / click-through 传参。
  try { if (fs.existsSync(MOUSE_LOG)) fs.rmSync(MOUSE_LOG, { force: true }) } catch { /* ignore */ }
  args.push('--debug-mouse', '--mouse-log', MOUSE_LOG)
  if (CLICK_THROUGH === 'on') args.push('--click-through')
  else args.push('--no-click-through')
  mlog('spawn', { executable: PYTHON_EXE, args, cwd: PYTHON_ROOT })
  py = spawn(PYTHON_EXE, args, {
    cwd: PYTHON_ROOT,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  })
  daemonPid = py.pid
  let buf = ''
  py.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '')
      buf = buf.slice(idx + 1)
      if (!line.trim()) continue
      handleDaemonLine(line)
    }
  })
  py.stderr.on('data', (chunk) => mlog('py-stderr', chunk.toString('utf8').trim()))
  py.on('exit', (code) => mlog('py-exit', { code, pid: daemonPid }))
  py.on('error', (error) => mlog('py-error', String(error)))
}

function handleDaemonLine(line) {
  let obj = null
  try { obj = JSON.parse(line) } catch { obj = { raw: line } }
  daemonFrames.push(obj)
  if (daemonFrames.length > 400) daemonFrames.shift()
  if (obj && obj.event === 'ready') {
    pyReady = true
    readyFrame = obj
    mlog('ready', obj)
    return
  }
  if (obj && obj.event === 'resp') {
    const req = obj.req ?? obj.id
    const waiter = waiters.get(req)
    if (waiter) {
      waiters.delete(req)
      clearTimeout(waiter.timer)
      waiter.resolve(obj)
    }
    return
  }
  mlog('py-event', obj)
}

function rpc(op, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!py || !py.stdin || !py.stdin.writable) {
      reject(new Error('daemon stdin unavailable'))
      return
    }
    const id = cmdId++
    const frame = { id, op, ...params }
    const timer = setTimeout(() => {
      waiters.delete(id)
      reject(new Error(`daemon rpc ${op} timeout ${timeoutMs}ms`))
    }, timeoutMs || 8000)
    timer.unref?.()
    waiters.set(id, { resolve, timer })
    try {
      py.stdin.write(JSON.stringify(frame) + '\n', 'utf8')
    } catch (error) {
      waiters.delete(id)
      clearTimeout(timer)
      reject(error)
    }
  })
}

async function waitReady(timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pyReady) return true
    await sleep(100)
  }
  return false
}

// ------------------------------------------------------------------
// 页面侧读取（DOM 证据；不经 sendInputEvent）
// ------------------------------------------------------------------
async function readPage(win) {
  const raw = await win.webContents.executeJavaScript(
    'JSON.stringify(window.__u07 || null)')
  return raw ? JSON.parse(raw) : null
}

async function waitPageRect(win, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const page = await readPage(win)
    if (page && page.hostRect && page.hostRect.w > 0) return page
    await sleep(80)
  }
  return null
}

async function setHostOpaque(win, on) {
  await win.webContents.executeJavaScript(`window.__u07.setHostOpaque(${on ? 'true' : 'false'})`)
}

// 由窗口属主进程（Electron 主线程）置顶 + 前置：helper 跨进程 SetForegroundWindow
// 会被前台锁拒绝（error 5），属主线程 moveTop/focus 权限更高。
function raiseWindow(win) {
  try {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
    win.show()
    win.focus()
  } catch (error) {
    mlog('raise-err', String(error))
  }
}

// ------------------------------------------------------------------
// rect 同步：CSS rect + dpr → physicalRectOf → daemon rect 帧 → 回读子窗口 rect
// ------------------------------------------------------------------
async function syncRect(win, label) {
  const page = await waitPageRect(win, 2000)
  if (!page) throw new Error(`page hostRect unavailable at ${label}`)
  const css = page.hostRect
  const dpr = page.dpr
  const phys = physicalRectOf({ ...css, dpr })
  if (!phys) throw new Error(`physicalRectOf null at ${label}: ${JSON.stringify(css)}`)
  const resp = await rpc('rect', { ...phys, dpr }, 4000)
  const childRect = resp && resp.result ? resp.result.child_rect : null
  // 口径说明：daemon 回读的 child_rect 来自 GetWindowRect（屏幕坐标），
  // 其 x/y 不能直接与父客户区物理坐标比；宽高同口径可直接比，
  // 位置一致性以 Python MapWindowPoints(child→host) 实测为准（pythonGeomCheck）。
  const sample = {
    label,
    css, dpr,
    physical: phys,
    daemonChildRect: childRect,
    equalDaemonSize: childRect ? (
      childRect.w === phys.w && childRect.h === phys.h) : null,
    equalDaemon: childRect ? (
      childRect.w === phys.w && childRect.h === phys.h) : null,
  }
  mlog('rect', sample)
  return sample
}

// ------------------------------------------------------------------
// 拉起 Python 系统级探针
// ------------------------------------------------------------------
function runPyProbe(mode, extraArgs) {
  return new Promise((resolve) => {
    const args = [PY_PROBE, mode, ...extraArgs]
    mlog('py-probe-spawn', { mode, args })
    const child = spawn(PYTHON_EXE, args, {
      cwd: PYTHON_ROOT,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d.toString('utf8') })
    child.stderr.on('data', (d) => { err += d.toString('utf8') })
    child.on('close', (code) => {
      mlog('py-probe-exit', { mode, code, out: out.trim(), err: err.trim() })
      resolve({ code, out: out.trim(), err: err.trim() })
    })
    child.on('error', (error) => resolve({ code: -1, out, err: String(error) }))
  })
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function readMouseLog() {
  const counts = {}
  const samples = []
  try {
    if (!fs.existsSync(MOUSE_LOG)) return { exists: false, counts, samples: [] }
    const lines = fs.readFileSync(MOUSE_LOG, 'utf8').split(/\r?\n/).filter(Boolean)
    for (const line of lines) {
      let o; try { o = JSON.parse(line) } catch { continue }
      counts[o.msg] = (counts[o.msg] || 0) + 1
      if (samples.length < 40) samples.push(o)
    }
    return { exists: true, total: lines.length, counts, samples }
  } catch (error) {
    return { exists: false, counts, samples: [], error: String(error) }
  }
}

// ------------------------------------------------------------------
// 主流程
// ------------------------------------------------------------------
async function main() {
  const run = {
    phase: PHASE,
    stage: STAGE,
    clickThrough: CLICK_THROUGH === 'on',
    scaleFactorArg: SF_RAW,
    runIndex: Number(RUN_INDEX),
    tag: RUN_TAG,
    startedAt: new Date().toISOString(),
    paths: { PYTHON_ROOT, PYTHON_EXE, DAEMON_ENTRY, MPV_DIR, MEDIA,
             html: HTML_PAGE, pyProbe: PY_PROBE },
    daemonSha256Before: sha256File(DAEMON_HASH_TARGET),
    display: null,
    window: null,
    daemon: null,
    geometrySamples: [],
    pageEvents: null,
    systemProbeTransparent: null,
    systemProbeOpaque: null,
    beforeSnapshot: null,
    cleanup: null,
    criterion1: null,
    criterion2: null,
    criterion3: null,
    problems: [],
  }

  const watchdog = setTimeout(() => {
    mlog('fatal', 'watchdog timeout')
    finish(run, 5)
  }, 180000)
  watchdog.unref?.()

  try {
    // 跑前进程快照
    const beforeSidecar = path.join(LOG_DIR, `p6-u07-${RUN_TAG}-before.json`)
    await runPyProbe('snapshot', ['--out', beforeSidecar])
    run.beforeSnapshot = readJsonSafe(beforeSidecar)

    // 显示器真实缩放（200% 为模拟，如实记录真实 scaleFactor 与物理分辨率）
    const disp = screen.getPrimaryDisplay()
    run.display = {
      scaleFactor: disp.scaleFactor,
      sizeCss: disp.size,
      physicalSizePx: {
        w: Math.round(disp.size.width * disp.scaleFactor),
        h: Math.round(disp.size.height * disp.scaleFactor),
      },
      workArea: disp.workArea,
    }
    mlog('display', run.display)

    const win = new BrowserWindow({
      width: WIN_W,
      height: WIN_H,
      x: WIN_X,
      y: WIN_Y,
      title: 'VT U-07 Probe',
      alwaysOnTop: true,
      transparent: true,
      frame: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    run.window = { bounds: win.getBounds(), title: win.getTitle(),
                   requested: { x: WIN_X, y: WIN_Y, w: WIN_W, h: WIN_H } }
    win.on('page-title-updated', (e) => e.preventDefault())
    await win.loadFile(HTML_PAGE)
    await sleep(300)
    win.setBounds({ x: WIN_X, y: WIN_Y, width: WIN_W, height: WIN_H })
    await sleep(200)
    win.focus()

    const hwndBuf = win.getNativeWindowHandle()
    const hwnd = Number(hwndBuf.readBigUInt64LE(0))
    mlog('hwnd', String(hwnd))

    // ---- 起真 daemon ----
    spawnDaemon(hwnd)
    const ready = await waitReady(15000)
    if (!ready) {
      run.problems.push('daemon ready 握手超时')
      throw new Error('daemon not ready')
    }
    run.daemon = { pid: daemonPid, ready: readyFrame }

    // ---- 初始 rect → load → play ----
    run.geometrySamples.push(await syncRect(win, 'initial'))
    const loadResp = await rpc('load', { file: MEDIA }, 15000)
    mlog('load', loadResp)
    if (!loadResp || loadResp.ok !== true) run.problems.push('load 未成功')
    await sleep(1000)
    await rpc('play', {}, 5000)
    await sleep(800)
    run.geometrySamples.push(await syncRect(win, 'after-play'))

    // ---- 连续 5 次 resize 复测几何 ----
    const boundsSeq = RESIZE_SEQ
    for (let i = 0; i < boundsSeq.length; i += 1) {
      const before = (await readPage(win))?.hostRect
      win.setBounds(boundsSeq[i])
      const deadline = Date.now() + 1200
      while (Date.now() < deadline) {
        const page = await readPage(win)
        if (page && page.hostRect &&
          (!before || page.hostRect.w !== before.w || page.hostRect.h !== before.h)) {
          break
        }
        await sleep(80)
      }
      await sleep(200)
      run.geometrySamples.push(await syncRect(win, `resize-${i + 1}`))
    }

    // ============ 态 A：host 透明（默认） ============
    await setHostOpaque(win, false)
    raiseWindow(win)
    await sleep(300)
    const pageShotTransparent = path.join(
      SHOT_DIR, `p6_u07_${RUN_TAG}_host_transparent.png`)
    fs.writeFileSync(pageShotTransparent,
      (await win.webContents.capturePage()).toPNG())
    mlog('page-shot-transparent', pageShotTransparent)

    const expectedPhys = run.geometrySamples[run.geometrySamples.length - 1].physical
    const pyTransparent = path.join(LOG_DIR, `p6-u07-${RUN_TAG}-py-transparent.json`)
    await runPyProbe('probe', [
      '--hwnd', String(hwnd),
      '--child-hwnd', String(readyFrame.child),
      '--electron-pid', String(process.pid),
      '--daemon-pid', String(daemonPid || 0),
      '--phase', PHASE,
      '--tag', RUN_TAG,
      '--shots-dir', SHOT_DIR,
      '--out', pyTransparent,
      '--expected-rect', JSON.stringify(expectedPhys),
      '--media', MEDIA,
      '--suffix', 'transparent',
      '--host-state', 'transparent',
    ])
    run.systemProbeTransparent = readJsonSafe(pyTransparent)

    // daemon 鼠标命中日志（子窗侧直接证据，不依赖前台归属）。
    run.mouseLog = readMouseLog()

    // 回收 DOM 事件（透明态点击 / 按键之后）
    run.pageEvents = await readPage(win)
    mlog('dom-events', {
      pointerdown: run.pageEvents?.pointerdownCount,
      globalPointerdown: run.pageEvents?.globalPointerdownCount,
      keydown: run.pageEvents?.keydownCount,
      space: run.pageEvents?.spaceCount,
      spaceState: run.pageEvents?.spaceState,
      dpr: run.pageEvents?.dpr,
      mouseCounts: run.mouseLog?.counts,
    })

    // ---- 判据 1：点击是否被原生子窗捕获（不以前台归属为前提） ----
    const dom = run.pageEvents || {}
    const sysT = run.systemProbeTransparent || {}
    const ml = run.mouseLog || { counts: {} }
    const pointerOk = (dom.pointerdownCount || 0) > 0
    const fgOk = sysT.foregroundMatchesElectron === true
    const spaceOk = (dom.spaceCount || 0) > 0 && dom.spaceState === true
    const sidebarOk = (dom.events || []).some(
      (e) => e.kind === 'pointerdown-global' && e.inVideoArea === false)
    const childDown = (ml.counts?.WM_LBUTTONDOWN || 0) > 0
    const childActivate = (ml.counts?.WM_MOUSEACTIVATE || 0) > 0
    const childNchittest = (ml.counts?.WM_NCHITTEST || 0) > 0
    // 键盘证据仅在 Electron 已前台时有效；否则标 env-limited，不据此判失败。
    const spaceEvidence = fgOk ? (spaceOk ? 'valid-ok' : 'valid-miss') : 'env-limited'

    let c1Pass
    let c1Interpretation
    if (STAGE === 'pre') {
      // 补丁前：以 daemon 侧是否收到 WM_LBUTTONDOWN 判定子窗是否捕获命中。
      // 若子窗收到 DOWN 而 DOM 为 0 → 子窗吃 hit-test，c1 FAIL 成立；
      // 若子窗未收到且 DOM 收到 → 本嵌入下点击已路由到 Chromium 层。
      c1Pass = childDown && !pointerOk
      c1Interpretation = childDown
        ? 'pre-patch: child captured hit-test (HTCLIENT); c1 FAIL by daemon receipt.'
        : 'pre-patch: child received no mouse message; click reached DOM ' +
          '(Chromium child HWND above daemon child in z-order).'
    } else {
      // 补丁后预期：无 WM_LBUTTONDOWN 穿透到父窗，DOM 收到 pointerdown；
      // 前台是否切 Electron 与 Space 键盘证据单独标注（前台锁语境）。
      c1Pass = !childDown && pointerOk
      c1Interpretation = 'post-patch: click-through to DOM; foreground/keyboard noted separately.'
    }
    run.criterion1 = {
      stage: STAGE,
      clickThrough: run.clickThrough,
      pass: c1Pass,
      interpretation: c1Interpretation,
      evidence: {
        daemonMouse: { exists: ml.exists, total: ml.total, counts: ml.counts,
                       samples: ml.samples, logPath: MOUSE_LOG },
        systemLevel: {
          click: sysT.click,
          controlClick: sysT.controlClick,
          foregroundAfterClick: sysT.foregroundAfterClick,
          foregroundAfterControl: sysT.foregroundAfterControl,
          foregroundMatchesElectron: sysT.foregroundMatchesElectron,
          spaceKey: sysT.spaceKey,
          foregroundAfterKey: sysT.foregroundAfterKey,
        },
        dom: {
          pointerdownCount: dom.pointerdownCount,
          globalPointerdownCount: dom.globalPointerdownCount,
          keydownCount: dom.keydownCount,
          spaceCount: dom.spaceCount,
          spaceState: dom.spaceState,
          events: dom.events,
        },
        note: '系统级证据 = user32.SendInput；DOM 证据 = 页面事件日志；' +
          '子窗捕获证据 = daemon WndProc 鼠标消息 sidecar。未使用 sendInputEvent 判定归属。',
      },
      checks: {
        childReceivedLButtonDown: childDown,
        childReceivedMouseActivate: childActivate,
        childReceivedNCHitTest: childNchittest,
        pointerdownReceived: pointerOk,
        foregroundStillElectron: fgOk,
        spaceEvidence,
        spaceKeyReceivedAndHandled: spaceOk,
        sidebarControlPointerReceived: sidebarOk,
      },
    }

    // ============ 态 B：host 不透明（#000，复刻 .ed-video-host） ============
    await setHostOpaque(win, true)
    await sleep(300)
    run.geometrySamples.push(await syncRect(win, 'opaque-host'))
    const pageShotOpaque = path.join(
      SHOT_DIR, `p6_u07_${RUN_TAG}_host_opaque.png`)
    fs.writeFileSync(pageShotOpaque,
      (await win.webContents.capturePage()).toPNG())
    mlog('page-shot-opaque', pageShotOpaque)

    const expectedPhysOpaque =
      run.geometrySamples[run.geometrySamples.length - 1].physical
    const pyOpaque = path.join(LOG_DIR, `p6-u07-${RUN_TAG}-py-opaque.json`)
    await runPyProbe('probe', [
      '--hwnd', String(hwnd),
      '--child-hwnd', String(readyFrame.child),
      '--electron-pid', String(process.pid),
      '--daemon-pid', String(daemonPid || 0),
      '--phase', PHASE,
      '--tag', RUN_TAG,
      '--shots-dir', SHOT_DIR,
      '--out', pyOpaque,
      '--expected-rect', JSON.stringify(expectedPhysOpaque),
      '--media', MEDIA,
      '--no-input',
      '--suffix', 'opaque',
      '--host-state', 'opaque',
    ])
    run.systemProbeOpaque = readJsonSafe(pyOpaque)

    // ---- 判据 2：几何逐分量相等（daemon 回读 + Python 实测双口径，两态都查） ----
    const geomAll = run.geometrySamples.map((s) => ({
      label: s.label, css: s.css, dpr: s.dpr, physical: s.physical,
      daemonChildRect: s.daemonChildRect, equalDaemon: s.equalDaemon,
    }))
    const pyChecks = [sysT.geomCheck, run.systemProbeOpaque?.geomCheck]
      .filter(Boolean)
    const daemonAllEqual = geomAll.every((s) => s.equalDaemon === true)
    const pyAllEqual = pyChecks.every((c) => c.equal === true)
    const onScreenAll = pyChecks.every((c) => c.onScreen !== false)
    run.criterion2 = {
      pass: daemonAllEqual && pyAllEqual && onScreenAll,
      samples: geomAll,
      pythonMeasured: {
        transparent: sysT.geomAfter || null,
        opaque: run.systemProbeOpaque?.geomAfter || null,
      },
      pythonGeomChecks: {
        transparent: sysT.geomCheck || null,
        opaque: run.systemProbeOpaque?.geomCheck || null,
      },
      seam: {
        transparent: sysT.seam || null,
        opaque: run.systemProbeOpaque?.seam || null,
      },
      onScreenAll,
      note: '比较口径：子窗口宿主客户区物理 rect == round(hostCSS × dpr)，逐分量相等；' +
        '另断言子窗右下 ≤ 物理屏边界。dpr1=强制 sf1 模拟 100%；dpr2=强制 sf2（200% 系统上叠成 400%）；' +
        'dpr2real=不强制 scale factor，取系统真实 200%。',
    }

    // ---- 收口：quit → EOF → 宽限 → 强杀兜底 ----
    try { await rpc('quit', {}, 3000) } catch (e) { mlog('quit-rpc-err', String(e)) }
    try { py?.stdin?.end() } catch { /* 管道已断 */ }
    await sleep(1500)
    if (py && py.exitCode === null) {
      try { py.kill() } catch { /* 已退出 */ }
      await sleep(300)
    }

    const closedSidecar = path.join(LOG_DIR, `p6-u07-${RUN_TAG}-closed.json`)
    await runPyProbe('closed-check', [
      '--child-hwnd', String(readyFrame.child),
      '--daemon-pid', String(daemonPid || 0),
      '--out', closedSidecar,
    ])
    run.cleanup = readJsonSafe(closedSidecar)
    const childDestroyed = run.cleanup?.childIsWindow === false
    const noResidual = (run.cleanup?.residualPython ?? -1) === 0
    const daemonGone = run.cleanup?.daemonAlive === false
    run.criterion3 = {
      pass: childDestroyed && noResidual && daemonGone,
      cleanup: run.cleanup,
      checks: { childDestroyed, noResidualPython: noResidual, daemonGone },
    }

    run.finishedAt = new Date().toISOString()
    fs.writeFileSync(RUN_SIDECAR, JSON.stringify(run, null, 2))
    mergeVerdict()
    finish(run, run.criterion1.pass && run.criterion2.pass && run.criterion3.pass ? 0 : 1)
  } catch (error) {
    run.problems.push(String(error && error.stack || error))
    mlog('fatal', run.problems[run.problems.length - 1])
    try { fs.writeFileSync(RUN_SIDECAR, JSON.stringify(run, null, 2)) } catch { /* ignore */ }
    mergeVerdict()
    finish(run, 2)
  }
}

// ------------------------------------------------------------------
// 合并所有 sidecar（阶段 × 复跑轮次）→ verdict.json
// ------------------------------------------------------------------
function mergeVerdict() {
  const prev = readJsonSafe(VERDICT) || {}
  const runs = {}
  const files = fs.readdirSync(LOG_DIR)
    .filter((f) => /^p6-u07-.*\.json$/.test(f) &&
      !/(before|closed|py-transparent|py-opaque|mouse)/.test(f))
    .sort()
  for (const file of files) {
    const side = readJsonSafe(path.join(LOG_DIR, file))
    if (!side) continue
    const phase = side.phase || file.match(/dpr\d[a-z]*/)?.[0] || 'unknown'
    runs[phase] = runs[phase] || []
    runs[phase].push(side)
  }

  // 复跑一致性：同一阶段两轮判据结论必须一致
  const consistency = {}
  for (const [phase, list] of Object.entries(runs)) {
    const passes = list.map((r) => ({
      stage: r.stage || null,
      c1: r.criterion1?.pass ?? null,
      c2: r.criterion2?.pass ?? null,
      c3: r.criterion3?.pass ?? null,
    }))
    const same = passes.every((p) =>
      p.c1 === passes[0].c1 && p.c2 === passes[0].c2 && p.c3 === passes[0].c3)
    consistency[phase] = { repeats: list.length, passes, consistent: same }
  }

  const all = Object.values(runs).flat()
  // 第三轮（r3- 前缀）单独汇总，历史 run 记录原样保留。
  const r3 = all.filter((r) => String(r.tag || '').startsWith('r3-'))
  const r3ByStage = Object.fromEntries(
    r3.filter((r) => r.stage).map((r) => [r.stage, r]))
  const r3Geom = r3.filter((r) => !r.stage || r.stage === 'post')
  const r3Consistency = {}
  for (const phase of ['dpr1', 'dpr2', 'dpr2real']) {
    const list = r3Geom.filter((r) => r.phase === phase)
    if (!list.length) continue
    const passes = list.map((r) => ({
      c1: r.criterion1?.pass ?? null,
      c2: r.criterion2?.pass ?? null,
      c3: r.criterion3?.pass ?? null,
    }))
    r3Consistency[phase] = {
      repeats: list.length, passes,
      consistent: passes.every((p) =>
        p.c1 === passes[0].c1 && p.c2 === passes[0].c2 && p.c3 === passes[0].c3),
    }
  }

  const verdict = {
    generatedAt: new Date().toISOString(),
    probe: {
      js: path.relative(ROOT, __filename),
      html: path.relative(ROOT, HTML_PAGE),
      py: path.relative(ROOT, PY_PROBE),
    },
    runs,
    consistency,
    criteria: null,
    round3: {
      c1Pre: r3ByStage.pre || null,
      c1Post: r3ByStage.post || null,
      geometryConsistency: r3Consistency,
    },
    daemonPatch: {
      sha256Before: prev.daemonPatch?.sha256Before ||
        '05fbccc776ab62b8f441ee4ba65b80a4042261421ab35dce544eef42fc0433b9',
      sha256After: sha256File(DAEMON_HASH_TARGET),
      testCommand: '"<PYTHON_ROOT>/tools/python/python.exe" -m unittest ' +
        'tests.test_player_daemon -v',
      testResult: prev.daemonPatch?.testResult || null,
      note: '唯一源码改动：_player_daemon.py 调试鼠标日志（门控默认关）+ WM_NCHITTEST→HTTRANSPARENT；' +
        '--no-click-through 可还原补丁前 HTCLIENT 行为供对照取证。',
    },
  }

  if (all.length > 0) {
    const c1 = all.every((r) => r.criterion1?.pass)
    const c2 = all.every((r) => r.criterion2?.pass)
    const c3 = all.every((r) => r.criterion3?.pass)
    const consistent = Object.values(consistency).every((c) => c.consistent)
    verdict.criteria = {
      clickAttribution: { pass: c1, detail: all.map((r) => ({ run: `${r.tag || r.phase + '-r' + r.runIndex}`, stage: r.stage, ...r.criterion1 })) },
      geometry: { pass: c2, detail: all.map((r) => ({ run: `${r.tag || r.phase + '-r' + r.runIndex}`, ...r.criterion2 })) },
      cleanup: { pass: c3, detail: all.map((r) => ({ run: `${r.tag || r.phase + '-r' + r.runIndex}`, ...r.criterion3 })) },
      repeatConsistency: consistent,
      fallback: {
        decision: c1 && c2 && c3 && consistent ? 'GO' : 'NO-GO',
        rule: '判据 1 失败先加 HTTRANSPARENT 补丁复测；仍失败 → NO-GO，' +
          '证据与 S4 影响面交回，不硬接、不伪造通过。',
      },
    }
  }
  // 保留上一轮人工审校块（review），不被自动合并覆盖。
  if (prev.review) verdict.review = prev.review
  fs.writeFileSync(VERDICT, JSON.stringify(verdict, null, 2))
  mlog('verdict', VERDICT)
}

function finish(run, code) {
  mlog('finish', { code, problems: run.problems })
  try {
    if (py && py.exitCode === null) {
      try { py.stdin?.end() } catch { /* ignore */ }
      setTimeout(() => { try { py.kill() } catch { /* ignore */ } }, 400)
    }
  } catch { /* ignore */ }
  try { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  app.exit(code)
}

app.whenReady().then(() => { void main() })
app.on('window-all-closed', () => app.exit(0))
process.on('SIGINT', () => app.exit(0))
