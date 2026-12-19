// @version 4.25.0

// 标题栏真实拖动驱动：只在 titlebar-dblclick-check.js --real-drag 时由父进程拉起。
// 做一件事：把光标挪到起点、按下左键、分步拖到终点、松开。窗口几何由父进程断言。
//
// 用法（ELECTRON_RUN_AS_NODE=1 的 Electron 自带 Node）：
//   node tools/window/titlebar-drag-driver.js <fromX> <fromY> <toX> <toY> [steps]
// 坐标是**物理像素**，dip→screen 换算由调用方负责。
const koffi = require('koffi')

const [fromX, fromY, toX, toY, stepsRaw, activateX, activateY] = process.argv.slice(2).map(Number)
if ([fromX, fromY, toX, toY].some((value) => !Number.isFinite(value))) {
  console.error('[drag-driver] 需要 4 个坐标：fromX fromY toX toY')
  process.exit(2)
}
const steps = Number.isFinite(stepsRaw) && stepsRaw > 0 ? Math.round(stepsRaw) : 8

const user32 = koffi.load('user32.dll')
const setCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)')
const mouseEvent = user32.func(
  'void __stdcall mouse_event(uint32_t flags, int32_t dx, int32_t dy, uint32_t data, uintptr_t extra)'
)
const MOUSEEVENTF_LEFTDOWN = 0x0002
const MOUSEEVENTF_LEFTUP = 0x0004

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  // 先点一下空点把窗口激活：本进程不一定在前台，首击会被系统吃掉。
  if (Number.isFinite(activateX) && Number.isFinite(activateY)) {
    setCursorPos(activateX, activateY)
    await sleep(140)
    mouseEvent(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    await sleep(40)
    mouseEvent(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    await sleep(260)
  }
  setCursorPos(fromX, fromY)
  await sleep(160)
  mouseEvent(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
  await sleep(90)
  for (let i = 1; i <= steps; i += 1) {
    setCursorPos(
      Math.round(fromX + ((toX - fromX) * i) / steps),
      Math.round(fromY + ((toY - fromY) * i) / steps)
    )
    await sleep(25)
  }
  await sleep(90)
  mouseEvent(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
  await sleep(200)
  // 松手后把光标还回起点，尽量少打扰真实桌面。
  setCursorPos(fromX, fromY)
  await sleep(60)
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error('[drag-driver]', error && error.message ? error.message : error)
    process.exit(1)
  }
)