
/**
 * 渲染层桥接：只按 src/shared/ipc-contract.ts 的白名单暴露方法。
 *
 * 安全边界：
 * - 不向渲染层暴露 ipcRenderer、fs、child_process 或任何原始 Electron 模块；
 * - 每个方法只能调用白名单表里登记的那一个通道（运行期还会再校验一次）；
 * - 只新增 statusGet / infoProbe / pickMedia、媒体服务 5 个与编辑 / 播放器命令等类型化方法，不暴露原始 ipcRenderer； * - 设置通道只传补丁 / 测试目标，密钥由主进程写进 Python stdin，preload 不额外落盘；
 * - 事件订阅接受白名单内的 subtitle:log / subtitle:progress；
 * - playerControls（rect send / state 订阅）、pipelineControls（state / log 订阅）与 winControls
 *   同为独立平面，不进业务白名单。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { IpcRendererEvent } from 'electron'
import {
  IPC_CHANNELS,
  PRELOAD_EVENT_CHANNELS,
  PRELOAD_INVOKE_CHANNELS,
  isRendererEventChannel,
  isRendererInvokeChannel,
  type IpcChannel,
  type IpcContract,
  type IpcEventChannel,
  type IpcEventContract
} from '../shared/ipc-contract'
import {
  PLAYER_EVENT_CHANNELS,
  PLAYER_SEND_CHANNELS,
  type PlayerDropPayload,
  type PlayerPointerPayload,
  type PlayerStatePayload
} from '../shared/player-contract'
import { PIPELINE_EVENT_CHANNELS } from '../shared/pipeline-contract'
import { PIPELINE_LOG_SYNC_REQUEST } from '../shared/pipeline-log-history'
import {
  LIVE_EVENT_CHANNELS,
  OVERLAY_EVENT_CHANNELS,
  OVERLAY_SEND_CHANNELS
} from '../shared/live-contract'
import { WINDOW_EVENT_CHANNELS, WINDOW_SEND_CHANNELS } from '../shared/window-contract'
import {
  HARNESS_COMMAND_CHANNEL,
  HARNESS_EVENT_CHANNELS,
  type HarnessApi,
  type HarnessCommand,
  type HarnessCommandResult,
  type HarnessLogEvent,
  type HarnessStatus
} from '../shared/harness-contract'
import {
  JOB_COMMAND_CHANNEL,
  JOB_EVENT_CHANNELS,
  parseJobCommand,
  type JobCommandResult,
  type JobControlsApi,
  type JobEvent
} from '../shared/job-contract'
import {
  PLUGIN_COMMAND_CHANNEL,
  PLUGIN_EVENT_CHANNELS,
  makePluginError,
  parsePluginCommand,
  type PluginChangeEvent,
  type PluginCommandResult,
  type PluginHostApi,
  type PluginInvokeResult,
  type PluginListResult
} from '../shared/plugin-contract'
import type { AgentHostStatus } from '../shared/contracts/app'
import type {
  CalibAgentCommand,
  CalibAgentEvent
} from '../shared/contracts/calib'
import type {
  AgentHostApi,
  AutomationApi,
  CalibAgentApi,
  EditorApi,
  LibraryApi,
  LiveApi,
  LivePlaneControlsApi,
  MediaApi,
  OverlayApi,
  PipelineApi,
  PipelineControlsApi,
  PlayerApi,
  PlayerControlsApi,
  SettingsActionApi,
  SubtitleApi,
  WinControlsApi
} from '../shared/contracts/ipc-api'
import type {
  LiveCommandAction,
  LiveCuesEvent,
  LiveLogEvent,
  LiveStateEvent,
  OverlayState
} from '../shared/contracts/live'
import type {
  PipelineLogEvent,
  PipelineStateEvent
} from '../shared/contracts/pipeline'

/** 底层订阅：返回取消函数，避免渲染层反复挂载时泄漏监听。 */
function subscribeRaw<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/** 字幕事件订阅：通道必须先通过白名单闸门。 */
function subscribe<C extends IpcEventChannel>(
  channel: C,
  callback: (payload: IpcEventContract[C]) => void
): () => void {
  if (!isRendererEventChannel(channel)) {
    throw new Error('[preload] 拒绝订阅白名单之外的事件：' + channel)
  }
  return subscribeRaw<IpcEventContract[C]>(channel, callback)
}

