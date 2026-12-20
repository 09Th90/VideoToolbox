
/**
 * Electron 整机检查公共 harness（P7-2 抽取）。
 *
 * 供 electron-live-check.js 与 electron-editor-check.js 共用：
 * 路径解析 / 隔离 env / 夹具 SRT / 对话框桩 / 报告骨架 / Python 探针 /
 * 渲染层快照与等待 / 工具条点击 / 倍速 Combo / rAF 基准 / 置顶 / 截图 /
 * console 错误收口 / 退出残留快照 / 统一 finish。
 *
 * 本模块是测试 sidecar，不进 build/tsconfig，不改 src/ 业务代码。
 * CommonJS（require），与既有 electron-*.js 脚本一致。
 */
'use strict'

const { app, BrowserWindow, dialog, screen, desktopCapturer } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT ||
  path.resolve(ROOT, 'engine')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE ||
  path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const MPV_DIR = (process.env.VT_MPV_DIR ||
  path.join(PYTHON_ROOT, 'tools', 'mpv')).trim()
const DEFAULT_MEDIA = path.join(PYTHON_ROOT, 'data', 'tmp', 'spike_media', 'gen.mp4')
const LEGACY_MEDIA = path.resolve(ROOT, '..', '视频工具箱', 'data', 'tmp', 'spike_media', 'gen.mp4')
const MEDIA = (process.env.LIVE_MEDIA ||
  (fs.existsSync(DEFAULT_MEDIA) ? DEFAULT_MEDIA : (fs.existsSync(LEGACY_MEDIA) ? LEGACY_MEDIA : DEFAULT_MEDIA))).trim()

const LOG_DIR = path.join(ROOT, 'docs', 'round7', 'logs')
const SHOT_DIR = path.join(ROOT, 'docs', 'round7', 'spike-shots')
const U07_PROBE = path.join(__dirname, '..', 'u07_probe.py')
const CHILDREN_PROBE = path.join(__dirname, '..', 'live_children_probe.py')
const SCREEN_SHOT = path.join(__dirname, '..', 'live_screen_shot.py')

fs.mkdirSync(LOG_DIR, { recursive: true })
fs.mkdirSync(SHOT_DIR, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ------------------------------------------------------------------
// 隔离：临时 userData + 临时数据根，学习库 / 真实用户配置零写入
// ------------------------------------------------------------------
function setupIsolation() {
  const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-editor-'))
  app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
  process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
  process.env.VT_NO_SYNC = '1'
  process.env.VT_NO_CALIB_SYNC = '1'
  process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'calib_sync')
  process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'calib_remote')
  process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
  process.env.VT_PYTHON_ROOT = PYTHON_ROOT
  process.env.VT_PYTHON_EXE = PYTHON_EXE
  process.env.VT_MPV_DIR = MPV_DIR
  process.env.PYTHONUTF8 = '1'
  process.env.PYTHONIOENCODING = 'utf-8'
  return TEMP_ROOT
}

