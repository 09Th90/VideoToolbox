
// 播放器子窗口可见性已改由 daemon 侧 rect 收口（w/h ≤ 0 → SWP_HIDEWINDOW），
// 宿主不再依赖 CSS 黑底遮挡：子窗口永远绘制在 Chromium 合成层之上。
import path from 'node:path'
import { app, BrowserWindow, crashReporter, ipcMain, Menu, screen, shell } from 'electron'
import { WINDOW_EVENT_CHANNELS, WINDOW_SEND_CHANNELS } from '../shared/window-contract'
import {
  PLAYER_EVENT_CHANNELS,
  PLAYER_SEND_CHANNELS,
  physicalRectOf,
  type PlayerDropPayload
} from '../shared/player-contract'
import { PIPELINE_EVENT_CHANNELS, type PipelineEventChannel } from '../shared/pipeline-contract'
import {
  PIPELINE_LOG_SYNC_REQUEST,
  createPipelineLogHistory
} from '../shared/pipeline-log-history'
import { LIVE_EVENT_CHANNELS, OVERLAY_EVENT_CHANNELS } from '../shared/live-contract'
import type {
  LiveCuesEvent,
  LiveLogEvent,
  LiveStateEvent,
  OverlayState
} from '../shared/contracts/live'
import type {
  PipelineLogEvent,
  PipelineStateEvent
} from '../shared/contracts/pipeline'
import { registerIpc } from './ipc'
import { registerPluginIpc } from './ipc/plugin-plane'
import { registerPluginProtocol, registerPluginScheme } from './plugins/protocol'
import { PluginManager } from './services/plugin-manager'
import { stopAgentHost } from './agent'
import { stopAllHarness } from './harness'
import { runCalibSettingsMigration } from './services/calib-migration'
import { syncAiToEngine } from './services/ai-engine-sync'
import { readSettingsStore } from './services/settings-store'
import { configurePythonRuntimeFromApp } from './services/python-runtime'
import { resolveDependencyPaths } from './services/dependency-resolver'
import { probeDependencies, summarizeDependencyReport } from './services/dependency-probe'
import { pushAllOnQuit } from './services/sync-runtime'
import { verifyCalibRuntime } from './services/calib-runtime'
import { configurePlayerDaemon, getPlayerDaemon, terminatePlayerDaemon } from './services/player-daemon'
import { presetsDir as fontPresetsDir } from './services/font-presets'
import {
  configurePipelineDaemon,
  getPipelineDaemon,
  terminatePipelineDaemon
} from './services/pipeline-daemon'
import {
  configureLiveDaemon,
  getLiveDaemon,
  terminateLiveDaemon
} from './services/live-daemon'
import {
  configureLiveOverlay,
  getLiveOverlay,
  terminateLiveOverlay
} from './services/live-overlay'
import { attachEditContextMenu } from './services/edit-context-menu'
import { sendToWindow } from './services/window-send'
import { cancelAllDownloads, cleanupMediaJobDirs } from './ipc/features/download'
import { cancelAllTranslations } from './ipc/features/translate'
import { emitToFocusedPlayer, log } from './ipc/runtime'
import { installSafeConsole } from './safe-console'
import { applyPortablePaths, programRoot, resolvePluginsDir, type PortablePaths } from './services/portable-paths'
import { recordRendererCrash, resolveGpuMode } from './services/gpu-recovery'
import { cleanupTempResidue } from './services/temp-cleanup'
import { createQuitCleanup } from './services/quit-cleanup'
import { disposeHermesRunners } from './services/hermes-lifecycle'
import {
  cancelPipelineCalibJobs,
  handlePipelineCalibCall,
  setPipelineCalibLogSink
} from './services/calib-job-ipc'
import {
  handlePipelineAiCall,
  resolveSettingsAiRuntime,
  type SettingsAiRuntime
} from './services/settings-ai-chat'

// 必须在任何 console.* 之前装上：控制台 / 管道断开后写日志会抛 EPIPE 并弹主进程崩溃窗。
installSafeConsole()

// 自定义协议必须在 app ready 之前注册 privileges。
registerPluginScheme()

// 运行期路径收口：userData / sessionData / temp 全部落程序目录，必须在
// app ready 与首个 session 之前完成。失败时保留 Electron 默认路径继续启动。
let portablePaths: PortablePaths | null = null
try {
  portablePaths = applyPortablePaths(app)
  console.info('[paths] 用户数据目录：', portablePaths.userData)
  if (portablePaths.migrated.length > 0) {
    console.info('[paths] 已从旧目录迁移：', portablePaths.migrated.join('、'))
  }
} catch (error) {
  console.warn('[paths] 迁移用户数据失败，回退系统默认路径：', (error as Error).message)
}

let mainWindow: BrowserWindow | null = null
let pluginManager: PluginManager | null = null

const userDataDir = portablePaths?.userData ?? app.getPath('userData')

