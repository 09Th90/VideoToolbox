// @version 4.22.5

import path from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, screen, shell } from 'electron'
import { WINDOW_EVENT_CHANNELS, WINDOW_SEND_CHANNELS } from '../shared/window-contract'
import {
  PLAYER_EVENT_CHANNELS,
  PLAYER_SEND_CHANNELS,
  physicalRectOf
} from '../shared/player-contract'
import { PIPELINE_EVENT_CHANNELS, type PipelineEventChannel } from '../shared/pipeline-contract'
import { LIVE_EVENT_CHANNELS, OVERLAY_EVENT_CHANNELS } from '../shared/live-contract'
import type {
  LiveCuesEvent,
  LiveLogEvent,
  LiveStateEvent,
  OverlayState,
  PipelineLogEvent,
  PipelineStateEvent
} from '../shared/types'
import { registerIpc } from './ipc'
import { stopAgentHost } from './agent'
import { runCalibSettingsMigration } from './services/calib-migration'
import { configurePythonRuntimeFromApp } from './services/python-runtime'
import { resolveDependencyPaths } from './services/dependency-resolver'
import { probeDependencies, summarizeDependencyReport } from './services/dependency-probe'
import { pushAllOnQuit } from './services/sync-runtime'
import { verifyCalibRuntime } from './services/calib-runtime'
import { configurePlayerDaemon, getPlayerDaemon, terminatePlayerDaemon } from './services/player-daemon'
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
import { applyPortablePaths, programRoot, type PortablePaths } from './services/portable-paths'
import { cleanupTempResidue } from './services/temp-cleanup'

// 必须在任何 console.* 之前装上：控制台 / 管道断开后写日志会抛 EPIPE 并弹主进程崩溃窗。
installSafeConsole()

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

// 显卡驱动异常（虚拟显示器 / 远程桌面掉设备）时的排障开关：
// 设 VT_DISABLE_GPU=1 可关闭硬件加速兜底；必须在 app ready 之前调用，默认路径不变。
if (process.env['VT_DISABLE_GPU'] === '1') {
  app.disableHardwareAcceleration()
  console.warn('[gpu] 已按 VT_DISABLE_GPU=1 关闭硬件加速')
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

/**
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
    // Electron 对 transparent 窗口会主动摘掉 WS_MAXIMIZEBOX（官方限制：透明窗口不能用
    // 系统菜单 / 双击标题栏最大化，见 PR #28207）。实测只补样式位时 DefWindowProc
    // 仍不接管 WM_NCLBUTTONDBLCLK，因此最大化切换改由 createWindow 的消息钩子处理；
    // 这里只保留 WS_THICKFRAME，恢复四边缩放 / Aero Snap。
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

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 729,
    minWidth: 880,
    minHeight: 620,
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

  enableThickFrame(mainWindow)

  // 透明窗口拿不到系统默认的标题栏双击最大化（Electron 摘掉 WS_MAXIMIZEBOX），
  // 这里在窗口过程里接管 WM_NCLBUTTONDBLCLK：只有命中 HTCAPTION 时才切换最大化，
  // 拖动、四边缩放、Aero Snap、窗口按钮都不受影响。
  if (process.platform === 'win32') {
    mainWindow.hookWindowMessage(0x00a3 /* WM_NCLBUTTONDBLCLK */, (wParam) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      const hit = wParam.length >= 4 ? wParam.readUInt32LE(0) : 0
      if (hit !== 2 /* HTCAPTION */) return
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
    })
  }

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
  if (mainWindow.isMaximized()) mainWindow.unmaximize()
  else mainWindow.maximize()
})
ipcMain.on(WINDOW_SEND_CHANNELS.close, () => mainWindow?.close())

/**
 * 系统级拖动通道的兜底处理。
 *
 * Electron 没有跨平台的 startSystemMove（Windows 下窗口拖动由渲染层的
 * `-webkit-app-region: drag` 接管），所以这里不做人工位移，只在收到请求时
 * 把主窗口拉到前台，避免透明无边框窗口在拖拽竞争里失去焦点后「拖不动」。
 * 声明、preload 发送与主进程监听三方必须一一对应，缺一个就是契约缺口。
 */
ipcMain.on(WINDOW_SEND_CHANNELS.startSystemMove, () => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.focus()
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
  const half = Math.round(width / 2)
  const third = Math.round(width / 3)
  const rect =
    value === 'left'
      ? { x, y, width: half, height }
      : value === 'right'
        ? { x: x + half, y, width: width - half, height }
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
                  : null
  if (!rect) return
  if (mainWindow.isMaximized()) mainWindow.unmaximize()
  mainWindow.setBounds(rect)
})

