// @version 4.26.1

/**
 * A-3 视频库三态截图（隔离 Electron，%TEMP% 夹具，真实 ffmpeg 生成视频）。
 *
 * 落盘 docs/round8/spike-shots/：
 *   a-3-library-success.png  真实扫描成功态（2 张卡片 + 真实缩略图）
 *   a-3-library-empty.png    空目录态
 *   a-3-library-missing.png  目录不存在态
 *
 * sidecar：docs/round8/logs/a-3-library-shots-sidecar.json（路径 / 尺寸 / 字节数）。
 * 运行：npm run build && electron tools/library/electron-library-shots.js
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { app, BrowserWindow } = require('electron')

const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, 'engine')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const FFMPEG = path.join(PYTHON_ROOT, 'tools', 'ffmpeg.exe')
const SHOT_DIR = path.join(ROOT, 'docs', 'round8', 'spike-shots')
const LOG_DIR = path.join(ROOT, 'docs', 'round8', 'logs')
fs.mkdirSync(SHOT_DIR, { recursive: true })
fs.mkdirSync(LOG_DIR, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-lib-shots-'))
const FIX_VID = path.join(TEMP_ROOT, 'videos')
const FIX_EMPTY = path.join(TEMP_ROOT, 'empty')
const FIX_MISSING = path.join(TEMP_ROOT, 'does-not-exist-' + Date.now())

app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'calib_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE
process.env.PYTHONUTF8 = '1'
process.env.PYTHONIOENCODING = 'utf-8'

function makeVideo(file) {
  const result = spawnSync(FFMPEG, [
    '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1.5',
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file
  ], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
  if (result.status !== 0) throw new Error(`ffmpeg 生成夹具失败：${(result.stderr || '').slice(-400)}`)
}

fs.mkdirSync(FIX_VID, { recursive: true })
fs.mkdirSync(FIX_EMPTY, { recursive: true })
makeVideo(path.join(FIX_VID, 'clip-a.mp4'))
makeVideo(path.join(FIX_VID, 'clip-b.mp4'))

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const report = {
  startedAt: new Date().toISOString(),
  fixtures: { videos: FIX_VID, empty: FIX_EMPTY, missing: FIX_MISSING },
  shots: [],
  consoleErrors: [],
  problems: [],
  finishedAt: null
}

let finished = false
let exitCode = 0

function persistSidecar() {
  fs.writeFileSync(path.join(LOG_DIR, 'a-3-library-shots-sidecar.json'), JSON.stringify(report, null, 2))
}

function finish(code, info) {
  if (finished) return
  finished = true
  exitCode = code
  report.finishedAt = new Date().toISOString()
  try { persistSidecar() } catch (error) { console.error('sidecar 落盘失败：' + String(error)) }
  console.log(`\n=== LIBRARY SHOTS ${code === 0 ? 'PASS' : 'FAIL'} exit=${code} ===`)
  if (info) console.log(info)
  try { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch { /* ignore */ }
  app.exit(code)
}

process.on('unhandledRejection', (error) => {
  report.problems.push('unhandledRejection: ' + String(error && error.stack || error))
  finish(2, report.problems[report.problems.length - 1])
})
process.on('uncaughtException', (error) => {
  report.problems.push('uncaughtException: ' + String(error && error.stack || error))
  finish(2, report.problems[report.problems.length - 1])
})

async function evalJs(win, js) { return win.webContents.executeJavaScript(js) }

async function setFolderAndRefresh(win, dir) {
  await evalJs(win, `(() => {
    const input = document.querySelector('#page-library .lb-input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(dir)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = Array.from(document.querySelectorAll('#page-library .lb-btn')).find((b) => /刷新/.test(b.textContent || ''));
    btn.click();
  })()`)
}

async function waitFor(win, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await evalJs(win, `(() => {
      const cards = document.querySelectorAll('.lb-card').length;
      const empty = document.querySelector('.lb-empty');
      const notice = document.querySelector('.lb-notice');
      return { cards, emptyText: empty ? empty.textContent.trim() : null, noticeText: notice ? notice.textContent.trim() : null };
    })()`)
    if (predicate(last)) return last
    await sleep(100)
  }
  throw new Error(`等待超时：${label}（最后状态：${JSON.stringify(last)}）`)
}

async function capture(win, name, state) {
  await sleep(500)
  const image = await win.webContents.capturePage()
  const png = image.toPNG()
  const file = path.join(SHOT_DIR, name)
  fs.writeFileSync(file, png)
  const size = image.getSize()
  report.shots.push({ state, file, width: size.width, height: size.height, bytes: png.length })
  console.log(`shot ${name} ${size.width}x${size.height} ${png.length}B`)
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) { finish(2, '主进程未创建窗口'); return }

  win.setSize(1360, 900)
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) report.consoleErrors.push(String(message))
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    report.consoleErrors.push('render-gone: ' + details.reason)
    finish(2, '渲染进程崩溃：' + details.reason)
  })

  await sleep(600)

  try {
    await evalJs(win, `(() => {
      const nav = Array.from(document.querySelectorAll('.nav-item')).find((n) => n.textContent.trim() === '视频库');
      nav.click();
    })()`)
    await sleep(300)

    // ① 成功态
    await setFolderAndRefresh(win, FIX_VID)
    await waitFor(win, (s) => s.cards === 2, 30000, '扫描出 2 条卡片')
    await sleep(1500)
    await capture(win, 'a-3-library-success.png', 'success')

    // ② 空目录态
    await setFolderAndRefresh(win, FIX_EMPTY)
    await waitFor(win, (s) => /该文件夹下没有找到视频文件/.test(s.emptyText || ''), 15000, '空目录文案')
    await capture(win, 'a-3-library-empty.png', 'empty')

    // ③ 目录不存在态
    await setFolderAndRefresh(win, FIX_MISSING)
    await waitFor(win, (s) => /不存在/.test(s.noticeText || '') || /不存在/.test(s.emptyText || ''), 15000, '目录不存在提示')
    await capture(win, 'a-3-library-missing.png', 'missing')

    if (report.consoleErrors.length) finish(1, 'consoleErrors: ' + JSON.stringify(report.consoleErrors))
    finish(0, JSON.stringify({ shots: report.shots.map((s) => ({ state: s.state, bytes: s.bytes, width: s.width, height: s.height })) }))
  } catch (error) {
    report.problems.push(String(error && error.stack || error))
    finish(2, '截图异常：' + report.problems[report.problems.length - 1])
  }
}).catch((error) => {
  report.problems.push(String(error && error.stack || error))
  finish(2, '未进入 whenReady：' + report.problems[report.problems.length - 1])
})

app.on('window-all-closed', () => app.exit(finished ? exitCode : 2))
process.on('SIGINT', () => app.exit(0))