/** 唯一允许触达 ipcRenderer.invoke 的函数：通道必须先通过白名单闸门。 */
function invoke<C extends IpcChannel>(
  channel: C,
  ...args: IpcContract[C]['args']
): Promise<IpcContract[C]['result']> {
  if (!isRendererInvokeChannel(channel)) {
    throw new Error('[preload] 拒绝调用白名单之外的通道：' + channel)
  }
  return ipcRenderer.invoke(channel, ...args) as Promise<IpcContract[C]['result']>
}

const winControls: WinControlsApi = {
  minimize: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.minimize),
  toggleMaximize: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.toggleMaximize),
  close: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.close),
  startSystemMove: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.startSystemMove),
  snapTo: (zone) => ipcRenderer.send(WINDOW_SEND_CHANNELS.snapTo, zone),
  onMaximizedChange: (callback) =>
    subscribeRaw<boolean>(WINDOW_EVENT_CHANNELS.maximized, callback)
}

/**
 * 播放器独立平面（照 winControls 口径，ADR-0003 §10.5）：
 * rect 单向 send（视频区几何同步），onPlayerState 订阅节流状态事件。
 * 独立平面不走 invoke 白名单，也不计入 30 个业务通道。
 */
const playerControls: PlayerControlsApi = {
  playerRect: (rect) => ipcRenderer.send(PLAYER_SEND_CHANNELS.rect, rect),
  onPlayerState: (callback) =>
    subscribeRaw<PlayerStatePayload>(PLAYER_EVENT_CHANNELS.state, callback),
  // 视频区鼠标：mpv 子窗独占鼠标，点击只能由 daemon 捕获后从这里送回渲染层。
  onPlayerPointer: (callback) =>
    subscribeRaw<PlayerPointerPayload>(PLAYER_EVENT_CHANNELS.pointer, callback),
  // 视频区原生拖放：mpv 子窗的 WM_DROPFILES 路径 → 渲染层按扩展名导入。
  onPlayerDrop: (callback) =>
    subscribeRaw<PlayerDropPayload>(PLAYER_EVENT_CHANNELS.drop, callback)
}

/**
 * 流水线独立平面（口径同 playerControls）：onPipelineState 订阅差分状态帧，
 * onPipelineLog 订阅日志帧。独立平面不走 invoke / event 白名单闸门，也不计入业务通道。
 */
const pipelineControls: PipelineControlsApi = {
  onPipelineState: (callback) =>
    subscribeRaw<PipelineStateEvent>(PIPELINE_EVENT_CHANNELS.state, callback),
  onPipelineLog: (callback) => {
    const off = subscribeRaw<PipelineLogEvent>(PIPELINE_EVENT_CHANNELS.log, callback)
    // 页面挂载/切页后日志缓冲从空开始：先挂监听，再向主进程要最近日志快照。
    // 主进程只在该通道识别控制 marker 并回投；实时广播不受影响。
    ipcRenderer.send(PIPELINE_EVENT_CHANNELS.log, { type: PIPELINE_LOG_SYNC_REQUEST })
    return off
  }
}

/**
 * 悬浮窗独立平面（口径同 pipelineControls / playerControls）。
 * getState() 同步返回 preload 侧缓存：缓存由 overlay:state 事件刷新，
 * 主进程 did-finish-load 后会先推一帧；不为 getState 新增 overlay 通道。
 */
const overlayCache: OverlayState = {
  visible: false,
  clickThrough: false,
  fontMain: 32,
  fontSub: 25,
  bounds: null
}

function cloneOverlayState(state: OverlayState): OverlayState {
  return {
    visible: state.visible === true,
    clickThrough: state.clickThrough === true,
    fontMain: typeof state.fontMain === 'number' ? state.fontMain : 32,
    fontSub: typeof state.fontSub === 'number' ? state.fontSub : 25,
    bounds: state.bounds ? { ...state.bounds } : null
  }
}

