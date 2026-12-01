import path from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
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
import { configureAgentHost, stopAgentHost } from './agent'
import { runCalibSettingsMigration } from './services/calib-migration'
import { configurePythonRuntimeFromApp } from './services/python-runtime'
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
import { cancelAllDownloads, cleanupMediaJobDirs } from './ipc/features/download'
import { emitToFocusedPlayer, log } from './ipc/runtime'

let mainWindow: BrowserWindow | null = null

/** 主窗口原生 HWND（十进制字符串）；窗口未创建 / 已销毁返回 null。 */
function parentHwndProvider(): string | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  try {
    return mainWindow.getNativeWindowHandle().readBigUInt64LE(0).toString()
  } catch {
    return null
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 729,
    minWidth: 880,
    minHeight: 620,
    frame: false,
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

  const devUrl = process.env['ELECTRON_RENDERER_URL']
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

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  const notifyMaximized = (): void => {
    if (mainWindow) {
      mainWindow.webContents.send(WINDOW_EVENT_CHANNELS.maximized, mainWindow.isMaximized())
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
    const devServer = process.env['ELECTRON_RENDERER_URL']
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
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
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
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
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
  configureAgentHost()
  createWindow()
  // 流水线 daemon：首屏后懒启动（start 幂等；启动失败降级为 failed，不阻塞窗口）。
  ensurePipelineDaemon().start()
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
      terminatePlayerDaemon('应用退出'),
      terminatePipelineDaemon('应用退出'),
      terminateLiveDaemon('应用退出'),
      Promise.resolve().then(() => terminateLiveOverlay()),
      stopAgentHost()
    ]).finally(() => app.quit())
  }
})
