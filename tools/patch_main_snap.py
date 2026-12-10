# @version 4.22.5

from pathlib import Path

p = Path(r'D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\main\index.ts')
s = p.read_text(encoding='utf-8')
start = s.index('/**\n * Windows 贴边')
end = s.index('function createWindow(): void {')
native = '''/**
 * Windows 贴边（对齐原版 Qt `_startSystemMove`）：
 * 无边框窗口由 CSS 自绘拖动时不会进入系统移动循环，因此没有 Aero Snap、
 * 半屏预览与 Win11 吸附毛玻璃。这里用 ReleaseCapture + WM_SYSCOMMAND(SC_MOVE)
 * 把拖动交还给系统，贴边预览、半屏、Win+方向键全部由 Windows 原生处理。
 */
let systemMoveApi: {
  releaseCapture: () => boolean
  sendMessage: (hwnd: number, msg: number, wParam: number, lParam: number) => number
} | null = null

function startNativeSystemMove(win: BrowserWindow): void {
  if (process.platform !== 'win32' || win.isDestroyed()) return
  try {
    if (!systemMoveApi) {
      // koffi 只在 Windows 主进程加载，避免其他平台打包时解析 user32.dll。
      const koffi = require('koffi') as typeof import('koffi')
      const user32 = koffi.load('user32.dll')
      systemMoveApi = {
        releaseCapture: user32.func('bool __stdcall ReleaseCapture()'),
        sendMessage: user32.func(
          'intptr_t __stdcall SendMessageW(intptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)'
        )
      }
    }
    const hwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0))
    systemMoveApi.releaseCapture()
    // WM_SYSCOMMAND = 0x0112, SC_MOVE = 0xF010, HTCAPTION = 2
    systemMoveApi.sendMessage(hwnd, 0x0112, 0xf012, 0)
  } catch (error) {
    console.error('[window] 进入系统拖动失败:', error)
  }
}

'''
p.write_text(s[:start] + native + s[end:], encoding='utf-8')
print('replaced')
