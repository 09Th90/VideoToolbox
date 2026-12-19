// @version 4.24.0

// 标题栏双击最大化验证（Windows）。
//
// 用法：
//   npx electron tools/window/titlebar-dblclick-check.js                    默认，不动真实鼠标
//   npx electron tools/window/titlebar-dblclick-check.js --real-drag        额外真拖一段（鼠标会动 ~1.5s）
//   npx electron tools/window/titlebar-dblclick-check.js --real-dblclick    额外真双击（客户区 + 顶边最上沿）
//
// 背景：主窗是 transparent + frame:false，Electron 对透明窗口摘掉 WS_MAXIMIZEBOX，
// 系统那条「双击标题栏 → SC_MAXIMIZE」本来就是关的（PR #28207）；顶栏也刻意不用
// `-webkit-app-region: drag`（拖拽区会把指针事件交给系统，双击根本到不了渲染层），
// 双击由渲染层 useTitlebarGesture 走 win:toggle-maximize。
//
// 本脚本用 webContents.sendInputEvent 造**真实 DOM 输入**（mouseMove → 两轮
// mouseDown/mouseUp，第二轮 clickCount=2），由 Chromium 走完整命中与事件链。
// 旧版直接 SendMessage(WM_NCLBUTTONDBLCLK) 绕过了命中测试，才一直是假阳性。
//
// 注意 sendInputEvent 仍然绕过 Windows 的命中测试，测不出「顶边原生缩放热区」：
// 窗口补了 WS_THICKFRAME 之后最上沿 ~4 DIP 归系统管，最大化后双击那里还原是
// 用户的真实动作，必须用 --real-dblclick 走 OS 真实输入才能覆盖。
//
// 拖动分两档：默认只做冒烟（VT_NO_SYSTEM_MOVE=1，12px 位移应发出拖动请求）；
// --real-drag 由子进程用真实 OS 输入压住左键拖 60 DIP，断言窗口跟手——这是唯一能
// 验证主进程 SystemMove 链路的方式，也是人工验收前必跑的一档。
const { app, BrowserWindow, ipcMain, screen } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..', '..')
const REAL_DRAG = process.argv.includes('--real-drag')
const REAL_DBLCLICK = process.argv.includes('--real-dblclick')
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-win-dblclick-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')
// --real-drag 必须让真实移动循环跑起来，否则量不到位移。
if (!REAL_DRAG) process.env.VT_NO_SYSTEM_MOVE = '1'

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

// 只计数，不参与窗口行为：主进程自己的监听照常先跑。
const START_SYSTEM_MOVE = 'win:start-system-move'
let systemMoveRequests = 0
ipcMain.on(START_SYSTEM_MOVE, () => {
  systemMoveRequests += 1
})

const TITLE_X = 500
const TITLE_Y = 24
const RESTORE_SIZE = { width: 1180, height: 729 }
const REAL_DRAG_DIP = 60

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

/** 两轮点击，第二轮 clickCount=2：Chromium 会按真实双击派发 dblclick。 */
function doubleClickTitlebar(win, x, y) {
  const wc = win.webContents
  wc.sendInputEvent({ type: 'mouseMove', x, y })
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 2 })
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 2 })
}

/** 端到端拖动：真实 OS 输入压住左键拖 60 DIP，断言窗口跟着走。返回实际位移。 */
async function verifyRealDrag(win) {
  const bounds = win.getBounds()
  const at = (dx) => screen.dipToScreenPoint({ x: bounds.x + TITLE_X + dx, y: bounds.y + TITLE_Y })
  const activate = at(300) // 空点激活：本进程可能不在前台，首击会被系统吃掉
  const from = at(0)
  const to = at(REAL_DRAG_DIP)
  const driver = path.join(__dirname, 'titlebar-drag-driver.js')
  systemMoveRequests = 0
  console.log(
    `[real-drag] window=${JSON.stringify(bounds)} scale=${screen.getDisplayMatching(bounds).scaleFactor} ` +
      `focused=${win.isFocused()} activate=${JSON.stringify(activate)} from=${JSON.stringify(from)} to=${JSON.stringify(to)}`
  )
  const child = spawn(
    process.execPath,
    [
      driver,
      String(from.x),
      String(from.y),
      String(to.x),
      String(to.y),
      '8',
      String(activate.x),
      String(activate.y)
    ],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' }
  )
  await new Promise((resolve) => child.once('exit', resolve))
  await sleep(400)
  const after = win.getBounds()
  console.log(
    `[real-drag] after focused=${win.isFocused()} systemMoveRequests=${systemMoveRequests} ` +
      `after=${JSON.stringify(after)}`
  )
  return { dx: after.x - bounds.x, dy: after.y - bounds.y, before: bounds, after }
}

