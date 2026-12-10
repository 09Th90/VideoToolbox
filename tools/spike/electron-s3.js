// @version 4.22.5

// I5 spike S3 主进程（仅实验）：在 S1 胜出路径（transparent BrowserWindow +
// Python 子窗口 + libmpv）上跑播放能力矩阵，结果写 data/tmp/spike_s3_results.json。
const { app, BrowserWindow, ipcMain, screen } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const PY = 'D:/Agent Work/软件开发/视频工具箱/tools/python/python.exe'
const PLAYER = 'D:/Agent Work/软件开发/视频工具箱/data/tmp/spike/spike_s1_player.py'
const MPV_DIR = 'D:/Agent Work/软件开发/视频工具箱/tools/mpv'
const TMP = 'D:/Agent Work/软件开发/视频工具箱/data/tmp'
const MEDIA_DIR = TMP + '/spike_media'
const LOG = path.join(TMP, 'spike_s3_events.log')
const RESULTS = path.join(TMP, 'spike_s3_results.json')

fs.writeFileSync(LOG, '=== spike S3 ' + new Date().toISOString() + ' ===\n')

let win = null
let py = null
let pyReady = false
let cmdId = 1
const waiters = [] // {id, resolve}

function sendPy(obj) {
  obj.id = obj.id || cmdId++
  if (obj.cmd === 'shot' && obj.name && !obj.path) {
    obj.path = 'D:/Agent Work/软件开发/视频工具箱-TypeScript/docs/round6/spike-shots/' + obj.name
  }
  if (!py || !py.stdin.writable) return false
  try {
    py.stdin.write(JSON.stringify(obj) + '\n')
    return obj.id
  } catch (e) {
    mlog('stdin-err', String(e))
    return false
  }
}

