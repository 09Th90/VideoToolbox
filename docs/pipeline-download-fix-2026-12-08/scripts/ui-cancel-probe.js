// @version 4.22.5

'use strict'
/**
 * UI 取消链路探针（2026-12-08）：添加链接 → running 出「停止」→ 点击 → failed「用户已取消」。
 * 慢假阶段 VT_FAKE_STAGE_DELAY=25，全程临时数据根，不碰生产。
 * 运行：node_modules\.bin\electron.cmd docs\pipeline-download-fix-2026-12-08\scripts\ui-cancel-probe.js
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = 'D:\\Agent Work\\软件开发\\视频工具箱-TypeScript'
const PYTHON_ROOT = 'D:\\Agent Work\\软件开发\\视频工具箱'
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ui-cancel-'))
const DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
fs.mkdirSync(path.join(DATA_ROOT, 'data'), { recursive: true })

const { app, BrowserWindow } = require('electron')
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = DATA_ROOT
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'calib_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')
process.env.VT_FAKE_STAGE_DELAY = '25'
process.env.PYTHONUTF8 = '1'
process.env.PYTHONIOENCODING = 'utf-8'

const cfg = { pipeline_auto: true, pipeline_workers: 2, pipeline_ai_calib: true }
fs.writeFileSync(path.join(DATA_ROOT, 'data', 'config.json'), JSON.stringify(cfg), 'utf8')

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = { mode: 'cancel', tempRoot: TEMP_ROOT, startedAt: new Date().toISOString() }
let done = false

function finish(code, extra) {
  if (done) return
  done = true
  Object.assign(out, extra || {})
  out.finishedAt = new Date().toISOString()
  fs.writeFileSync(path.join(TEMP_ROOT, 'ui-cancel-probe.json'), JSON.stringify(out, null, 2), 'utf8')
  console.log('PROBE_RESULT ' + JSON.stringify(out))
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch {}
  setTimeout(() => app.exit(code), 300)
}
process.on('uncaughtException', (e) => finish(2, { error: String((e && e.stack) || e) }))
process.on('unhandledRejection', (e) => finish(2, { error: String((e && e.stack) || e) }))

const snapCards = `(() => Array.from(document.querySelectorAll('#page-pipeline .pp-card')).map((c) => ({
  name: (c.querySelector('.pp-name')?.textContent || '').trim().slice(0, 60),
  status: (c.querySelector('.pp-status')?.textContent || '').trim(),
  hasStop: Boolean(Array.from(c.querySelectorAll('button')).find((b) => (b.textContent || '').includes('停止'))),
  error: (c.querySelector('.pp-card-error')?.textContent || '').trim()
})))()`

async function waitFor(win, jsExpr, timeoutMs) {
  const t0 = Date.now()
  for (;;) {
    const v = await win.webContents.executeJavaScript(jsExpr)
    if (v) return v
    if (Date.now() - t0 > timeoutMs) return null
    await sleep(400)
  }
}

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
  await sleep(1500)

  // 填链接 + 添加任务
  await win.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#page-pipeline .pp-link-input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'https://example.com/ui-cancel-demo');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = Array.from(document.querySelectorAll('#page-pipeline button')).find((b) => (b.textContent || '').includes('添加任务'));
    btn.click();
  })()`)

  const running = await waitFor(win, `(() => {
    const cards = ${snapCards};
    const c = cards.find((x) => x.hasStop);
    return c || null;
  })()`, 15000)
  out.runningCard = running
  if (!running) return finish(2, { error: 'running 卡未出现停止按钮', cards: await win.webContents.executeJavaScript(snapCards) })
  const imgRun = await win.webContents.capturePage()
  fs.writeFileSync(path.join(TEMP_ROOT, 'ui-cancel-running.png'), imgRun.toPNG())

  // 点停止
  await win.webContents.executeJavaScript(`(() => {
    const btn = Array.from(document.querySelectorAll('#page-pipeline button')).find((b) => (b.textContent || '').includes('停止'));
    if (btn) btn.click();
  })()`)
  const failed = await waitFor(win, `(() => {
    const cards = ${snapCards};
    const c = cards.find((x) => /失败/.test(x.status) && /用户已取消/.test(x.error));
    return c || null;
  })()`, 15000)
  out.failedCard = failed
  await sleep(600)
  const imgFail = await win.webContents.capturePage()
  fs.writeFileSync(path.join(TEMP_ROOT, 'ui-cancel-failed.png'), imgFail.toPNG())
  out.cards = await win.webContents.executeJavaScript(snapCards)
  out.pass = Boolean(running && failed)
  finish(out.pass ? 0 : 2, { shotRunning: path.join(TEMP_ROOT, 'ui-cancel-running.png'), shotFailed: path.join(TEMP_ROOT, 'ui-cancel-failed.png') })
}).catch((e) => finish(2, { error: String((e && e.stack) || e) }))

app.on('window-all-closed', () => app.exit(done ? 0 : 2))