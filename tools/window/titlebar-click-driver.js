// @version 4.26.0

// 标题栏真实点击驱动：只在 titlebar-dblclick-check.js --real-dblclick 时由父进程拉起。
// 做一件事：把光标挪到目标点，按指定次数做真实左键点击（默认 1 次 = 激活，2 次 = 双击）。
//
// 为什么不能用 webContents.sendInputEvent 代替：
// 注入事件绕过了 Windows 命中测试，顶边那条原生缩放热区永远测不出来——
// 前几轮「双击 PASS」就是这么假的。真实点击才走 OS → Chromium → DOM 全链路。
//
// 用法（ELECTRON_RUN_AS_NODE=1 的 Electron 自带 Node，或直接 node）：
//   node tools/window/titlebar-click-driver.js <x> <y> [count]
// 坐标是**物理像素**，dip→screen 换算由调用方负责。
const koffi = require('koffi')

const [x, y, countRaw] = process.argv.slice(2).map(Number)
if (!Number.isFinite(x) || !Number.isFinite(y)) {
  console.error('[click-driver] 需要 2 个坐标：x y')
  process.exit(2)
}
const count = Number.isFinite(countRaw) && countRaw > 0 ? Math.round(countRaw) : 1

const user32 = koffi.load('user32.dll')
const setCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)')
const mouseEvent = user32.func(
  'void __stdcall mouse_event(uint32_t flags, int32_t dx, int32_t dy, uint32_t data, uintptr_t extra)'
)
const MOUSEEVENTF_LEFTDOWN = 0x0002
const MOUSEEVENTF_LEFTUP = 0x0004

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  setCursorPos(x, y)
  await sleep(180)
  for (let i = 0; i < count; i += 1) {
    mouseEvent(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
    await sleep(18)
    mouseEvent(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    // 两击之间留 55ms：稳落在系统双击时限内，又足够让 DOM 派完第一轮 click。
    if (i < count - 1) await sleep(55)
  }
  await sleep(120)
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error('[click-driver]', error && error.message ? error.message : error)
    process.exit(1)
  }
)