function near(a, b, tolerance) {
  return Math.abs(a - b) <= tolerance
}

/** 真实 OS 点击：先单击激活窗口，再双击。坐标是窗口内 DIP 偏移。 */
async function realDoubleClick(win, dipX, dipY) {
  const bounds = win.getBounds()
  const point = screen.dipToScreenPoint({ x: bounds.x + dipX, y: bounds.y + dipY })
  const driver = path.join(__dirname, 'titlebar-click-driver.js')
  const run = (count) =>
    new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [driver, String(point.x), String(point.y), String(count)],
        { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' }
      )
      child.once('exit', resolve)
    })
  await run(1)
  await sleep(240)
  await run(2)
  await sleep(900)
}

/**
 * 真实输入档：sendInputEvent 绕过 Windows 命中测试，顶边那条原生缩放热区只有这里测得到。
 * 两个断言：客户区双击能最大化；**最大化后双击最上沿能还原**（这正是用户点的地方）。
 */
async function verifyRealDoubleClick(win) {
  win.setAlwaysOnTop(true)
  win.moveTop()
  win.focus()
  await sleep(300)
  if (win.isMaximized()) win.unmaximize()
  win.center()
  await sleep(300)
  console.log(
    `[real-dblclick] window=${JSON.stringify(win.getBounds())} scale=${screen.getDisplayMatching(win.getBounds()).scaleFactor}`
  )

  await realDoubleClick(win, 600, 26)
  if (!win.isMaximized()) {
    win.setAlwaysOnTop(false)
    return { code: 14, message: '真实双击面包屑后窗口未最大化' }
  }

  await realDoubleClick(win, 600, 2)
  if (win.isMaximized()) {
    win.setAlwaysOnTop(false)
    return { code: 15, message: '最大化后真实双击窗口最上沿没有还原（顶边缩放热区吃掉了双击）' }
  }
  if (!win.isResizable()) {
    win.setAlwaysOnTop(false)
    return { code: 16, message: '还原后窗口仍是 setResizable(false)，四边缩放会失效' }
  }

  win.setAlwaysOnTop(false)
  console.log(`[real-dblclick] 通过，还原后 bounds=${JSON.stringify(win.getBounds())}`)
  return null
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
  win.setContentSize(RESTORE_SIZE.width, RESTORE_SIZE.height)
  win.center()
  win.show()
  win.focus()
  win.webContents.focus()
  await sleep(500)

  if (win.isMaximized()) return finish(3, '还原后窗口仍处于最大化')

  // 守卫：顶栏一旦重新变成拖拽区，双击会被系统吃掉且没有任何报错，必须显式钉死。
  const dragRegion = await win.webContents.executeJavaScript(`(() => {
    const bar = document.querySelector('.shell-top');
    if (!bar) return 'missing';
    const style = getComputedStyle(bar);
    return style.getPropertyValue('-webkit-app-region') || style.getPropertyValue('app-region') || '';
  })()`)
  if (String(dragRegion).trim() === 'drag') {
    return finish(4, '顶栏仍是 -webkit-app-region: drag：双击会被系统接管，渲染层收不到')
  }
  if (String(dragRegion).trim() === 'missing') return finish(4, '页面里找不到 .shell-top')

  const restoredBounds = win.getBounds()

  await win.webContents.executeJavaScript(`(() => {
    window.__maxEvents = [];
    window.winControls.onMaximizedChange((value) => window.__maxEvents.push(value));
    return true;
  })()`)

  let dragSummary = '拖动阈值 1 次'
  if (REAL_DRAG) {
    // 先跑拖动：此时窗口还是干净的初始状态，没有被最大化 / 还原的过渡态干扰。
    win.setAlwaysOnTop(true)
    win.moveTop()
    win.focus()
    await sleep(300)
    const moved = await verifyRealDrag(win)
    win.setAlwaysOnTop(false)
    if (!near(moved.dx, REAL_DRAG_DIP, 16) || Math.abs(moved.dy) > 16) {
      return finish(
        10,
        `真实拖动后窗口位移 dx=${moved.dx} dy=${moved.dy}，期望 ≈${REAL_DRAG_DIP}/0；` +
          `before=${JSON.stringify(moved.before)} after=${JSON.stringify(moved.after)}`
      )
    }
    if (moved.dx < REAL_DRAG_DIP / 2) {
      return finish(10, `真实拖动只走了 ${moved.dx}px，窗口没有真正跟手`)
    }
    dragSummary = `真实拖动位移 ${moved.dx}px`
    // 拖完窗口位置变了，重新居中，后面的双击用例仍在同一坐标系下跑。
    win.center()
    await sleep(300)
  } else {
    // 轻量冒烟：12px 位移应发出拖动请求。4px 严格阈值由 --real-drag 的实际位移覆盖，
    // 这里不断言「2px 不发」——真实鼠标同时动一下就会污染计数。
    systemMoveRequests = 0
    const dragX = TITLE_X + 20
    win.webContents.sendInputEvent({ type: 'mouseDown', x: dragX, y: TITLE_Y, button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseMove', x: dragX + 12, y: TITLE_Y })
    await sleep(250)
    const requests = systemMoveRequests
    win.webContents.sendInputEvent({ type: 'mouseUp', x: dragX + 12, y: TITLE_Y, button: 'left', clickCount: 1 })
    await sleep(150)
    if (requests < 1) {
      return finish(11, '12px 位移没有触发 win:start-system-move，拖动链路断了')
    }
    dragSummary = '拖动请求已触发'
  }

  doubleClickTitlebar(win, TITLE_X, TITLE_Y)
  await sleep(700)
  if (!win.isMaximized()) return finish(5, '顶栏真实双击后窗口未最大化')

  const workArea = screen.getDisplayMatching(win.getBounds()).workArea
  const maximizedBounds = win.getBounds()
  // 最大化窗口的 GetWindowRect 会比工作区大出不可见的缩放边框，留 16px / 32px 余量。
  const fitsWorkArea =
    near(maximizedBounds.x, workArea.x, 16) &&
    near(maximizedBounds.y, workArea.y, 16) &&
    near(maximizedBounds.width, workArea.width, 32) &&
    near(maximizedBounds.height, workArea.height, 32)
  if (!fitsWorkArea) {
    return finish(
      6,
      `最大化后没有铺满工作区：bounds=${JSON.stringify(maximizedBounds)} workArea=${JSON.stringify(workArea)}`
    )
  }

  doubleClickTitlebar(win, TITLE_X, TITLE_Y)
  await sleep(700)
  if (win.isMaximized()) return finish(7, '第二次顶栏双击后未还原')

  const restoredAgain = win.getBounds()
  if (!near(restoredAgain.width, restoredBounds.width, 2) || !near(restoredAgain.height, restoredBounds.height, 2)) {
    return finish(
      8,
      `还原尺寸不对：${JSON.stringify(restoredAgain)}，期望 ${JSON.stringify(restoredBounds)}`
    )
  }

  const events = await win.webContents.executeJavaScript('window.__maxEvents || []')
  if (!events.includes(true) || !events.includes(false)) {
    return finish(9, `渲染层未完整收到最大化事件：${JSON.stringify(events)}`)
  }

  let realSummary = '真实双击未启用'
  if (REAL_DBLCLICK) {
    const failure = await verifyRealDoubleClick(win)
    if (failure) return finish(failure.code, failure.message)
    realSummary = '真实双击（客户区最大化 + 顶边还原）通过'
  }

  // 顶栏按钮不吃双击：双击「回到首页」应只触发按钮自己，不能顺带最大化。
  const home = await win.webContents.executeJavaScript(`(() => {
    const el = document.querySelector('.nav-home');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  })()`)
  if (home) {
    doubleClickTitlebar(win, home.x, home.y)
    await sleep(400)
    if (win.isMaximized()) return finish(13, '双击顶栏按钮也触发了最大化')
  }

  if (win.isMaximized()) return finish(12, '拖动后误触发了最大化')

  finish(
    0,
    `双击最大化 / 还原通过；顶栏 app-region=${String(dragRegion).trim() || '(空)'}；` +
      `maximized bounds ${JSON.stringify(maximizedBounds)} ⊆ workArea ` +
      `${JSON.stringify(workArea)}；win:maximized 事件 ${JSON.stringify(events)}；${dragSummary}；${realSummary}。`
  )
})