// player:rect 独立平面（单向 send，同 win: 口径；ADR-0003 §10.5）：
// 渲染层送 CSS 像素 + dpr，这里换算成物理像素后交给 daemon（daemon 未就绪时静默丢弃）。
ipcMain.on(PLAYER_SEND_CHANNELS.rect, (_event, payload: unknown) => {
  const rect = physicalRectOf(payload)
  if (!rect) return
  ensurePlayerDaemon().sendRect(rect)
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
      onLog: (scope, text, level) => log(scope, text, level)
    })
    playerDaemonConfigured = true
  }
  return getPlayerDaemon()
}

let pipelineDaemonConfigured = false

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
function handlePipelineLogEvent(payload: PipelineLogEvent): void {
  broadcastPipelineEvent(PIPELINE_EVENT_CHANNELS.log, payload)
  const text = `[pipeline] ${payload.message}`
  if (payload.level === 'err' || payload.level === 'warn') console.warn(text)
  else console.info(text)
}

/**
 * 流水线 daemon 单例：只配置依赖（状态广播 / 日志 / supervisor 诊断），
 * 首屏后懒启动 start()；失败降级为 failed 状态，command 返回失败信封，不阻塞窗口。
 * 页面卸载不 terminate（ADR D4：daemon 生命周期归主进程，跨页存活）。
 */
function ensurePipelineDaemon() {
  if (!pipelineDaemonConfigured) {
    configurePipelineDaemon({
      onState: broadcastPipelineState,
      onLog: handlePipelineLogEvent,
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
      onCues: (payload: LiveCuesEvent) => broadcastLiveEvent(LIVE_EVENT_CHANNELS.cues, payload),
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

app.whenReady().then(() => {
  // 启动即异步清理 24h 前的临时残留：旧系统 Temp 与新数据目录都扫一遍，
  // 只删 vt- / vt_ 前缀，不阻塞首屏（失败只留主进程日志）。
  const resolvedPaths = portablePaths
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
  // 启动体检：只跑 --version 一类只读命令，异步执行，不阻塞首屏。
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
  ensurePlayerDaemon()
  // 启动即异步清理 24h 前的媒体任务目录（<数据根>/data/media_jobs）；
  // 不阻塞首屏，失败只留主进程日志（ADR §7.1）。
  void cleanupMediaJobDirs().catch((error) => {
    console.warn('[media-jobs] 启动清理失败：', (error as Error).message)
  })
  // 一次性 calib 迁移：marker 保证只跑一次；Python 已配置的键绝不覆盖。
  // 失败只写主进程日志，不阻塞窗口启动，也不向渲染层暴露任何密钥。
  void runCalibSettingsMigration().then((result) => {
    if (result.status !== 'already-completed' && result.status !== 'nothing-to-migrate') {
      console.warn('[calib-migration]', result.status, result.detail || '')
    }
  }).catch((error) => {
    console.warn('[calib-migration] 失败：', (error as Error).message)
  })
  Menu.setApplicationMenu(null)
  registerIpc()
  // Agent Host 不再随应用自启（用户要求去除开机自启）；退出收口仍保留 stopAgentHost。
  createWindow()
  // 流水线 daemon：仅配置依赖，不在启动时 spawn（用户要求去除开机自启）；
  // 首次 pipeline:command 经 ensureStarted() 懒启动；失败降级为 failed，不阻塞窗口。
  ensurePipelineDaemon()
  // live daemon 只配置依赖（首次 live:command 懒启动）；悬浮窗懒创建，仅订阅状态广播。
  ensureLiveDaemon()
  ensureLiveOverlay()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // 退出前先收口：下载队列（取消排队 / 请求运行中取消，最多 5s）、播放器 daemon
    // （quit → 1.5s 宽限 → killProcessTree，Qt 教训：不 terminate 临时目录删不掉）
    // 与流水线 daemon（同口径 quit → 宽限 → 进程树回收）相互独立，并行收口后退出进程。
    void Promise.allSettled([
      cancelAllDownloads('应用退出'),
      cancelAllTranslations('应用退出'),
      terminatePlayerDaemon('应用退出'),
      terminatePipelineDaemon('应用退出'),
      terminateLiveDaemon('应用退出'),
      Promise.resolve().then(() => terminateLiveOverlay()),
      stopAgentHost(),
      // 退出收口：两条同步通道各给 3s，超时即放弃，留待下次动作补传。
      pushAllOnQuit()
    ]).finally(() => app.quit())
  }
})