function refreshOverlayCache(state: OverlayState): void {
  const next = cloneOverlayState(state)
  overlayCache.visible = next.visible
  overlayCache.clickThrough = next.clickThrough
  overlayCache.fontMain = next.fontMain
  overlayCache.fontSub = next.fontSub
  overlayCache.bounds = next.bounds
}

// 缓存刷新监听在 preload 初始化时即挂载：getState() 同步返回缓存，
// 不要求页面先调用 onState 才开始接收 overlay:state 帧。
ipcRenderer.on(OVERLAY_EVENT_CHANNELS.state, (_event, payload: unknown) => {
  if (payload && typeof payload === 'object') refreshOverlayCache(payload as OverlayState)
})

const liveControls: OverlayApi = {
  show: () => ipcRenderer.send(OVERLAY_SEND_CHANNELS.show),
  hide: () => ipcRenderer.send(OVERLAY_SEND_CHANNELS.hide),
  setClickThrough: (enabled) => ipcRenderer.send(OVERLAY_SEND_CHANNELS.setClickThrough, enabled === true),
  setFontSize: (delta) => ipcRenderer.send(OVERLAY_SEND_CHANNELS.setFontSize, delta),
  resizeWidth: (delta, anchor) =>
    ipcRenderer.send(OVERLAY_SEND_CHANNELS.resizeWidth, {
      delta,
      anchor: anchor === 'left' || anchor === 'right' ? anchor : 'center'
    }),
  reportContentHeight: (height) => ipcRenderer.send(OVERLAY_SEND_CHANNELS.contentHeight, height),
  moveBy: (dx, dy) => ipcRenderer.send(OVERLAY_SEND_CHANNELS.moveBy, { dx, dy }),
  getState: () => cloneOverlayState(overlayCache),
  onState: (callback) =>
    subscribeRaw<OverlayState>(OVERLAY_EVENT_CHANNELS.state, (state) => callback(cloneOverlayState(state)))
}

/**
 * live daemon 独立平面订阅（口径同 pipelineControls）：state / cues / log。
 * 独立平面不走 invoke / event 白名单闸门，也不计入业务通道。
 */
const livePlane: LivePlaneControlsApi = {
  onLiveState: (callback) =>
    subscribeRaw<LiveStateEvent>(LIVE_EVENT_CHANNELS.state, callback),
  onLiveCues: (callback) =>
    subscribeRaw<LiveCuesEvent>(LIVE_EVENT_CHANNELS.cues, callback),
  onLiveLog: (callback) =>
    subscribeRaw<LiveLogEvent>(LIVE_EVENT_CHANNELS.log, callback)
}