function clock(ms) {
  const c = Math.max(0, Math.round(ms))
  const h = Math.floor(c / 3600000)
  const m = Math.floor((c % 3600000) / 60000)
  const s = Math.floor((c % 60000) / 1000)
  const mmm = c % 1000
  const pad = (n, w) => String(n).padStart(w, '0')
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(mmm, 3)}`
}

/** 生成临时 SRT 夹具；首条覆盖 0–spanMs，其余从 spanMs 起按 gapMs 铺开。 */
function makeSrtFile(tempRoot, cueCount, { spanMs = 12000, gapMs = 1000, durMs = 950, tag = 'fixture' } = {}) {
  const file = path.join(tempRoot, `${tag}-${cueCount}.srt`)
  const blocks = []
  blocks.push(`1\n${clock(0)} --> ${clock(spanMs)}\n第1条字幕文本（覆盖样片全段）`)
  let t = spanMs
  for (let i = 1; i < cueCount; i += 1) {
    blocks.push(`${i + 1}\n${clock(t)} --> ${clock(t + durMs)}\n第${i + 1}条字幕文本`)
    t += gapMs
  }
  fs.writeFileSync(file, blocks.join('\n\n') + '\n', 'utf8')
  return file
}

/** 文件选择桩：按可变队列依次返回路径；不弹真实原生对话框。
 *  返回同一队列引用，调用方可在后续点击前 push 下一个路径。 */
function installDialogQueue(files) {
  const queue = files
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [queue.shift()] })
  dialog.showSaveDialog = async () => {
    const filePath = queue.shift()
    return filePath ? { canceled: false, filePath } : { canceled: true }
  }
  return queue
}

function createReport(tag, cueCount, extra = {}) {
  return {
    tag,
    cueCount,
    startedAt: new Date().toISOString(),
    paths: { PYTHON_ROOT, PYTHON_EXE, MPV_DIR, MEDIA },
    display: null,
    checks: {},
    observations: [],
    screenshots: [],
    perf: null,
    residual: null,
    problems: [],
    finishedAt: null,
    ...extra
  }
}

function makeLogger(report, tag) {
  return function log(tag2, obj) {
    const line = `[${new Date().toISOString()}] [${tag}] ${tag2} ` +
      (typeof obj === 'string' ? obj : JSON.stringify(obj))
    console.log(line)
    fs.appendFileSync(path.join(LOG_DIR, `p7-2-${tag}.log`), line + '\n')
  }
}

function record(report, logFn, name, status, detail) {
  report.checks[name] = { status, ...(detail ? { detail } : {}) }
  logFn('check', { name, status, ...(detail ? { detail } : {}) })
}

// ------------------------------------------------------------------
// Python 探针子进程（快照 / 子窗枚举 / 屏幕截图）
// ------------------------------------------------------------------
function runPyProbe(script, args, outFile) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON_EXE, [script, ...args, '--out', outFile], {
      cwd: PYTHON_ROOT,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d.toString('utf8') })
    child.stderr.on('data', (d) => { err += d.toString('utf8') })
    child.on('close', (code) => {
      let json = null
      try { json = JSON.parse(fs.readFileSync(outFile, 'utf8')) } catch { /* 探针未落盘 */ }
      resolve({ code, out: out.trim(), err: err.trim(), json })
    })
    child.on('error', (error) => resolve({ code: -1, out, err: String(error), json: null }))
  })
}

// ------------------------------------------------------------------
// 渲染层探针（DOM 证据；不经系统级 sendInputEvent）
// ------------------------------------------------------------------
const SNAPSHOT_JS = `(() => {
  const q = (s) => document.querySelector(s);
  const bar = q('#editMediaBar');
  const status = q('#editStatusBar');
  const btns = bar ? Array.from(bar.querySelectorAll('.m-btn')) : [];
  const play = btns.find((b) => /播放|暂停/.test(b.getAttribute('aria-label') || ''));
  const overlay = q('.ed-overlay-text');
  const modal = q('.modal-mask.open');
  const tc = q('.ed-timecode');
  const statusText = status ? status.textContent.trim() : '';
  const parseClock = (s) => {
    const m = /(\\d+):(\\d+)\\.(\\d+)/.exec((s || '').trim());
    if (!m) return null;
    return (+m[1]) * 60000 + (+m[2]) * 1000 + (+m[3]);
  };
  let pos = null, dur = null;
  if (tc) { const parts = tc.textContent.split('/'); pos = parseClock(parts[0]); dur = parseClock(parts[1]); }
  const fpsM = /([\\d.]+)fps/.exec(statusText);
  const aspM = /比例 ([\\d.]+)/.exec(statusText);
  const spdM = /×([\\d.]+)/.exec(statusText);
  const cueM = /(\\d+) 条/.exec(statusText);
  const host = q('#videoHost');
  const hr = host ? host.getBoundingClientRect() : null;
  const rows = Array.from(document.querySelectorAll('.ed-cue-row'));
  const firstRow = rows[0];
  return {
    statusText,
    playLabel: play ? play.getAttribute('aria-label') : null,
    playing: play ? /暂停/.test(play.getAttribute('aria-label')) : false,
    speedText: bar && bar.querySelector('.speed-combo .combo-text')
      ? bar.querySelector('.speed-combo .combo-text').textContent.trim() : null,
    speed: spdM ? parseFloat(spdM[1]) : null,
    fps: fpsM ? parseFloat(fpsM[1]) : null,
    aspect: aspM ? parseFloat(aspM[1]) : null,
    positionMs: pos, durationMs: dur,
    cueCount: cueM ? +cueM[1] : null,
    rowCount: rows.length,
    firstRowTimes: firstRow ? Array.from(firstRow.querySelectorAll('.c-time')).map((i) => i.value) : null,
    firstRowText: firstRow ? (firstRow.querySelector('.c-text') || {}).value : null,
    overlay: overlay ? {
      posX: overlay.dataset.posX, posY: overlay.dataset.posY,
      scaleX: overlay.dataset.scaleX, scaleY: overlay.dataset.scaleY,
      text: overlay.textContent.trim()
    } : null,
    handleCount: document.querySelectorAll('.ed-handle').length,
    modalOpen: !!modal,
    modalTitle: modal ? (modal.querySelector('.modal-title') || {}).textContent.trim() : null,
    waitingBanner: !!q('[data-testid="edit-host-waiting"]'),
    currentRow: (() => { const r = document.querySelector('.ed-cue-row.current .c-no'); return r ? r.textContent.trim() : null; })(),
    selectedRow: (() => { const r = document.querySelector('.ed-cue-row.selected .c-no'); return r ? r.textContent.trim() : null; })(),
    hostRect: hr ? { x: hr.x, y: hr.y, w: hr.width, h: hr.height, dpr: window.devicePixelRatio } : null,
    hostClassName: host ? host.className : null,
    hostBg: host ? getComputedStyle(host).backgroundColor : null,
    stageVars: (() => {
      if (!host) return null;
      const cs = getComputedStyle(host);
      return { x: cs.getPropertyValue('--stage-x'), y: cs.getPropertyValue('--stage-y'),
        w: cs.getPropertyValue('--stage-w'), h: cs.getPropertyValue('--stage-h') };
    })()
  };
})()`

async function evalJs(win, js, timeoutMs = 4000) {
  if (!win || win.isDestroyed() || !win.webContents) throw new Error('窗口已销毁')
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

async function snap(win) {
  return evalJs(win, SNAPSHOT_JS)
}

async function waitFor(win, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await snap(win)
    if (predicate(last)) return last
    await sleep(80)
  }
  throw new Error(`等待超时：${label}（最后状态：${last ? last.statusText : '无快照'}）`)
}

async function clickNav(win) {
  await win.webContents.executeJavaScript(`(() => {
    const byText = (nodes, text) => Array.from(nodes).find((n) => n.textContent.trim() === text);
    const nav = byText(document.querySelectorAll('.nav-item'), '字幕编辑');
    if (!nav) throw new Error('找不到导航：字幕编辑');
    nav.click();
  })()`)
}

async function clickToolbarButton(win, titleRe) {
  await win.webContents.executeJavaScript(`(() => {
    const raw = ${JSON.stringify(titleRe)};
    const match = (title) => raw.includes('|') ? new RegExp(raw).test(title) : (title || '').includes(raw);
    const btn = Array.from(document.querySelectorAll('#editMediaBar .m-btn'))
      .find((b) => match(b.getAttribute('title') || ''));
    if (!btn) throw new Error('找不到工具条按钮：' + raw);
    btn.click();
  })()`)
}

async function pickSpeed(win, label) {
  await win.webContents.executeJavaScript(`(() => {
    const combo = document.querySelector('.speed-combo');
    if (!combo) throw new Error('找不到倍速 Combo');
    combo.querySelector('.combo-trigger').click();
  })()`)
  await sleep(150)
  await win.webContents.executeJavaScript(`(() => {
    const item = Array.from(document.querySelectorAll('.speed-combo .combo-item'))
      .find((n) => n.textContent.trim() === ${JSON.stringify(label)});
    if (!item) throw new Error('找不到倍速项：' + ${JSON.stringify(label)});
    item.click();
  })()`)
  await sleep(200)
}

/** 整机 rAF 基准：ms 采样，期间滚动 cue 表制造真实重排负载。 */
async function perfBenchmark(win, ms) {
  return win.webContents.executeJavaScript(`(async () => {
    const intervals = [];
    const start = performance.now();
    let last = start;
    const scroll = document.querySelector('.ed-cue-scroll');
    const stim = setInterval(() => {
      if (scroll) scroll.scrollTop = Math.random() * Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    }, 250);
    await new Promise((resolve) => {
      function frame(now) {
        intervals.push(now - last);
        last = now;
        if (now - start >= ${ms}) return resolve();
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    clearInterval(stim);
    const sorted = intervals.slice().sort((a, b) => a - b);
    const elapsed = performance.now() - start;
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    return {
      frames: intervals.length,
      elapsedMs: Math.round(elapsed),
      avgFps: +(intervals.length / elapsed * 1000).toFixed(2),
      p95Ms: +p95.toFixed(2),
      maxMs: +sorted[sorted.length - 1].toFixed(2)
    };
  })()`)
}

function raiseWindow(win, logFn) {
  try {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
    win.show()
    win.focus()
  } catch (error) {
    if (logFn) logFn('raise-err', String(error))
  }
}

/** 附加 CDP debugger（幂等）。 */
function cdpDebugger(win) {
  const dbg = win.webContents.debugger
  if (!dbg.isAttached()) dbg.attach('1.3')
  return dbg
}

/** 读取选择器元素视口内矩形（CSS px），供 CDP 真实鼠标点击定位。 */
async function domRect(win, selector) {
  return win.webContents.executeJavaScript(`(() => {
    const b = document.querySelector(${JSON.stringify(selector)});
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, text: b.textContent.trim() };
  })()`)
}

/** CDP Input.dispatchMouseEvent 真实按下/抬起（不用 DOM .click()）。 */
async function cdpClickRect(win, rect) {
  const dbg = cdpDebugger(win)
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy })
  await sleep(60)
  await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1, buttons: 1 })
  await sleep(60)
  await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1, buttons: 0 })
}

async function shoot(win, tag, name, report) {  try {
    const png = await win.webContents.capturePage()
    const file = path.join(SHOT_DIR, `p7_${tag}_${name}.png`)
    fs.writeFileSync(file, png.toPNG())
    report.screenshots.push(path.relative(ROOT, file))
    return file
  } catch (error) {
    return null
  }
}

function attachConsoleErrors(win, consoleErrors) {
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ level, message, line, sourceId: sourceId || null })
  })
  win.webContents.on('preload-error', (_e, _p, error) => consoleErrors.push({ level: 3, message: 'preload: ' + error }))
  win.webContents.on('render-process-gone', (_e, details) => consoleErrors.push({ level: 3, message: 'render-gone: ' + details.reason }))
}

async function injectErrorHooks(win) {
  await win.webContents.executeJavaScript(`(() => {
    window.__liveErrors = [];
    window.addEventListener('error', (e) => {
      window.__liveErrors.push(String(e.message || e.error) + (e.filename ? ' @' + e.filename + ':' + e.lineno : ''));
    });
    window.addEventListener('unhandledrejection', (e) => {
      window.__liveErrors.push('rejection: ' + String(e.reason && e.reason.message || e.reason));
    });
  })()`)
}

function splitConsoleErrors(consoleErrors, liveErrors) {
  const real = consoleErrors.filter((e) => !/Unable to preventDefault/i.test(String(e.message)))
  const passiveWarnings = consoleErrors.filter((e) => /Unable to preventDefault/i.test(String(e.message)))
  return { real, passiveWarnings, liveErrors: liveErrors || [] }
}

async function residualSnapshot(tag) {
  const outFile = path.join(LOG_DIR, `p7-1-after-${tag}.json`)
  const res = await runPyProbe(U07_PROBE, ['snapshot'], outFile)
  return res.json ? res.json.processes : null
}

function finishApp(app, report, code, info, tempRoot, consoleErrors) {
  report.finishedAt = new Date().toISOString()
  persistSidecar(report)
  console.log('\n=== EDITOR CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) consoleErrors.forEach((e) => console.log('  [console.error]', e.message || e))
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch { /* ignore */ }
  setTimeout(() => app.exit(code), 300)
}

/** 同步落盘 sidecar（关窗前调用，避免被主进程 window-all-closed 自动退出抢先）。 */
function persistSidecar(report) {
  fs.writeFileSync(path.join(LOG_DIR, `p7-2-${report.tag}-sidecar.json`), JSON.stringify(report, null, 2))
}

module.exports = {
  app, BrowserWindow, dialog, screen, desktopCapturer,
  ROOT, PYTHON_ROOT, PYTHON_EXE, MPV_DIR, MEDIA,
  LOG_DIR, SHOT_DIR, U07_PROBE, CHILDREN_PROBE, SCREEN_SHOT,
  sleep, setupIsolation, makeSrtFile, installDialogQueue,
  createReport, makeLogger, record, runPyProbe,
  SNAPSHOT_JS, snap, evalJs, waitFor, clickNav, clickToolbarButton, pickSpeed,
  perfBenchmark, raiseWindow, shoot, attachConsoleErrors, injectErrorHooks,
  splitConsoleErrors, residualSnapshot, finishApp, persistSidecar, clock,
  cdpDebugger, domRect, cdpClickRect
}
