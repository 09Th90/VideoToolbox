// @version 4.22.5

// I5 spike S1/S2 主进程（仅实验，非生产；不进 build/tsconfig）。
// SPIKE_MODE=child|direct 控制 Python 侧模式（S1=child 子窗口 / S2=direct 顶层直嵌）。
// SPIKE_AUTO=1 时加载后自动执行：load → pause → shot → resize → shot → 退出，
// 用于无人值守跑批；不带 SPIKE_AUTO 则保持窗口等待外部编排。
const { app, BrowserWindow, ipcMain, screen } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const MODE = process.env.SPIKE_MODE === 'direct' ? 'direct' : 'child'
const AUTO = process.env.SPIKE_AUTO === '1'
const PY = 'D:/Agent Work/软件开发/视频工具箱/tools/python/python.exe'
const PLAYER = 'D:/Agent Work/软件开发/视频工具箱/data/tmp/spike/spike_s1_player.py'
const MPV_DIR = 'D:/Agent Work/软件开发/视频工具箱/tools/mpv'
const TMP = 'D:/Agent Work/软件开发/视频工具箱/data/tmp'
const SHOT_DIR = 'D:/Agent Work/软件开发/视频工具箱-TypeScript/docs/round6/spike-shots'
const LOG = path.join(TMP, MODE === 'direct' ? 'spike_s2_events.log' : 'spike_s1_events.log')
const STATE = path.join(TMP, MODE === 'direct' ? 'spike_s2_state.json' : 'spike_s1_state.json')
const MEDIA = 'D:/Agent Work/软件开发/视频工具箱/data/tmp/spike_media/gen.mp4'

if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true })
fs.writeFileSync(LOG, '=== spike ' + MODE + ' ' + new Date().toISOString() + ' ===\n')

let win = null
let py = null
let pyReady = false
let cmdId = 1000
const pendingNames = new Map()

function mlog(tag, obj) {
  const line = '[' + new Date().toISOString() + '] ' + tag + ' ' +
    (typeof obj === 'string' ? obj : JSON.stringify(obj))
  fs.appendFile(LOG, line + '\n', () => {})
}

function sendPy(obj) {
  if (!py || !py.stdin.writable) return false
  try {
    if (obj && obj.cmd === 'shot' && obj.name && !obj.path) {
      obj.path = path.join(SHOT_DIR, obj.name)
    }
    py.stdin.write(JSON.stringify(obj) + '\n')
    return true
  } catch (e) {
    mlog('stdin-err', String(e))
    return false
  }
}

function spawnPy(hwnd) {
  const pyArgs = [
    PLAYER, '--parent-hwnd', String(hwnd), '--mpv-dir', MPV_DIR,
    '--mode', MODE, '--log', LOG, '--width', '800', '--height', '450',
  ]
  if (process.env.SPIKE_VO) pyArgs.push('--vo', process.env.SPIKE_VO)
  py = spawn(PY, pyArgs, { stdio: ['pipe', 'pipe', 'pipe'] })
  mlog('spawn', { pid: py.pid, mode: MODE, hwnd: String(hwnd) })
  let buf = ''
  py.stdout.on('data', (d) => {
    buf += d.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      mlog('py>', line)
      let obj = null
      try { obj = JSON.parse(line) } catch { obj = { raw: line } }
      if (obj && obj.event === 'ready') {
        pyReady = true
        writeState(hwnd, py.pid)
      }
      if (obj && obj.event === 'resp' && obj.cmd === 'shot') {
        const name = pendingNames.get(obj.req)
        pendingNames.delete(obj.req)
        if (name) mlog('shot-done', name)
      }
      if (win && !win.isDestroyed()) win.webContents.send('spike-event', obj)
    }
  })
  py.stderr.on('data', (d) => mlog('py-stderr', d.toString('utf8').trim()))
  py.on('exit', (code) => { mlog('py-exit', { code }); pyReady = false })
}

function writeState(hwnd, pythonPid) {
  const sf = screen.getPrimaryDisplay()
  const state = {
    mode: MODE,
    electronHwnd: String(hwnd),
    pythonPid,
    electronPid: process.pid,
    scaleFactor: sf.scaleFactor,
    displaySizePx: [sf.size.width * sf.scaleFactor, sf.size.height * sf.scaleFactor],
    windowBounds: win.getBounds(),
    auto: AUTO,
    writtenAt: new Date().toISOString(),
  }
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2))
  mlog('state', state)
}