// 显卡驱动异常（虚拟显示器 / 远程桌面掉设备 / 崩溃循环）时的兜底：
// - VT_DISABLE_GPU=1 强制关闭硬件加速；
// - VT_FORCE_GPU=1 强制开启（覆盖自动降级）；
// - 10 分钟内渲染进程非正常退出 ≥2 次 → 下次启动自动关闭硬件加速（gpu-recovery.json）。
// 必须在 app ready 之前调用，默认路径不变。
try {
  const gpuMode = resolveGpuMode(userDataDir)
  if (gpuMode.disableHardwareAcceleration) {
    app.disableHardwareAcceleration()
    if (gpuMode.reason === 'env') {
      console.warn('[gpu] 已按 VT_DISABLE_GPU=1 关闭硬件加速')
    } else {
      console.warn('[gpu] 检测到渲染进程反复崩溃，已自动关闭硬件加速（软件渲染兜底）')
    }
  } else if (gpuMode.reason === 'force-gpu') {
    console.info('[gpu] 已按 VT_FORCE_GPU=1 强制开启硬件加速，忽略自动降级状态')
  }
} catch (error) {
  console.warn('[gpu] 解析硬件加速策略失败，按默认（开启）继续：', (error as Error).message)
}

// 渲染进程 / GPU 等子进程原生崩溃时把 minidump 落到已收口的 <userData>/crashDumps，
// 不联网上传。必须在创建窗口之前启动，之后创建的子进程才会被 Crashpad 监控。
try {
  crashReporter.start({ uploadToServer: false, compress: false })
} catch (error) {
  console.warn('[crash] 启动崩溃转储失败：', (error as Error).message)
}

// GPU / utility 子进程异常退出只记录、不打断主流程：
// 用来区分「页面 JS 问题」与「显卡驱动掉设备」——后者通常先表现为 gpu-process 反复退出。
app.on('child-process-gone', (_event, details) => {
  if (details.reason === 'clean-exit') return
  console.warn(
    `[app] 子进程退出：type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`
  )
})

/** 主窗口原生 HWND（十进制字符串）；窗口未创建 / 已销毁返回 null。 */
function parentHwndProvider(): string | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  try {
    return mainWindow.getNativeWindowHandle().readBigUInt64LE(0).toString()
  } catch {
    return null
  }
}

/**
 * 窗口行为：自绘标题栏 + Windows 原生厚边框。
 * `frame: false` 保留原版视觉，`enableThickFrame` 把 WS_THICKFRAME 补回去，
 * 之后 Aero Snap、贴边毛玻璃预览、四边缩放都回到系统处理。
 */

/** user32 的窗口级原语：koffi / user32 只 load 一次，拖动与厚边框补丁共用。 */
type Win32ShellApi = {
  releaseCapture: () => boolean
  postMessage: (hwnd: bigint, message: number, wParam: number, lParam: number) => boolean
  getKeyState: (key: number) => number
  getWindowLong: (hwnd: bigint, index: number) => number | bigint
  setWindowLong: (hwnd: bigint, index: number, value: number | bigint) => number | bigint
  setWindowPos: (
    hwnd: bigint,
    after: number | bigint,
    x: number,
    y: number,
    cx: number,
    cy: number,
    flags: number
  ) => boolean
}

type Win32DwmApi = {
  setBorderColor: (hwnd: bigint) => number
}

let koffiModule: typeof import('koffi') | null = null
let win32ShellApi: Win32ShellApi | null = null
let win32DwmApi: Win32DwmApi | null = null

function loadKoffi(): typeof import('koffi') {
  if (!koffiModule) koffiModule = require('koffi') as typeof import('koffi')
  return koffiModule
}

function win32Shell(): Win32ShellApi {
  if (!win32ShellApi) {
    const user32 = loadKoffi().load('user32.dll')
    win32ShellApi = {
      releaseCapture: user32.func('bool __stdcall ReleaseCapture()'),
      postMessage: user32.func(
        'bool __stdcall PostMessageW(intptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)'
      ),
      getKeyState: user32.func('short __stdcall GetKeyState(int nVirtKey)'),
      getWindowLong: user32.func(
        'intptr_t __stdcall GetWindowLongPtrW(intptr_t hWnd, int nIndex)'
      ),
      setWindowLong: user32.func(
        'intptr_t __stdcall SetWindowLongPtrW(intptr_t hWnd, int nIndex, intptr_t value)'
      ),
      setWindowPos: user32.func(
        'bool __stdcall SetWindowPos(intptr_t hWnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'
      )
    }
  }
  return win32ShellApi
}

function win32Dwm(): Win32DwmApi {
  if (!win32DwmApi) {
    const dwmapi = loadKoffi().load('dwmapi.dll')
    const setDwmAttribute = dwmapi.func(
      'int __stdcall DwmSetWindowAttribute(intptr_t hWnd, uint32_t attribute, uint32_t *value, uint32_t size)'
    )
    win32DwmApi = {
      setBorderColor: (hwnd) => setDwmAttribute(hwnd, 34, [0xfffffffe], 4) // DWMWA_BORDER_COLOR = NONE
    }
  }
  return win32DwmApi
}

/**
 * 透明窗口会被 Electron 去掉 WS_THICKFRAME，导致四边不能缩放、也不参与 Aero Snap。
 * 这里只补窗口样式位，不接管窗口过程，避免原生消息回调带来的稳定性问题。
 */
function enableThickFrame(win: BrowserWindow): void {
  if (process.platform !== 'win32' || win.isDestroyed()) return
  try {
    const api = win32Shell()
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0)
    const WS_THICKFRAME = 0x00040000
    // Electron 对 transparent 窗口会主动摘掉 WS_MAXIMIZEBOX（官方限制：透明窗口不能用
    // 系统菜单 / 双击标题栏最大化，见 PR #28207），系统那条路本来就关着。
    // 因此这里只补 WS_THICKFRAME 恢复四边缩放 / Aero Snap；最大化切换走渲染层双击
    // → win:toggle-maximize → Electron API（见 beginSystemMove 上方说明）。
    const style = Number(api.getWindowLong(hwnd, -16))
    if ((style & WS_THICKFRAME) === 0) {
      api.setWindowLong(hwnd, -16, style | WS_THICKFRAME)
      // SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_FRAMECHANGED
      api.setWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0027)
    }

    // 去掉 Win11 给厚边框画的 1px DWM 外框，保持自绘界面像素干净。
    win32Dwm().setBorderColor(hwnd)
  } catch (error) {
    console.warn('[window] 补厚边框失败:', error)
  }
}

