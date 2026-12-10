// @version 4.22.5

'use strict'
/**
 * 流水线 UI 现状探针：空态 / 失败态 / 生产状态副本（只读临时数据根）。
 * 运行：electron.exe pipeline_ui_probe.js <mode>
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = 'D:\\Agent Work\\软件开发\\视频工具箱-TypeScript'
const PYTHON_ROOT = 'D:\\Agent Work\\软件开发\\视频工具箱'
const MODE = (process.argv[2] || 'empty').trim()
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), `vt-pipe-ui-${MODE}-`))
const DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
fs.mkdirSync(path.join(DATA_ROOT, 'data'), { recursive: true })

app_setup()
function app_setup() {
  const { app } = require('electron')
  app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
  process.env.VT_DATA_ROOT = DATA_ROOT
  process.env.VT_NO_SYNC = '1'
  process.env.VT_NO_CALIB_SYNC = '1'
  process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'calib_sync')
  process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'calib_remote')
  process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
  process.env.VT_PYTHON_ROOT = MODE === 'failed' ? path.join(TEMP_ROOT, 'no-such-python') : PYTHON_ROOT
  process.env.VT_PYTHON_EXE = path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')
  process.env.PYTHONUTF8 = '1'
  process.env.PYTHONIOENCODING = 'utf-8'
}

const cfg = { pipeline_auto: false, pipeline_workers: 3, pipeline_ai_calib: true }
fs.writeFileSync(path.join(DATA_ROOT, 'data', 'config.json'), JSON.stringify(cfg), 'utf8')

if (MODE === 'prodcopy') {
  const src = path.join(PYTHON_ROOT, 'data', 'pipeline_state.json')
  const state = JSON.parse(fs.readFileSync(src, 'utf8'))
  for (const job of Object.values(state.jobs || {})) {
    job.bootstrap = true
    for (const st of Object.values(job.stages || {})) {
      if (st.state === 'running' || st.state === 'ready') st.state = 'waiting'
    }
  }
  fs.writeFileSync(path.join(DATA_ROOT, 'data', 'pipeline_state.json'), JSON.stringify(state), 'utf8')
}

const { app, BrowserWindow } = require('electron')
require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = { mode: MODE, tempRoot: TEMP_ROOT, startedAt: new Date().toISOString() }
let done = false

function finish(code, extra) {
  if (done) return
  done = true
  Object.assign(out, extra || {})
  out.finishedAt = new Date().toISOString()
  const file = path.join(TEMP_ROOT, 'ui-probe.json')
  fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8')
  console.log('PROBE_RESULT ' + JSON.stringify(out))
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch {}
  setTimeout(() => app.exit(code), 300)
}

process.on('uncaughtException', (e) => finish(2, { error: String(e && e.stack || e) }))
process.on('unhandledRejection', (e) => finish(2, { error: String(e && e.stack || e) }))

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 80 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) return finish(2, { error: 'no window' })
  win.setSize(1360, 900)
  await sleep(600)
  await win.webContents.executeJavaScript(`(() => {
    const nav = Array.from(document.querySelectorAll('.nav-item')).find((n) => n.textContent.trim() === '流水线');
    if (nav) nav.click();
  })()`)
  await sleep(2500)
  if (MODE === 'open') {
    await win.webContents.executeJavaScript(`(() => {
      const btn = Array.from(document.querySelectorAll('#page-pipeline button')).find((b) => (b.textContent || '').includes('打开下载目录'));
      if (btn) btn.click();
    })()`)
    await sleep(800)
  }

  const dom = await win.webContents.executeJavaScript(`(() => {
    const page = document.querySelector('#page-pipeline');
    const cards = Array.from(document.querySelectorAll('#page-pipeline .pp-card')).map((c) => ({
      name: (c.querySelector('.pp-name')?.textContent || '').trim().slice(0, 50),
      status: (c.querySelector('.pp-status')?.textContent || '').trim(),
      progress: (c.querySelector('.pp-progress-pct')?.textContent || '').trim(),
      dotsDone: c.querySelectorAll('.pp-dot.done').length,
      dots: c.querySelectorAll('.pp-dot').length
    }));
    return {
      navCount: document.querySelectorAll('.nav-item').length,
      nav: Array.from(document.querySelectorAll('.nav-item')).map((n) => n.textContent.trim()),
      present: Boolean(page),
      active: Boolean(page && page.classList.contains('active')),
      innerText: page ? page.innerText.slice(0, 1500) : '',
      banners: Array.from(document.querySelectorAll('#page-pipeline .pp-banner')).map((b) => b.textContent.trim()),
      emptyLine: (document.querySelector('#page-pipeline .pp-empty-line')?.textContent || '').trim(),
      emptyTitle: (document.querySelector('#page-pipeline .pp-empty-title')?.textContent || '').trim(),
      cards,
      cardCount: cards.length,
      statusCounts: cards.reduce((a, c) => (a[c.status] = (a[c.status] || 0) + 1, a), {})
    };
  })()`)
  const img = await win.webContents.capturePage()
  const shot = path.join(TEMP_ROOT, `pipeline-${MODE}.png`)
  fs.writeFileSync(shot, img.toPNG())
  finish(0, { dom, shot, bytes: img.toPNG().length })
}).catch((e) => finish(2, { error: String(e && e.stack || e) }))

app.on('window-all-closed', () => app.exit(done ? 0 : 2))
