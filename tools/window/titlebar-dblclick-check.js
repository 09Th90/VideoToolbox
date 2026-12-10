// @version 4.22.5

// 标题栏双击最大化验证（Windows）。
//
// 用法：npm run build && npx electron tools/window/titlebar-dblclick-check.js
//
// 背景：应用使用 transparent 窗口，Electron 会摘掉系统默认的标题栏双击最大化路径。
// main/index.ts 通过 hookWindowMessage(WM_NCLBUTTONDBLCLK) 接管：命中 HTCAPTION 时
// 切换最大化 / 还原。本脚本直接向窗口过程投递与真实双击等价的 non-client 消息序列，
// 断言钩子生效、状态与事件都正确。
//
// 说明：不使用 SetCursorPos + mouse_event 做真实点击——全屏游戏等前台窗口可能持有
// 鼠标捕获，合成点击会被其它窗口吞掉，导致测试环境不稳定；命中测试本身未在本轮改动。
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..', '..')
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-win-dblclick-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const koffi = require('koffi')
const user32 = koffi.load('user32.dll')
const getWindowLong = user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hWnd, int nIndex)')
const sendMessage = user32.func('intptr_t __stdcall SendMessageW(intptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)')

const WS_THICKFRAME = 0x00040000
const WM_NCLBUTTONDOWN = 0x00a1
const WM_NCLBUTTONUP = 0x00a2
const WM_NCLBUTTONDBLCLK = 0x00a3
const HTCAPTION = 2
const MAKELPARAM = (x, y) => ((y << 16) | (x & 0xffff)) | 0

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let finished = false
function finish(code, message) {
  if (finished) return
  finished = true
  console.log('\n=== TITLEBAR DOUBLE-CLICK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (message) console.log(message)
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响断言 */
  }
  app.exit(code)
}

// 与真实双击等价的 non-client 消息序列：down -> up -> dblclk -> up。
function sendTitlebarDoubleClick(hwnd) {
  const lParam = MAKELPARAM(400, 24)
  sendMessage(hwnd, WM_NCLBUTTONDOWN, HTCAPTION, lParam)
  sendMessage(hwnd, WM_NCLBUTTONUP, HTCAPTION, lParam)
  sendMessage(hwnd, WM_NCLBUTTONDBLCLK, HTCAPTION, lParam)
  sendMessage(hwnd, WM_NCLBUTTONUP, HTCAPTION, lParam)
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 80 && !win; i++) {
    const candidates = BrowserWindow.getAllWindows()
    win = candidates.find((item) => !item.isDestroyed() && item.getBounds().width > 800) || candidates[0]
    if (!win) await sleep(100)
  }
  if (!win) return finish(2, '主进程未创建窗口')

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(900)

  win.restore()
  win.setContentSize(1180, 729)
  win.center()
  win.show()
  await sleep(400)

  await win.webContents.executeJavaScript(`(() => {
    window.__maxEvents = [];
    if (window.winControls && window.winControls.onMaximizedChange) {
      window.winControls.onMaximizedChange((value) => window.__maxEvents.push(value));
    }
    return true;
  })()`)

  const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0)
  const style = Number(getWindowLong(hwnd, -16))
  if ((style & WS_THICKFRAME) === 0) {
    return finish(3, `窗口样式缺少 WS_THICKFRAME（style=0x${(style >>> 0).toString(16)}）`)
  }

  sendTitlebarDoubleClick(hwnd)
  await sleep(650)
  if (!win.isMaximized()) {
    return finish(4, '标题栏双击消息后未最大化')
  }

  sendTitlebarDoubleClick(hwnd)
  await sleep(650)
  if (win.isMaximized()) {
    return finish(5, '第二次标题栏双击后未还原')
  }

  const events = await win.webContents.executeJavaScript('window.__maxEvents || []')
  if (!events.includes(true) || !events.includes(false)) {
    return finish(6, `渲染层未完整收到最大化事件：${JSON.stringify(events)}`)
  }

  finish(0, `双击最大化 / 还原通过；win:maximized 事件 ${JSON.stringify(events)}`)
})