/**
 * 让窗口进入系统移动循环：拖动、贴边预览、拖到屏幕顶边最大化都由 Windows 处理。
 *
 * 顶栏在渲染层是普通 DOM（拖拽区会吞掉指针事件，双击就没法做了），所以按下并
 * 位移超过阈值后由渲染层发 win:start-system-move，这里补一条等价的系统命令：
 * 先 ReleaseCapture 把鼠标从渲染层收回，再发 WM_SYSCOMMAND + SC_MOVE|HTCAPTION。
 *
 * 不用 WM_NCLBUTTONDOWN + HTCAPTION：实测这个 Chromium 窗口收到后不进移动循环
 * （见 tools/window/titlebar-dblclick-check.js --real-drag），SC_MOVE 才真的拖动。
 * 使用异步 PostMessageW + 下一拍事件循环投递，避免在 koffi FFI / Mojo IPC 栈上
 * 同步 SendMessageW 重入 Chromium Win32 窗口过程与模态拖动循环触发 STATUS_BREAKPOINT (0x80000003)。
 *
 * 左键已松开时直接跳过：SC_MOVE 在无按键时会进键盘移动模式，窗口会黏在光标上。
 * VT_NO_SYSTEM_MOVE=1 只做聚焦不发消息，给自动化测试用（移动循环会卡住脚本线程）。
 */
/**
 * 拖动前还原：最大化或铺满工作区时，先恢复到原尺寸并把标题栏锚定在光标下方，
 * 避免无边框透明窗在 `setResizable(false)` 期间调用 SC_MOVE 无法触发系统拖动还原。
 * 返回 true 表示执行了 unmaximize/还原，调用方需让出一拍事件循环再进 SC_MOVE，
 * 防止同步重入 Chromium Win32 窗口过程触发 STATUS_BREAKPOINT (0x80000003)。
 */
function restoreWindowForDrag(win: BrowserWindow): boolean {
  const isMax = win.isMaximized()
  const current = win.getBounds()
  const workArea = screen.getDisplayMatching(current).workArea
  const coversWorkArea =
    !isMax &&
    current.width >= workArea.width - 8 &&
    current.height >= workArea.height - 8
  if (!isMax && !coversWorkArea) return false

  const cursor = screen.getCursorScreenPoint()
  const ratioX = Math.max(
    0.1,
    Math.min(0.9, (cursor.x - current.x) / Math.max(1, current.width))
  )

  if (isMax) {
    if (!win.isResizable()) win.setResizable(true)
    win.unmaximize()
  }

  const applyAnchoredBounds = (): void => {
    if (win.isDestroyed()) return
    const nowCursor = screen.getCursorScreenPoint()
    const restored = isMax
      ? win.getBounds()
      : {
          width: Math.min(MAIN_WINDOW_WIDTH, workArea.width),
          height: Math.min(MAIN_WINDOW_HEIGHT, workArea.height)
        }
    const width = Math.min(restored.width, workArea.width)
    const height = Math.min(restored.height, workArea.height)
    const x = Math.round(
      Math.max(
        workArea.x,
        Math.min(nowCursor.x - width * ratioX, workArea.x + workArea.width - width)
      )
    )
    const y = Math.round(
      Math.max(
        workArea.y,
        Math.min(nowCursor.y - 24, workArea.y + workArea.height - height)
      )
    )
    win.setBounds({ x, y, width, height })
  }

  if (isMax) {
    setTimeout(applyAnchoredBounds, 16)
  } else {
    applyAnchoredBounds()
  }
  return true
}

function beginSystemMove(win: BrowserWindow): void {
  if (process.platform !== 'win32' || win.isDestroyed()) return
  if (process.env['VT_NO_SYSTEM_MOVE'] === '1') return
  try {
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0)
    const api = win32Shell()
    if (api.getKeyState(0x01 /* VK_LBUTTON */) >= 0) return
    const didRestore = restoreWindowForDrag(win)
    const startMoveLoop = (): void => {
      if (win.isDestroyed()) return
      try {
        const innerApi = win32Shell()
        if (innerApi.getKeyState(0x01 /* VK_LBUTTON */) >= 0) return
        innerApi.releaseCapture()
        innerApi.postMessage(hwnd, 0x0112 /* WM_SYSCOMMAND */, 0xf012 /* SC_MOVE | HTCAPTION */, 0)
      } catch (error) {
        console.warn('[window] 发起系统拖动失败:', error)
      }
    }
    // 始终让出事件循环，避免在 ipcMain.on / maximize 还原回调栈内重入 Win32 窗口过程。
    setTimeout(startMoveLoop, didRestore ? 32 : 0)
  } catch (error) {
    console.warn('[window] 发起系统拖动失败:', error)
  }
}

/** 主窗基线尺寸：首屏与「还原」都回到这里，保证双击在满屏状态下也有可见变化。 */
const MAIN_WINDOW_WIDTH = 1180
const MAIN_WINDOW_HEIGHT = 729

