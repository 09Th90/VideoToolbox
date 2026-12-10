# @version 4.22.5

from pathlib import Path
p = Path(r'D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\main\index.ts')
s = p.read_text(encoding='utf-8')
anchor = 'function createWindow(): void {'
helper = '''/**
 * 透明窗口会被 Electron 去掉 WS_THICKFRAME，导致四边不能缩放、也不参与 Aero Snap。
 * 这里只补窗口样式位，不接管窗口过程，避免原生消息回调带来的稳定性问题。
 */
function enableThickFrame(win: BrowserWindow): void {
  if (process.platform !== 'win32' || win.isDestroyed()) return
  try {
    const koffi = require('koffi') as typeof import('koffi')
    const user32 = koffi.load('user32.dll')
    const getWindowLong = user32.func(
      'intptr_t __stdcall GetWindowLongPtrW(intptr_t hWnd, int nIndex)'
    )
    const setWindowLong = user32.func(
      'intptr_t __stdcall SetWindowLongPtrW(intptr_t hWnd, int nIndex, intptr_t value)'
    )
    const setWindowPos = user32.func(
      'bool __stdcall SetWindowPos(intptr_t hWnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'
    )
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0)
    const WS_THICKFRAME = 0x00040000
    const style = Number(getWindowLong(hwnd, -16))
    if ((style & WS_THICKFRAME) === 0) {
      setWindowLong(hwnd, -16, style | WS_THICKFRAME)
      // SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_FRAMECHANGED
      setWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0027)
    }

    // 去掉 Win11 给厚边框画的 1px DWM 外框，保持自绘界面像素干净。
    const dwmapi = koffi.load('dwmapi.dll')
    const setDwmAttribute = dwmapi.func(
      'int __stdcall DwmSetWindowAttribute(intptr_t hWnd, uint32_t attribute, uint32_t *value, uint32_t size)'
    )
    setDwmAttribute(hwnd, 34, [0xfffffffe], 4) // DWMWA_BORDER_COLOR = NONE
  } catch (error) {
    console.warn('[window] 补厚边框失败:', error)
  }
}

'''
s = s.replace(anchor, helper + anchor, 1)
s = s.replace('  const devUrl = process.env[\'ELECTRON_RENDERER_URL\']', "  enableThickFrame(mainWindow)\n\n  const devUrl = process.env['ELECTRON_RENDERER_URL']", 1)
p.write_text(s, encoding='utf-8')
print('done')