const apiImpl: SubtitleApi &
  MediaApi &
  EditorApi &
  PlayerApi &
  LibraryApi &
  PipelineApi &
  SettingsActionApi &
  AutomationApi = {
  configGet: () => invoke(PRELOAD_INVOKE_CHANNELS.configGet),
  configSet: (patch) => invoke(PRELOAD_INVOKE_CHANNELS.configSet, patch),

  settingsGet: () => invoke(PRELOAD_INVOKE_CHANNELS.settingsGet),
  settingsPatch: (patch) => invoke(PRELOAD_INVOKE_CHANNELS.settingsPatch, patch),
  settingsTest: (options) => invoke(PRELOAD_INVOKE_CHANNELS.settingsTest, options),
  pickDirectory: (options) => invoke(PRELOAD_INVOKE_CHANNELS.pickDirectory, options),
  action: (request) => invoke(PRELOAD_INVOKE_CHANNELS.action, request),
  aiDiscover: (options) => invoke(PRELOAD_INVOKE_CHANNELS.aiDiscover, options),

  statusGet: () => invoke(PRELOAD_INVOKE_CHANNELS.statusGet),
  infoProbe: (path) => invoke(PRELOAD_INVOKE_CHANNELS.infoProbe, path),
  pickMedia: (options) => invoke(PRELOAD_INVOKE_CHANNELS.pickMedia, options),
  pickSaveFile: (options) => invoke(PRELOAD_INVOKE_CHANNELS.pickSaveFile, options),

  ffmpegCheck: () => invoke(PRELOAD_INVOKE_CHANNELS.ffmpegCheck),
  calibModes: () => invoke(PRELOAD_INVOKE_CHANNELS.calibModes),

  pickVideos: () => invoke(PRELOAD_INVOKE_CHANNELS.pickVideos),
  probe: (paths) => invoke(PRELOAD_INVOKE_CHANNELS.probe, paths),
  pickSrt: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.pickSrt, opts),
  saveSrt: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.saveSrt, opts),
  writeSrt: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.writeSrt, opts),
  summaryRun: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.summaryRun, opts),

  calibRun: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.calibRun, opts),
  translateRun: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.translateRun, opts),
  transcribeRun: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.transcribeRun, opts),
  composeRun: (opts) => invoke(PRELOAD_INVOKE_CHANNELS.composeRun, opts),
  voiceprintCall: (request) => invoke(PRELOAD_INVOKE_CHANNELS.voiceprintCall, request),

  downloadProbe: (url) => invoke(PRELOAD_INVOKE_CHANNELS.downloadProbe, url),
  downloadStart: (options) => invoke(PRELOAD_INVOKE_CHANNELS.downloadStart, options),
  downloadCancel: (options) => invoke(PRELOAD_INVOKE_CHANNELS.downloadCancel, options),
  mergeRun: (options) => invoke(PRELOAD_INVOKE_CHANNELS.mergeRun, options),
  mergePreview: (options) => invoke(PRELOAD_INVOKE_CHANNELS.mergePreview, options),
  splitRun: (options) => invoke(PRELOAD_INVOKE_CHANNELS.splitRun, options),

  editLoad: (file, kind) => invoke(PRELOAD_INVOKE_CHANNELS.editLoad, file, kind),
  editSave: (options) => invoke(PRELOAD_INVOKE_CHANNELS.editSave, options),
  editTransform: (options) => invoke(PRELOAD_INVOKE_CHANNELS.editTransform, options),
  editWaveform: (options) => invoke(PRELOAD_INVOKE_CHANNELS.editWaveform, options),
  editPresetsList: () => invoke(PRELOAD_INVOKE_CHANNELS.editPresetsList),
  editPresetsImport: () => invoke(PRELOAD_INVOKE_CHANNELS.editPresetsImport),
  editPresetsRemove: (id) => invoke(PRELOAD_INVOKE_CHANNELS.editPresetsRemove, id),

  playerCommand: (command) => invoke(PRELOAD_INVOKE_CHANNELS.playerCommand, command),

  libraryScan: (folder) => invoke(PRELOAD_INVOKE_CHANNELS.libraryScan, folder),
  libraryThumbs: (paths) => invoke(PRELOAD_INVOKE_CHANNELS.libraryThumbs, paths),
  shellOpen: (request) => invoke(PRELOAD_INVOKE_CHANNELS.shellOpen, request),

  pipelineCommand: (action) => invoke(PRELOAD_INVOKE_CHANNELS.pipelineCommand, action),
  run: (request) => invoke(PRELOAD_INVOKE_CHANNELS.run, request),

  onLog: (cb) => subscribe(PRELOAD_EVENT_CHANNELS.onLog, cb),
  onProgress: (cb) => subscribe(PRELOAD_EVENT_CHANNELS.onProgress, cb)
}

/** A.9：live 业务命令嵌套于 window.api.live（LiveApi），其余功能保持扁平 api.* 口径。 */
const liveApi: LiveApi = {
  liveCommand: (action: LiveCommandAction) => invoke(PRELOAD_INVOKE_CHANNELS.liveCommand, action)
}

const agentHost: AgentHostApi = {
  ping: () => invoke(PRELOAD_INVOKE_CHANNELS.ping),
  status: () => invoke(PRELOAD_INVOKE_CHANNELS.status),
  control: (request) => invoke(PRELOAD_INVOKE_CHANNELS.control, request),
  onStatus: (callback) =>
    subscribe(PRELOAD_EVENT_CHANNELS.onAgentHostStatus, (status: AgentHostStatus) => callback(status))
}