/**
 * 双击标题栏 = 最大化 / 还原。
 *
 * 两条入口共用这里：渲染层 dblclick（客户区）与窗口按钮的 win:toggle-maximize。
 * 额外兜一层：透明无边框窗被用户拖到铺满工作区时 `isMaximized()` 仍是 false，
 * 直接 `maximize()` 画面完全没变化，看起来就像「双击没反应」；这种满屏态先还原成基线尺寸。
 */
function toggleMaximizeWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  if (win.isMaximized()) {
    win.unmaximize()
    return
  }
  const bounds = win.getBounds()
  const workArea = screen.getDisplayMatching(bounds).workArea
  const coversWorkArea =
    bounds.width >= workArea.width - 8 && bounds.height >= workArea.height - 8
  if (coversWorkArea) {
    win.setBounds({
      x: Math.round(workArea.x + (workArea.width - MAIN_WINDOW_WIDTH) / 2),
      y: Math.round(workArea.y + (workArea.height - MAIN_WINDOW_HEIGHT) / 2),
      width: Math.min(MAIN_WINDOW_WIDTH, workArea.width),
      height: Math.min(MAIN_WINDOW_HEIGHT, workArea.height)
    })
    return
  }
  win.maximize()
}

/**
 * 最大化期间关掉「可缩放」。
 *
 * 原因（实测定论，见 tools/window/titlebar-dblclick-check.js --real-dblclick）：
 * 补过 WS_THICKFRAME 之后，窗口顶上 ~4 DIP 是原生缩放热区（命中测试 HTTOP），
 * 这一条的指针事件归系统管，渲染层收不到 dblclick——而「双击顶部还原」最容易点在最上沿
 * （最大化后就是屏幕顶边）。Chromium 命中测试看的是 resizable 标志而不是窗口样式位，
 * 所以最大化时 setResizable(false) 就能把这条热区收掉，双击回到客户区；还原时再开回来。
 */
