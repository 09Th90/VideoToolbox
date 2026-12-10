# @version 4.22.5

from pathlib import Path
p = Path(r'D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\src\main\index.ts')
s = p.read_text(encoding='utf-8')
start = s.index('/**\n * Windows 无边框窗口')
end = s.index('function createWindow(): void {')
replacement = '''/**
 * 窗口行为交给 Electron / Windows 原生标题栏：
 * `titleBarStyle: 'hidden'` + `titleBarOverlay` 保留原生最小化/最大化/关闭，
 * 因而自带 Win11 贴靠布局浮层、四边缩放和 Aero Snap；页面只负责自绘内容。
 */

'''
s = s[:start] + replacement + s[end:]
s = s.replace("    // Chromium 在首次显示时会重设窗口过程，必须在 show 之后再接管。\n    if (mainWindow) installNativeWindowProc(mainWindow)\n", '')
p.write_text(s, encoding='utf-8')
print('stripped', len(s))