/** 冻结后暴露，渲染层无法在运行时替换或往 API 上挂新方法。 */
const api = Object.freeze({ ...apiImpl, live: Object.freeze(liveApi) })

const calibAgent: CalibAgentApi = {
  start: (options) => invokeCalibAgent({ action: 'start', ...options }),
  cancel: (jobId) => invokeCalibAgent({ action: 'cancel', jobId }),
  resume: (jobId) => invokeCalibAgent({ action: 'resume', jobId }),
  status: (jobId) => invokeCalibAgent({ action: 'status', jobId }),
  probe: (options) => invokeCalibAgent({ action: 'probe', ...(options ?? {}) }),
  resolve: (sourcePath, mode) => invokeCalibAgent({ action: 'resolve', sourcePath, mode }),
  lineage: (options) => invokeCalibAgent({ action: 'lineage', ...options }),
  lineageStatus: (lineageId) => invokeCalibAgent({ action: 'lineageStatus', lineageId }),
  lineageResume: (lineageId) => invokeCalibAgent({ action: 'lineageResume', lineageId }),
  lineageCancel: (lineageId) => invokeCalibAgent({ action: 'lineageCancel', lineageId }),
  summary: (lineageId) => invokeCalibAgent({ action: 'summary', lineageId }),
  forceRerun: (sourcePath, mode, round) => invokeCalibAgent({ action: 'forceRerun', sourcePath, mode, round }),
  onEvent: (callback) =>
    subscribe(PRELOAD_EVENT_CHANNELS.onCalibAgentEvent, (event: CalibAgentEvent) => callback(event))
}

function invokeCalibAgent(command: CalibAgentCommand) {
  return invoke(PRELOAD_INVOKE_CHANNELS.calibAgentCommand, command)
}

contextBridge.exposeInMainWorld('agentHost', Object.freeze(agentHost))
contextBridge.exposeInMainWorld('vt', Object.freeze({ calibAgent: Object.freeze(calibAgent) }))
/** 界面背景图读取（只读 data URL，不写配置）。 */
contextBridge.exposeInMainWorld(
  'appearance',
  Object.freeze({
    readImage: (file: string) => invoke(PRELOAD_INVOKE_CHANNELS.appearanceImage, file)
  })
)

/**
 * 统一 Job 独立平面（口径同 pipelineControls / playerControls）：
 * job:command invoke + job:event 订阅。不进业务通道白名单，不计业务通道。
 */
const jobControls: JobControlsApi = {
  command: (command) => {
    const parsed = parseJobCommand(command)
    if (!parsed) {
      return Promise.resolve({
        ok: false,
        status: 'failed',
        error: {
          code: 'invalid-request',
          message: '无效的 job 命令。',
          detail: null,
          retryable: false
        }
      } satisfies JobCommandResult)
    }
    return ipcRenderer.invoke(JOB_COMMAND_CHANNEL, parsed) as Promise<JobCommandResult>
  },
  onEvent: (callback) => subscribeRaw<JobEvent>(JOB_EVENT_CHANNELS.event, callback)
}

contextBridge.exposeInMainWorld('winControls', Object.freeze(winControls))
contextBridge.exposeInMainWorld('jobControls', Object.freeze(jobControls))

/**
 * 运行期插件独立平面（口径同 jobControls）：
 * 所有插件 op 复用一条 plugin:command invoke 与一条 plugin:event 订阅，
 * 不进入 PRELOAD_INVOKE_CHANNELS / PRELOAD_EVENT_CHANNELS 白名单。
 */
function invokePluginCommand(command: unknown): Promise<PluginCommandResult> {
  const parsed = parsePluginCommand(command)
  if (!parsed) {
    return Promise.resolve({
      ok: false,
      error: makePluginError('invalid-request', '无效的 plugin 命令。')
    })
  }
  return ipcRenderer.invoke(PLUGIN_COMMAND_CHANNEL, parsed) as Promise<PluginCommandResult>
}