function syncResizableWithMaximized(win: BrowserWindow): void {
  setTimeout(() => {
    if (win.isDestroyed()) return
    const shouldBeResizable = !win.isMaximized()
    if (win.isResizable() !== shouldBeResizable) {
      win.setResizable(shouldBeResizable)
    }
  }, 0)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: MAIN_WINDOW_WIDTH,
    height: MAIN_WINDOW_HEIGHT,
    minWidth: 640,
    minHeight: 400,
    frame: false,
    resizable: true,
    // ADR-0003 §10.2：主窗口透明是播放器子窗口方案的横切生产变更——
    // 不透明 HTML 像素压住 mpv 子窗口、透明像素透出视频；删除 backgroundColor。
    // 所有页面必须自绘不透明背景（body + content-host + 页面级显式背景）。
    transparent: true,
    title: '视频工具箱',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })

  // 窗口标题由主进程统一给出，版本取 app.getVersion()（= package.json 的 version）。
  // 不依赖渲染层 index.html 的 <title>：那样每升一版都要手工改一次文案，漏改就停在旧版本号。
  mainWindow.setTitle(`视频工具箱 v${app.getVersion()}`)
  // 页面里的 document.title 不再覆盖原生窗口标题（任务栏 / Alt+Tab 跟版本走）。
  mainWindow.on('page-title-updated', (event) => event.preventDefault())

  enableThickFrame(mainWindow)

  // 最大化态把顶边缩放热区让给渲染层（见 syncResizableWithMaximized），还原时恢复四边缩放。
  mainWindow.on('maximize', () => {
    if (mainWindow) syncResizableWithMaximized(mainWindow)
  })
  mainWindow.on('unmaximize', () => {
    if (mainWindow) syncResizableWithMaximized(mainWindow)
  })

  // 可编辑区域（输入框 / textarea / contenteditable）的右键菜单：
  // 渲染层没有默认菜单，统一在主进程用原生 role 兜底。
  attachEditContextMenu(mainWindow)

  const rawDevUrl = process.env['ELECTRON_RENDERER_URL']
  // electron-vite 下发的 URL 主机名是 localhost；本机 hosts 注释了 localhost 条目、
  // DNS 优先返回 ::1，而 dev server 只绑 127.0.0.1，会 ERR_CONNECTION_REFUSED 白屏。
  // 统一改走 IPv4 回环字面量，绕开 DNS 解析，保证与监听地址一致。
  const devUrl = rawDevUrl ? rawDevUrl.replace('//localhost:', '//127.0.0.1:') : rawDevUrl
  if (devUrl) {
    // dev server 可能比窗口晚一步就绪：主框架加载失败时短重试，避免停在白屏。
    const win = mainWindow
    let retries = 0
    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || retries >= 3) return
      retries += 1
      console.warn(
        `[window] 渲染层加载失败 ${errorCode} ${errorDescription} (${validatedURL})，600ms 后重试 ${retries}/3`
      )
      setTimeout(() => {
        if (!win.isDestroyed()) void win.loadURL(devUrl)
      }, 600)
    })
    void win.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // 渲染进程自愈：GPU 掉设备 / 显卡驱动异常 / 系统回收会让 renderer 直接消失，
  // 窗口停在纯白空壳且不会自己恢复（只剩 main + gpu 进程）。
  // 这里记录退出原因并限频重载；60s 内连续 2 次视为真故障（驱动侧坏了），
  // 只报错不再重载，避免把应用拖进无限重启循环。
  const recoveries: number[] = []
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[window] 渲染进程退出：reason=${details.reason} exitCode=${details.exitCode}`)
    if (!mainWindow || mainWindow.isDestroyed() || details.reason === 'clean-exit') return
    const crashReasons = new Set(['crashed', 'oom', 'abnormal-exit', 'launch-failed'])
    if (crashReasons.has(details.reason)) {
      try {
        const result = recordRendererCrash(userDataDir)
        console.warn(
          `[gpu] 最近 10 分钟渲染进程非正常退出 ${result.count} 次` +
            (result.gpuDisabled ? '（已达阈值，下次启动自动关闭硬件加速）' : '')
        )
      } catch (error) {
        console.warn('[gpu] 记录渲染进程崩溃失败：', (error as Error).message)
      }
    }
    const now = Date.now()
    for (let i = recoveries.length - 1; i >= 0; i -= 1) {
      if (now - recoveries[i] > 60_000) recoveries.splice(i, 1)
    }
    recoveries.push(now)
    if (recoveries.length > 2) {
      console.error('[window] 60s 内渲染进程反复退出，停止自动重载，请检查显卡驱动 / 虚拟显示器')
      return
    }
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      console.warn('[window] 正在重载渲染层以恢复白屏')
      if (devUrl) void mainWindow.loadURL(devUrl)
      else void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
    }, 800)
  })

  mainWindow.on('unresponsive', () => {
    console.warn('[window] 渲染进程无响应，等待系统恢复')
  })
  mainWindow.on('responsive', () => {
    console.info('[window] 渲染进程恢复响应')
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  const notifyMaximized = (): void => {
    if (mainWindow) {
      sendToWindow(mainWindow, WINDOW_EVENT_CHANNELS.maximized, mainWindow.isMaximized())
    }
  }
  mainWindow.on('maximize', notifyMaximized)
  mainWindow.on('unmaximize', notifyMaximized)

  // 外部链接交给系统浏览器；窗口内不新建任何子窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  // 渲染层不允许整页导航到外部内容：开发服务器与打包后的 file:// 例外
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devServer = devUrl
    const allowed = devServer ? url.startsWith(devServer) : url.startsWith('file://')
    if (!allowed) {
      event.preventDefault()
      if (/^https?:\/\//.test(url)) {
        void shell.openExternal(url)
      }
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// 自定义标题栏：通道常量只来自 shared/window-contract.ts
ipcMain.on(WINDOW_SEND_CHANNELS.minimize, () => mainWindow?.minimize())
ipcMain.on(WINDOW_SEND_CHANNELS.toggleMaximize, () => {
  if (!mainWindow) return
  toggleMaximizeWindow(mainWindow)
})
ipcMain.on(WINDOW_SEND_CHANNELS.close, () => mainWindow?.close())

/**
 * 系统级拖动通道：渲染层按下顶栏、位移超过阈值后发来。
 *
 * Electron 没有跨平台的 startSystemMove，Windows 下由这里补一条系统移动命令
 * 进系统移动循环（见 beginSystemMove）。先 focus 是兜底：透明无边框窗口
 * 在拖拽竞争里容易失去焦点。窗口按事件来源解析，主窗与悬浮窗共用同一通道。
 * 声明、preload 发送与主进程监听三方必须一一对应，缺一个就是契约缺口。
 */
ipcMain.on(WINDOW_SEND_CHANNELS.startSystemMove, (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return
  win.focus()
  beginSystemMove(win)
})

/**
 * 自绘贴靠布局浮层选中后，把窗口落到当前显示器工作区的对应区域。
 * 不依赖 HTMAXBUTTON / WndProc，透明窗口也能稳定工作。
 */
ipcMain.on(WINDOW_SEND_CHANNELS.snapTo, (_event, zone: unknown) => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const value = String(zone)
  const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea
  const { x, y, width, height } = area
  const halfW = Math.round(width / 2)
  const halfH = Math.round(height / 2)
  const third = Math.round(width / 3)
  const rect =
    value === 'left'
      ? { x, y, width: halfW, height }
      : value === 'right'
        ? { x: x + halfW, y, width: width - halfW, height }
        : value === 'left-wide'
          ? { x, y, width: width - third, height }
          : value === 'right-wide'
            ? { x: x + width - third, y, width: third, height }
            : value === 'third-left'
              ? { x, y, width: third, height }
              : value === 'third-center'
                ? { x: x + third, y, width: third, height }
                : value === 'third-right'
                  ? { x: x + third * 2, y, width: width - third * 2, height }
                  : value === 'quarter-tl'
                    ? { x, y, width: halfW, height: halfH }
                    : value === 'quarter-tr'
                      ? { x: x + halfW, y, width: width - halfW, height: halfH }
                      : value === 'quarter-bl'
                        ? { x, y: y + halfH, width: halfW, height: height - halfH }
                        : value === 'quarter-br'
                          ? { x: x + halfW, y: y + halfH, width: width - halfW, height: height - halfH }
                          : null
  if (!rect) return
  const win = mainWindow
  const wasMaximized = win.isMaximized()
  if (!win.isResizable()) win.setResizable(true)
  if (wasMaximized) {
    win.unmaximize()
    setTimeout(() => {
      if (!win.isDestroyed()) win.setBounds(rect)
    }, 0)
    return
  }
  win.setBounds(rect)
})

// player:rect 独立平面（单向 send，同 win: 口径；ADR-0003 §10.5）：
// 渲染层送 CSS 像素 + dpr，这里换算成物理像素后交给 daemon（daemon 未就绪时静默丢弃）。
ipcMain.on(PLAYER_SEND_CHANNELS.rect, (_event, payload: unknown) => {
  const rect = physicalRectOf(payload)
  if (!rect) return
  ensurePlayerDaemon().sendRect(rect)
})

// player:drop-paths 独立平面（渲染 → 主，单向 send）：
// preload 在隔离世界用 webUtils.getPathForFile 直接从原生 drop 事件取路径（不经
// contextBridge 传 File），主进程校验后统一走 player:drop 回投给对应窗口的编辑页。
ipcMain.on(PLAYER_SEND_CHANNELS.dropPaths, (event, payload: unknown) => {
  const record = payload && typeof payload === 'object' ? (payload as { paths?: unknown }) : null
  const raw = Array.isArray(record?.paths) ? record.paths : []
  const paths = raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, 64)
  if (!paths.length) return
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return
  sendToWindow(win, PLAYER_EVENT_CHANNELS.drop, { paths })
})

let playerDaemonConfigured = false

/**
 * 播放器 daemon 单例：只配置依赖（HWND 来源 / 事件转发 / 日志），不 spawn——
 * editor 页挂载后才由 player:command 触发首启（P6 接线）。
 */
function ensurePlayerDaemon() {
  if (!playerDaemonConfigured) {
    configurePlayerDaemon({
      parentHwndProvider,
      onEvent: (payload) => emitToFocusedPlayer(PLAYER_EVENT_CHANNELS.state, payload),
      onPointer: injectPointerEvent,
      onDrop: forwardPlayerDrop,
      fontsDir: path.join(fontPresetsDir(), 'fonts'),
      onLog: (scope, text, level) => log(scope, text, level)
    })
    playerDaemonConfigured = true
  }
  return getPlayerDaemon()
}

/**
 * mpv 子窗指针事件 → 渲染层（`player:pointer`）。
 *
 * 为什么不用 `webContents.sendInputEvent`：子窗是 daemon 进程创建的原生 `WS_CHILD`，
 * 永远盖在 Chromium 之上，鼠标由它独占；跨进程 `HTTRANSPARENT` 不生效，注入事件的
 * 命中结果也由 Chromium 的命中测试决定，实测点视频区仍无反应。直接发语义事件，
 * 由页面决定「点画面选中当前字幕 / 双击切播放」，整条链路每一段都确定。
 *
 * 载荷保留原始物理像素与 dpr，渲染层需要落点时可自行折算。
 */
function injectPointerEvent(payload: {
  kind: string
  x: number
  y: number
  dpr: number
  delta?: number
}): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  sendToWindow(win, PLAYER_EVENT_CHANNELS.pointer, payload)
}

/**
 * mpv 子窗原生拖放（WM_DROPFILES）→ 渲染层（`player:drop`）。
 * 视频区被 mpv 子窗盖住时 DOM 收不到 drop，这条通道保证把文件拖到画面上也能导入。
 */
function forwardPlayerDrop(payload: PlayerDropPayload): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  sendToWindow(win, PLAYER_EVENT_CHANNELS.drop, payload)
}

let pipelineDaemonConfigured = false
let pipelineCalibLogSeq = 0

/**
 * 向全部存活窗口广播 pipeline 独立平面事件（state / log 同口径，同 player:state）。
 * 窗口不存在或已销毁直接跳过，不缓存积压；丢帧可接受，状态由 pipeline.status 全量兜底。
 */
function broadcastPipelineEvent(channel: PipelineEventChannel, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendToWindow(win, channel, payload)
  }
}

function broadcastPipelineState(payload: PipelineStateEvent): void {
  broadcastPipelineEvent(PIPELINE_EVENT_CHANNELS.state, payload)
}

/** pipeline:log 与 state 同口径广播到渲染层（pipelineControls.onPipelineLog），同时写主进程日志。 */
const DOWNLOAD_PROGRESS_LINE_RE = /^\[download\]\s+[\d.]+%/
let lastDownloadProgressEmitAt = 0
let lastRepeatLogText = ''
let lastRepeatLogEmitAt = 0
/**
 * 主进程保留最近 N 条流水线日志：页面挂载/切页/HMR 重载后 preload 会发同步请求，
 * 这里把历史快照回投给对应窗口，避免「任务在跑但日志面板整块空白」。
 */
const pipelineLogHistory = createPipelineLogHistory()

function handlePipelineLogEvent(payload: PipelineLogEvent): void {
  const msg = String(payload.message ?? '')
  const now = Date.now()
  const isNormal = payload.level !== 'err' && payload.level !== 'warn'
  if (isNormal && DOWNLOAD_PROGRESS_LINE_RE.test(msg)) {
    // yt-dlp 单个分片每秒可输出几十行百分比进度：按 250ms 节流，避免 IPC/DOM 洪泛与日志膨胀。
    if (now - lastDownloadProgressEmitAt < 250) return
    lastDownloadProgressEmitAt = now
  } else if (isNormal && msg === lastRepeatLogText && now - lastRepeatLogEmitAt < 300) {
    // 连续完全相同的普通阶段行（如 [Agent Host] stage）在 300ms 内去重。
    return
  } else if (isNormal) {
    lastRepeatLogText = msg
    lastRepeatLogEmitAt = now
  }
  pipelineLogHistory.push(payload)
  broadcastPipelineEvent(PIPELINE_EVENT_CHANNELS.log, payload)
  const text = `[pipeline] ${payload.message}`
  if (payload.level === 'err' || payload.level === 'warn') console.warn(text)
  else console.info(text)
}

// preload 订阅 pipeline:log 时在同一通道发一条控制载荷；主进程只认这个 marker，
// 把缓冲的最近日志逐条回投给发起的 webContents（实时广播不变）。
ipcMain.on(PIPELINE_EVENT_CHANNELS.log, (event, payload: unknown) => {
  const marker = payload && typeof payload === 'object' ? (payload as { type?: unknown }).type : undefined
  if (marker !== PIPELINE_LOG_SYNC_REQUEST) return
  const sender = event.sender
  if (sender.isDestroyed()) return
  for (const item of pipelineLogHistory.snapshot()) sender.send(PIPELINE_EVENT_CHANNELS.log, item)
})

let pipelineAiRuntimeCache: SettingsAiRuntime | null = null

/** 流水线发布/状态调用所用的 Python 路径（当前设置源由 settings-ai-chat 内部读取）。 */
function currentPipelineAiRuntime(): SettingsAiRuntime {
  if (!pipelineAiRuntimeCache) {
    pipelineAiRuntimeCache = resolveSettingsAiRuntime({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      cwd: process.cwd()
    })
  }
  return pipelineAiRuntimeCache
}

/**
 * 流水线 daemon 单例：只配置依赖（状态广播 / 日志 / supervisor 诊断），
 * 首屏后懒启动 start()；失败降级为 failed 状态，command 返回失败信封，不阻塞窗口。
 * 页面卸载不 terminate（ADR D4：daemon 生命周期归主进程，跨页存活）。
 */
function ensurePipelineDaemon() {
  if (!pipelineDaemonConfigured) {
    // 流水线校准日志（Hermes 内核事件）汇入同一流水线日志面板/历史快照。
    setPipelineCalibLogSink((level, message) => {
      handlePipelineLogEvent({
        type: 'pipeline:log',
        seq: ++pipelineCalibLogSeq,
        ts: new Date().toISOString(),
        scope: 'pipeline',
        level,
        message
      })
    })
    configurePipelineDaemon({
      onState: broadcastPipelineState,
      onLog: handlePipelineLogEvent,
      onCalibCall: async (method, params) => {
        if (method === 'ai.chat' || method === 'ai.status') {
          const outcome = await handlePipelineAiCall(method, params, currentPipelineAiRuntime())
          if (outcome) return outcome
        }
        return handlePipelineCalibCall(method, params)
      },
      onCalibCancelAll: () => {
        cancelPipelineCalibJobs()
      },
      log: (_scope, text, level) => {
        if (level === 'error') console.warn(text)
        else console.info(text)
      }
    })
    pipelineDaemonConfigured = true
  }
  return getPipelineDaemon()
}

/** live 独立平面事件广播（state / cues / log；同 pipeline 口径，窗口不存在直接跳过）。 */
function broadcastLiveEvent(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendToWindow(win, channel, payload)
  }
}

function handleLiveLogEvent(payload: LiveLogEvent): void {
  broadcastLiveEvent(LIVE_EVENT_CHANNELS.log, payload)
  const text = `[live] ${payload.message}`
  if (payload.level === 'err' || payload.level === 'warn') console.warn(text)
  else console.info(text)
}

let liveDaemonConfigured = false

/**
 * live daemon 单例：只配置依赖（状态 / 字幕 / 日志平面转发、supervisor 诊断），
 * 不预 spawn——首次 live:command 才懒启动；失败降级为 failed，command 返回失败信封，不阻塞窗口。
 */
function ensureLiveDaemon() {
  if (!liveDaemonConfigured) {
    configureLiveDaemon({
      onState: (payload: LiveStateEvent) => broadcastLiveEvent(LIVE_EVENT_CHANNELS.state, payload),
      onCues: (payload: LiveCuesEvent) => {
        broadcastLiveEvent(LIVE_EVENT_CHANNELS.cues, payload)
        // 悬浮窗懒创建 / 重新显示 / 页面重载时补发最近一帧，避免首帧空白。
        getLiveOverlay().setCues(payload)
      },
      onLog: handleLiveLogEvent,
      log: (_scope, text, level) => {
        if (level === 'error') console.warn(text)
        else console.info(text)
      }
    })
    liveDaemonConfigured = true
  }
  return getLiveDaemon()
}

let liveOverlayConfigured = false

/**
 * 悬浮窗单例：懒创建（首显前不建窗）；状态变化广播到全部存活窗口
 * （主应用 preload 缓存与 overlay 页面同源接收 overlay:state）。
 */
function ensureLiveOverlay() {
  if (!liveOverlayConfigured) {
    configureLiveOverlay({
      log: (_scope, text, level) => {
        if (level === 'error') console.warn(text)
        else console.info(text)
      }
    })
    getLiveOverlay().onState((state: OverlayState) => broadcastLiveEvent(OVERLAY_EVENT_CHANNELS.state, state))
    liveOverlayConfigured = true
  }
  return getLiveOverlay()
}

app.whenReady().then(async () => {
  const runtimeCheck = verifyCalibRuntime({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    cwd: process.cwd()
  })
  if (!runtimeCheck.ok) {
    console.error('[calib-runtime] 完整性校验失败，拒绝启动：', runtimeCheck.errors.join('；'))
    app.quit()
    return
  }
  // 优先读 VT_PYTHON_ROOT；未设置时按应用同级 / 打包资源里的 Python 工程自动发现。
  // 找不到就保持未配置，设置页会如实显示 python-not-configured，不退回 mock。
  configurePythonRuntimeFromApp(app.getAppPath())
  ensurePlayerDaemon()
  Menu.setApplicationMenu(null)
  registerIpc()
  // 运行期插件：自定义协议 + 独立 IPC 平面 + 启动扫描/监听。
  // 插件初始化失败只记日志，不阻止主窗口启动；所有注册都在 createWindow 之前完成。
  const pluginsRoot = portablePaths?.plugins ?? resolvePluginsDir(userDataDir)
  const manager = new PluginManager({ pluginsRoot, userDataDir })
  pluginManager = manager
  try {
    registerPluginProtocol({ pluginsRoot })
  } catch (error) {
    console.warn('[plugins] 注册 vt-plugin 协议失败：', (error as Error).message)
  }
  try {
    registerPluginIpc(manager)
  } catch (error) {
    console.warn('[plugins] 注册插件 IPC 失败：', (error as Error).message)
  }
  try {
    await manager.start()
  } catch (error) {
    console.warn('[plugins] 启动插件管理器失败：', (error as Error).message)
  }
  // Agent Host 不再随应用自启（用户要求去除开机自启）；退出收口仍保留 stopAgentHost。
  createWindow()
  // 流水线 daemon：仅配置依赖，不在启动时 spawn（用户要求去除开机自启）；
  // 首次 pipeline:command 经 ensureStarted() 懒启动；失败降级为 failed，不阻塞窗口。
  ensurePipelineDaemon()
  // live daemon 只配置依赖（首次 live:command 懒启动）；悬浮窗懒创建，仅订阅状态广播。
  // 先配悬浮窗：daemon 的首帧 cues 会写进 overlay 缓存，避免懒创建出未配置实例。
  ensureLiveOverlay()
  ensureLiveDaemon()

  // 启动时把当前设置真源里的 AI 配置下发到 Python 引擎，迁掉旧版残留的
  // 引擎 AI 配置与字幕引擎槽（例如历史旧端点），不阻塞首屏。
  void syncAiToEngine(readSettingsStore().ai, { env: process.env })
    .then((result) => {
      if (!result.ok) console.warn('[ai-sync] 启动同步失败：', result.error || '未知原因')
      else if (result.changed) console.info('[ai-sync] 已下发当前 AI 配置到引擎')
    })
    .catch((error) => {
      console.warn('[ai-sync] 启动同步异常：', (error as Error).message)
    })

  // 非关键启动维护任务错峰后置：避免与首屏渲染、Chromium 启动争抢 CPU / 磁盘 IO / 内存。
  const resolvedPaths = portablePaths
  const maintenanceTimer = setTimeout(() => {
    if (resolvedPaths) {
      void cleanupTempResidue({
        dirs: [resolvedPaths.temp, resolvedPaths.legacyTemp],
        minAgeMs: 24 * 60 * 60 * 1000
      })
        .then((result) => {
          if (result.deleted > 0 || result.failed > 0) {
            console.info('[temp] 清理临时残留：', JSON.stringify(result))
          }
        })
        .catch((error) => {
          console.warn('[temp] 清理临时残留失败：', (error as Error).message)
        })
    }
    void cleanupMediaJobDirs().catch((error) => {
      console.warn('[media-jobs] 启动清理失败：', (error as Error).message)
    })
    void runCalibSettingsMigration()
      .then((result) => {
        if (result.status !== 'already-completed' && result.status !== 'nothing-to-migrate') {
          console.warn('[calib-migration]', result.status, result.detail || '')
        }
      })
      .catch((error) => {
        console.warn('[calib-migration] 失败：', (error as Error).message)
      })
  }, 1500)
  maintenanceTimer.unref?.()

  // 依赖体检含 faster_whisper / ctranslate2 / numpy 等重型模块导入，延后到首屏稳定后并行执行，
  // 防止冷启动阶段 CPU/内存尖峰。
  const probeTimer = setTimeout(() => {
    void probeDependencies({
      paths: resolveDependencyPaths({
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath,
        isPackaged: app.isPackaged,
        explicit: { dataRoot: programRoot() }
      })
    })
      .then((report) => {
        console.info(`[deps] ${summarizeDependencyReport(report)}`)
        if (!report.ok) console.warn('[deps] 缺少必需依赖：', report.missing.join('、'))
      })
      .catch((error) => {
        console.warn('[deps] 体检失败：', (error as Error).message)
      })
  }, 4000)
  probeTimer.unref?.()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// 退出收口：无论从 window-all-closed、菜单/快捷键 app.quit() 还是系统关机进入，
// 都由 before-quit 统一触发一次（幂等 + 8s 全局超时兜底），不被卡住的清理拖死。
const runQuitCleanup = createQuitCleanup([
  () => cancelAllDownloads('应用退出'),
  () => cancelAllTranslations('应用退出'),
  () => terminatePlayerDaemon('应用退出'),
  () => terminatePipelineDaemon('应用退出'),
  () => terminateLiveDaemon('应用退出'),
  () => terminateLiveOverlay(),
  () => stopAgentHost(),
  () => disposeHermesRunners(),
  () => stopAllHarness(),
  () => pluginManager?.dispose(),
  // 退出收口：两条同步通道各给 3s，超时即放弃，留待下次动作补传。
  () => pushAllOnQuit()
])
let quitCleanupStarted = false
let quitCleanupDone = false

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  if (quitCleanupDone) return
  event.preventDefault()
  if (quitCleanupStarted) return
  quitCleanupStarted = true
  const finishQuit = (): void => {
    quitCleanupDone = true
    app.quit()
  }
  void runQuitCleanup().then(finishQuit, finishQuit)
})