function killPy() {
  if (py && py.exitCode === null) {
    sendPy({ cmd: 'quit', id: 999999 })
    setTimeout(() => { try { py && py.kill() } catch {} }, 1500)
  }
}

app.whenReady().then(async () => {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'VT Spike ' + MODE,
    alwaysOnTop: true,
    transparent: !!process.env.SPIKE_TRANSPARENT,
    frame: process.env.SPIKE_TRANSPARENT ? false : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'spike-preload.js'),
    },
  })
  win.on('page-title-updated', (e) => e.preventDefault())
  await win.loadFile(path.join(__dirname, 'spike-s1.html'))
  mlog('loaded', { dpr: await win.webContents.executeJavaScript('window.devicePixelRatio') })

  const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0)
  mlog('hwnd', String(hwnd))
  spawnPy(Number(hwnd))
  win.focus()

  ipcMain.handle('spike-cmd', (_e, obj) => {
    if (obj && obj.cmd === 'shot' && obj.name) {
      const id = obj.id || ++cmdId
      obj.path = path.join(SHOT_DIR, obj.name)
      pendingNames.set(id, obj.name)
    }
    mlog('ipc-cmd', obj)
    return sendPy(obj)
  })
  ipcMain.handle('spike-rect', (_e, r) => {
    const dpr = Math.round(r.dpr * 100) / 100
    const phys = {
      cmd: 'rect', id: ++cmdId,
      x: Math.round(r.x * dpr), y: Math.round(r.y * dpr),
      w: Math.round(r.w * dpr), h: Math.round(r.h * dpr),
    }
    mlog('rect', { css: r, phys })
    return sendPy(phys)
  })
  ipcMain.handle('spike-quit', () => {
    killPy()
    setTimeout(() => app.exit(0), 2000)
    return true
  })

  if (AUTO) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    for (let i = 0; i < 50 && !pyReady; i++) await sleep(100)
    if (!pyReady) { mlog('auto', 'python not ready, abort'); app.exit(3); return }
    await sleep(500)
    sendPy({ cmd: 'load', path: MEDIA, id: ++cmdId })
    await sleep(2500) // 播放 2.5s（画面推进，验证动态渲染）
    sendPy({ cmd: 'pause', on: true, id: ++cmdId })
    await sleep(400)
    // vo 诊断：确认 mpv 实际使用的视频输出与渲染目标
    sendPy({ cmd: 'get', name: 'current-vo', id: ++cmdId })
    sendPy({ cmd: 'get', name: 'container-fps', id: ++cmdId })
    sendPy({ cmd: 'get', name: 'hwdec-current', id: ++cmdId })
    await sleep(300)
    sendPy({ cmd: 'shot', name: 's1_loaded_' + MODE, target: 'electron', mode: 'both', id: ++cmdId })
    await sleep(700)
    // resize 测试：1080x720 → 900x900（面板/视频区 rect 变化，几何应跟随）
    await win.setBounds({ width: 1080, height: 720 })
    await sleep(900) // renderer resize → spike-rect → python SetWindowPos
    sendPy({ cmd: 'seek', ms: 5000, exact: true, id: ++cmdId })
    await sleep(500)
    sendPy({ cmd: 'shot', name: 's1_resized_' + MODE, target: 'electron', mode: 'both', id: ++cmdId })
    await sleep(700)
    // 最大化测试
    win.maximize()
    await sleep(900)
    sendPy({ cmd: 'shot', name: 's1_maximized_' + MODE, target: 'electron', mode: 'both', id: ++cmdId })
    await sleep(700)
    if (MODE === 'child') {
      // 面板层级特写：PrintWindow 抓整窗已含面板；再抓一次 child 本体确认渲染目标
      sendPy({ cmd: 'shot', name: 's1_childwin_' + MODE, target: 'child', mode: 'print', id: ++cmdId })
      await sleep(700)
    }
    win.restore()
    await sleep(800)
    mlog('auto', 'done')
    killPy()
    setTimeout(() => app.exit(0), 2200)
  }
})

app.on('window-all-closed', () => { killPy(); app.exit(0) })
process.on('SIGINT', () => { killPy(); app.exit(0) })