const pluginHost: PluginHostApi = {
  list: async (): Promise<PluginListResult> => {
    const result = await invokePluginCommand({ action: 'list' })
    if (result.ok && 'plugins' in result) return result
    if (!result.ok) return result
    return { ok: false, error: makePluginError('invalid-result', 'plugin:list 返回了意外结果') }
  },
  invoke: async (pluginId, op, args): Promise<PluginInvokeResult> => {
    const result = await invokePluginCommand({ action: 'invoke', pluginId, op, args })
    if (result.ok && 'result' in result) return result
    if (!result.ok) return result
    return { ok: false, error: makePluginError('invalid-result', 'plugin:invoke 返回了意外结果') }
  },
  onChanged: (callback) =>
    subscribeRaw<PluginChangeEvent>(PLUGIN_EVENT_CHANNELS.changed, callback)
}

const harnessBridge: HarnessApi = {
  command: (cmd: HarnessCommand) =>
    ipcRenderer.invoke(HARNESS_COMMAND_CHANNEL, cmd) as Promise<HarnessCommandResult>,
  onStatus: (callback) => subscribeRaw<HarnessStatus>(HARNESS_EVENT_CHANNELS.status, callback),
  onLog: (callback) => subscribeRaw<HarnessLogEvent>(HARNESS_EVENT_CHANNELS.log, callback)
}

contextBridge.exposeInMainWorld('harness', Object.freeze(harnessBridge))
contextBridge.exposeInMainWorld('pluginHost', Object.freeze(pluginHost))
contextBridge.exposeInMainWorld('playerControls', Object.freeze(playerControls))
contextBridge.exposeInMainWorld('pipelineControls', Object.freeze(pipelineControls))
contextBridge.exposeInMainWorld('liveControls', Object.freeze(liveControls))
contextBridge.exposeInMainWorld('livePlane', Object.freeze(livePlane))
contextBridge.exposeInMainWorld('api', api)

// Electron 32+ 已移除 File.path，拖拽文件需通过 webUtils 取真实路径。
// 编辑页文件拖放：拖放捕获由编辑页临时打开（setEditDropCapture），在 preload 隔离世界
// 直接对原生 File 调 webUtils.getPathForFile——不把 File 经 contextBridge 传进 preload
// （跨世界代理在原生拖放下不稳定），取到路径后走 player:drop-paths 回主进程，再由主进程
// 统一以 player:drop 事件回投，和 mpv 子窗 WM_DROPFILES 共用渲染层的分发入口。
let editDropCapture = false
/** preload 的 tsconfig 不含 DOM lib：这里只声明拖放事件用到的结构化字段。 */
interface DropEventLike {
  dataTransfer?: {
    files?: ArrayLike<unknown> | null
    types?: ArrayLike<string> | null
  } | null
  preventDefault(): void
  stopImmediatePropagation(): void
}
type DropListener = (event: DropEventLike) => void
const dropWin = globalThis as unknown as {
  addEventListener?: (type: string, listener: DropListener, capture: boolean) => void
}
const isFileDrag = (event: DropEventLike): boolean => {
  const types = event.dataTransfer?.types
  return !!types && Array.from(types).includes('Files')
}
dropWin.addEventListener?.(
  'dragover',
  (event) => {
    if (!editDropCapture || !isFileDrag(event)) return
    event.preventDefault()
  },
  true
)
dropWin.addEventListener?.(
  'drop',
  (event) => {
    if (!editDropCapture) return
    const files = event.dataTransfer?.files
    if (!files || files.length === 0) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const paths: string[] = []
    for (const file of Array.from(files)) {
      try {
        const nativeFile = file as Parameters<typeof webUtils.getPathForFile>[0]
        const path = (webUtils.getPathForFile(nativeFile) || '').trim()
        if (path && !paths.includes(path)) paths.push(path)
      } catch {
        /* 非本机文件（如浏览器拖图）没有路径 */
      }
    }
    ipcRenderer.send(PLAYER_SEND_CHANNELS.dropPaths, { paths: paths.slice(0, 64) })
  },
  true
)

contextBridge.exposeInMainWorld('filePath', {
  forFile: (file: Parameters<typeof webUtils.getPathForFile>[0]): string => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  setEditDropCapture: (enabled: boolean): void => {
    editDropCapture = enabled === true
  }
})