function mlog(tag, obj) {
  fs.appendFile(LOG, '[' + new Date().toISOString() + '] ' + tag + ' ' +
    (typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n', () => {})
}

// 发命令并等待对应 resp（超时 ms）
function rpc(obj, timeoutMs) {
  return new Promise((resolve) => {
    const id = sendPy(obj)
    const t = setTimeout(() => {
      const i = waiters.findIndex((w) => w.id === id)
      if (i >= 0) { waiters.splice(i, 1); resolve({ timeout: true }) }
    }, timeoutMs || 5000)
    waiters.push({ id, resolve: (v) => { clearTimeout(t); resolve(v) } })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  win = new BrowserWindow({
    width: 1280, height: 800, alwaysOnTop: true,
    transparent: true, frame: false,
    webPreferences: { preload: path.join(__dirname, 'spike-preload.js') },
  })
  await win.loadFile(path.join(__dirname, 'spike-s1.html'))
  const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0)
  mlog('hwnd', String(hwnd))

  py = spawn(PY, [
    PLAYER, '--parent-hwnd', String(Number(hwnd)), '--mpv-dir', MPV_DIR,
    '--mode', 'child', '--log', LOG, '--width', '800', '--height', '450',
  ], { stdio: ['pipe', 'pipe', 'pipe'] })
  mlog('spawn', { pid: py.pid })

  let buf = ''
  py.stdout.on('data', (d) => {
    buf += d.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1)
      if (!line) continue
      mlog('py>', line)
      let obj = null
      try { obj = JSON.parse(line) } catch { continue }
      if (obj.event === 'ready') { pyReady = true; continue }
      if (obj.event === 'resp') {
        const i = waiters.findIndex((w) => w.id === obj.req)
        if (i >= 0) { const w = waiters.splice(i, 1)[0]; w.resolve(obj) }
      }
    }
  })
  py.stderr.on('data', (d) => mlog('py-stderr', d.toString('utf8').trim()))

  ipcMain.handle('spike-cmd', (_e, obj) => sendPy(obj))
  ipcMain.handle('spike-rect', (_e, r) => {
    const dpr = Math.round(r.dpr * 100) / 100
    return sendPy({ cmd: 'rect', x: Math.round(r.x * dpr), y: Math.round(r.y * dpr),
                    w: Math.round(r.w * dpr), h: Math.round(r.h * dpr) })
  })
  ipcMain.handle('spike-quit', () => { try { py.stdin.end() } catch {}; setTimeout(() => app.exit(0), 1500) })

  for (let i = 0; i < 60 && !pyReady; i++) await sleep(100)
  if (!pyReady) { mlog('fatal', 'player not ready'); app.exit(3); return }
  await sleep(800) // 等 renderer 首次 rect 同步

  const R = { startedAt: new Date().toISOString(), scaleFactor: screen.getPrimaryDisplay().scaleFactor }
  const M = (n) => MEDIA_DIR + '/' + n

  // ---------- 通用辅助 ----------
  async function loadFile(name, settleMs) {
    const t0 = Date.now()
    const resp = await rpc({ cmd: 'load', path: M(name) }, 8000)
    await sleep(settleMs == null ? 1000 : settleMs)
    return { resp, loadMs: Date.now() - t0 }
  }
  async function get(name, timeout) {
    const r = await rpc({ cmd: 'get', name }, timeout || 3000)
    return r && !r.timeout ? r.value : undefined
  }
  async function seekExact(ms) { return rpc({ cmd: 'seek', ms, exact: true }, 3000) }

  // ---------- 1) 容器/编解码可播性 ----------
  R.playback = {}
  for (const [key, file] of [
    ['mp4_h264', 'gen.mp4'], ['mkv_h264', 'gen.mkv'],
    ['mkv_hevc', 'gen_hevc.mkv'], ['mkv_ass', 'gen_sub.mkv'],
  ]) {
    const { resp, loadMs } = await loadFile(file, 1200)
    const tp = await get('time-pos')
    const dur = await get('duration')
    const fps = await get('container-fps')
    const codec = await get('video-codec')
    R.playback[key] = {
      ok: !!(resp && resp.ok && tp != null),
      loadMs, timePos: tp, duration: dur, containerFps: fps, codec,
    }
    mlog('playback', { key, ...R.playback[key] })
  }

  // ---------- 2) hr-seek 精度（gen.mp4, absolute+exact） ----------
  await loadFile('gen.mp4', 800)
  await rpc({ cmd: 'pause', on: true }, 2000)
  const targets = [500, 1234, 2500, 3333, 5000, 6789, 9000]
  const seekSamples = []
  for (let round = 0; round < 2; round++) {
    for (const t of targets) {
      await seekExact(t)
      await sleep(350)
      const tp = await get('time-pos')
      seekSamples.push({ target: t, got: tp == null ? null : Math.round(tp * 1000),
                         errMs: tp == null ? null : Math.round(tp * 1000) - t })
    }
  }
  R.hrSeek = {
    method: 'seek <sec> absolute+exact, 350ms settle, time-pos×1000',
    samples: seekSamples,
    maxAbsErr: Math.max(...seekSamples.map((s) => Math.abs(s.errMs || 0))),
    meanAbsErr: seekSamples.reduce((a, s) => a + Math.abs(s.errMs || 0), 0) / seekSamples.length,
  }

  // ---------- 3) 逐帧步进 ----------
  await seekExact(5000); await sleep(400)
  const t0 = await get('time-pos')
  for (let i = 0; i < 10; i++) { await rpc({ cmd: 'step', n: 1 }, 2000); await sleep(80) }
  const t1 = await get('time-pos')
  await seekExact(5000); await sleep(400)
  const t2 = await get('time-pos')
  for (let i = 0; i < 10; i++) { await rpc({ cmd: 'step', n: -1 }, 2000); await sleep(80) }
  const t3 = await get('time-pos')
  R.frameStep = {
    fps: R.playback.mp4_h264.containerFps,
    expectMsPerFrame: 1000 / (R.playback.mp4_h264.containerFps || 30),
    fwd: { from: t0, to: t1, perFrameMs: t0 != null && t1 != null ? ((t1 - t0) / 10 * 1000) : null },
    back: { from: t2, to: t3, perFrameMs: t2 != null && t3 != null ? ((t2 - t3) / 10 * 1000) : null },
  }

  // ---------- 4) 倍速 ----------
  R.speed = {}
  for (const v of [0.5, 2.0]) {
    await rpc({ cmd: 'speed', v }, 2000)
    await rpc({ cmd: 'pause', on: false }, 2000)
    await seekExact(2000); await sleep(400)
    const w0 = Date.now(); const p0 = await get('time-pos')
    await sleep(2000)
    const p1 = await get('time-pos'); const w1 = Date.now()
    await rpc({ cmd: 'pause', on: true }, 2000)
    R.speed['x' + v] = {
      wallMs: w1 - w0,
      posDeltaMs: p0 != null && p1 != null ? Math.round((p1 - p0) * 1000) : null,
      measuredRate: p0 != null && p1 != null ? ((p1 - p0) * 1000) / (w1 - w0) : null,
    }
  }
  await rpc({ cmd: 'speed', v: 1.0 }, 2000)

  // ---------- 5) 连续快速 seek（模拟拖时间轴） ----------
  const rapid = []
  let rapidAlive = true
  for (let i = 0; i < 30; i++) {
    const t = 100 + Math.floor(Math.random() * 8900)
    const t0 = Date.now()
    const r = await seekExact(t)
    rapid.push({ target: t, ok: !!(r && r.ok && !r.timeout), roundtripMs: Date.now() - t0 })
    await sleep(35)
  }
  await seekExact(5000); await sleep(500)
  const tpAfterRapid = await get('time-pos')
  rapidAlive = !!(await rpc({ cmd: 'get', name: 'time-pos' }, 2000))
  R.rapidSeek = { count: 30, minGapMs: 35, allOk: rapid.every((s) => s.ok),
                  maxRoundtripMs: Math.max(...rapid.map((s) => s.roundtripMs)),
                  settledAt: tpAfterRapid, playerAlive: !!rapidAlive }
  await rpc({ cmd: 'shot', name: 's3_rapidseek', target: 'electron', mode: 'screen' }, 8000)
  await sleep(1200)

  // ---------- 6) ASS 字幕渲染证据 ----------
  await loadFile('gen_sub.mkv', 1000)
  await rpc({ cmd: 'set', name: 'sid', value: 'auto' }, 3000)
  await seekExact(2000); await sleep(600)
  await rpc({ cmd: 'pause', on: true }, 3000)
  await rpc({ cmd: 'shot', name: 's3_ass_2s', target: 'electron', mode: 'screen' }, 8000)
  await sleep(1200)

  R.finishedAt = new Date().toISOString()
  fs.writeFileSync(RESULTS, JSON.stringify(R, null, 2))
  mlog('done', R.finishedAt)
  try { py.stdin.end() } catch {}
  setTimeout(() => app.exit(0), 1500)
}

app.whenReady().then(main)
app.on('window-all-closed', () => { try { py && py.stdin.end() } catch {}; app.exit(0) })
