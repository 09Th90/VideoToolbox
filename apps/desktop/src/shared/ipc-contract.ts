
/**
 * 主进程 / preload 之间的 IPC 契约（唯一事实来源）。
 *
 * 只放纯类型与常量：不引入 Electron、Node 或 DOM 依赖，
 * 因此 node 与 web 两套 tsconfig 都能编译。
 *
 * 保持兼容的铁律：
 * - `IpcContract` 的键名就是通道名，改动键名等于破坏现有 12 个旧通道；
 * - 参数列表（args tuple）与返回值必须与迁移前逐个对齐；
 * - 事件通道（`IpcEventContract`）只增不改。
 *
 * 当前共 40 个通道 = 旧 12 个 + 设置服务 4 个（settings:get / patch / test / pickDirectory）
 * + 跨功能服务 3 个（status:get / info:probe / dialog:pickMedia）+ 内嵌字幕 1 个（compose:run）
 * + 媒体服务 5 个（download:probe / download:start / download:cancel / merge:run / split:run）
 * + 编辑服务 4 个（edit:load / edit:save / edit:transform / edit:waveform，Round7）
 * + 播放器命令 1 个（player:command，Round7 Phase 3，归 edit 功能持有）
 * + 视频库 2 个（library:scan / library:thumbs，Round8 A-2）+ shell 1 个（shell:open，Round8 A-2）
 * + 流水线命令 1 个（pipeline:command，Round8 B-2，归 pipeline 功能持有）
 * + 实时字幕命令 1 个（live:command，Round9 I7，归 live 功能持有）
 * + Agent Host 2 个（agentHost:ping / status，P1，归 agentHost 功能持有）
 * + Round14 三个单入口动作通道：settings:action（设置页一次性动作）、
 *   agentHost:control（Host 生命周期 + 只读 RPC 透传）、automation:command（投稿演练 / 视觉计划）。
 *
 * player:rect（send）/ player:state（event）与 pipeline:state / pipeline:log 是独立平面
 *（同 win: 口径），分别定义在 player-contract.ts / pipeline-contract.ts，
 * 不进入本契约与 IpcEventContract，不计业务通道。
 */
import type {
  AgentHostApi,
  AgentHostControlRequest,
  AgentHostControlResult,
  AgentHostPingResult,
  AgentHostStatus,
  AutomationApi,
  AutomationRequest,
  AutomationResult,
  AppearanceImageResult,
  AppConfig,
  CalibAgentCommand,
  CalibAgentCommandResult,
  CalibAgentEvent,
  CalibModeInfo,
  CalibRunOptions,
  CalibRunResult,
  ComposeRunOptions,
  ComposeRunResult,
  ConfigPatch,
  DownloadCancelOptions,
  DownloadCancelResult,
  DownloadProbeResult,
  DownloadRunResult,
  DownloadStartOptions,
  EditorApi,
  EditorLoadResult,
  EditorSaveOptions,
  EditorSaveResult,
  EditorTransformOptions,
  EditorTransformResult,
  EditorWaveformOptions,
  EditorWaveformResult,
  FileMeta,
  FfmpegSelfCheck,
  LogPayload,
  LibraryApi,
  LibraryOpenRequest,
  LibraryOpenResult,
  LibraryScanResult,
  LibraryThumbsResult,
  LiveApi,
  LiveCommandAction,
  LiveCommandResult,
  MediaApi,
  MediaProbeResult,
  MergePreviewResult,
  MergeRunOptions,
  MergeRunResult,
  PickDirectoryOptions,
  PickDirectoryResult,
  PickMediaOptions,
  PickMediaResult,
  PickSaveFileOptions,
  PickSaveFileResult,
  PickSrtOptions,
  PickSrtResult,
  PlayerApi,
  PlayerCommandAction,
  PlayerCommandResult,
  PipelineApi,
  PipelineCommandAction,
  PipelineCommandResult,
  ProgressPayload,
  SaveSrtOptions,
  VoiceprintAction,
  VoiceprintCallResult,
  SettingsActionApi,
  AiDiscoverOptions,
  AiDiscoverResult,
  SettingsActionRequest,
  SettingsActionResult,
  SettingsGetResult,
  SettingsPatch,
  SettingsPatchResult,
  SettingsTestOptions,
  SettingsTestResult,
  SplitRunOptions,
  SplitRunResult,
  StatusGetResult,
  StylePresetsImportResult,
  StylePresetsListResult,
  StylePresetsRemoveResult,
  SubtitleApi,
  SubtitleSummaryRunOptions,
  SubtitleSummaryRunResult,
  TranscribeRunOptions,
  TranscribeRunResult,
  TranslateRunOptions,
  TranslateRunResult,
  WriteSrtOptions,
  WriteSrtResult
} from './types'

/** invoke 通道的签名契约：旧 12 个通道签名保持原样，设置 4 个、服务 3 个、compose 1 个、媒体 5 个、编辑 4 个、播放器 1 个为新增。 */
export interface IpcContract {
  'config:get': { args: []; result: AppConfig }
  'config:set': { args: [patch: ConfigPatch]; result: AppConfig }
  'ffmpeg:check': { args: []; result: FfmpegSelfCheck }
  'calib:modes': { args: []; result: CalibModeInfo[] }
  'subtitle:pickVideos': { args: []; result: { ok: boolean; files: FileMeta[] } }
  'subtitle:probe': { args: [paths: string[]]; result: { ok: boolean; files: FileMeta[] } }
  'subtitle:pickSrt': { args: [options?: PickSrtOptions]; result: PickSrtResult }
  'subtitle:saveSrt': {
    args: [options?: SaveSrtOptions]
    result: { ok: boolean; canceled?: boolean; path?: string }
  }
  'subtitle:writeSrt': { args: [options: WriteSrtOptions]; result: WriteSrtResult }
  'summary:run': { args: [options: SubtitleSummaryRunOptions]; result: SubtitleSummaryRunResult }
  'calib:run': { args: [options: CalibRunOptions]; result: CalibRunResult }
  'calibAgent:command': { args: [command: CalibAgentCommand]; result: CalibAgentCommandResult }
  'translate:run': { args: [options: TranslateRunOptions]; result: TranslateRunResult }
  'transcribe:run': { args: [options: TranscribeRunOptions]; result: TranscribeRunResult }
  'compose:run': { args: [options: ComposeRunOptions]; result: ComposeRunResult }
  'voiceprint:call': { args: [request: VoiceprintAction]; result: VoiceprintCallResult }

  'settings:get': { args: []; result: SettingsGetResult }
  'settings:patch': { args: [patch: SettingsPatch]; result: SettingsPatchResult }
  'settings:test': { args: [options: SettingsTestOptions]; result: SettingsTestResult }
  'settings:pickDirectory': { args: [options?: PickDirectoryOptions]; result: PickDirectoryResult }
  'settings:action': { args: [request: SettingsActionRequest]; result: SettingsActionResult }
  'ai:discover': { args: [options?: AiDiscoverOptions]; result: AiDiscoverResult }

  'status:get': { args: []; result: StatusGetResult }
  'info:probe': { args: [path: string]; result: MediaProbeResult }
  'dialog:pickMedia': { args: [options?: PickMediaOptions]; result: PickMediaResult }
  'dialog:pickSaveFile': { args: [options?: PickSaveFileOptions]; result: PickSaveFileResult }

  'download:probe': { args: [url: string]; result: DownloadProbeResult }
  'download:start': { args: [options: DownloadStartOptions]; result: DownloadRunResult }
  'download:cancel': { args: [options: DownloadCancelOptions]; result: DownloadCancelResult }
  'merge:run': { args: [options: MergeRunOptions]; result: MergeRunResult }
  'merge:preview': { args: [options: MergeRunOptions]; result: MergePreviewResult }
  'split:run': { args: [options: SplitRunOptions]; result: SplitRunResult }

  'edit:load': { args: [file: string]; result: EditorLoadResult }
  'edit:save': { args: [options: EditorSaveOptions]; result: EditorSaveResult }
  'edit:transform': { args: [options: EditorTransformOptions]; result: EditorTransformResult }
  'edit:waveform': { args: [options: EditorWaveformOptions]; result: EditorWaveformResult }
  'edit:presets-list': { args: []; result: StylePresetsListResult }
  'edit:presets-import': { args: []; result: StylePresetsImportResult }
  'edit:presets-remove': { args: [id: string]; result: StylePresetsRemoveResult }

  'player:command': { args: [command: PlayerCommandAction]; result: PlayerCommandResult }

  'library:scan': { args: [folder: string]; result: LibraryScanResult }
  'library:thumbs': { args: [paths: string[]]; result: LibraryThumbsResult }
  'shell:open': { args: [request: LibraryOpenRequest]; result: LibraryOpenResult }

  'pipeline:command': { args: [action: PipelineCommandAction]; result: PipelineCommandResult }

  'live:command': { args: [action: LiveCommandAction]; result: LiveCommandResult }

  'agentHost:ping': { args: []; result: AgentHostPingResult }
  'agentHost:status': { args: []; result: AgentHostStatus }
  'agentHost:control': { args: [request: AgentHostControlRequest]; result: AgentHostControlResult }
  'automation:command': { args: [request: AutomationRequest]; result: AutomationResult }
  'appearance:image': { args: [file: string]; result: AppearanceImageResult }
}

export type IpcChannel = keyof IpcContract
export type IpcArgs<C extends IpcChannel> = IpcContract[C]['args']
export type IpcResult<C extends IpcChannel> = IpcContract[C]['result']

/** 主进程 → 渲染层的单向事件（不经过 invoke/handle）。 */
export interface IpcEventContract {
  'subtitle:log': LogPayload
  'subtitle:progress': ProgressPayload
  'agentHost:status': AgentHostStatus
  'calibAgent:event': CalibAgentEvent
}

export type IpcEventChannel = keyof IpcEventContract

/** 通道名常量：业务代码与 preload 一律从这里取字符串，禁止手写字面量。 */
export const IPC_CHANNELS = {
  configGet: 'config:get',
  configSet: 'config:set',
  ffmpegCheck: 'ffmpeg:check',
  calibModes: 'calib:modes',
  pickVideos: 'subtitle:pickVideos',
  probe: 'subtitle:probe',
  pickSrt: 'subtitle:pickSrt',
  saveSrt: 'subtitle:saveSrt',
  writeSrt: 'subtitle:writeSrt',
  summaryRun: 'summary:run',
  calibRun: 'calib:run',
  calibAgentCommand: 'calibAgent:command',
  translateRun: 'translate:run',
  transcribeRun: 'transcribe:run',
  composeRun: 'compose:run',
  voiceprintCall: 'voiceprint:call',
  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',
  settingsTest: 'settings:test',
  settingsPickDirectory: 'settings:pickDirectory',
  settingsAction: 'settings:action',
  aiDiscover: 'ai:discover',
  statusGet: 'status:get',
  infoProbe: 'info:probe',
  pickMedia: 'dialog:pickMedia',
  pickSaveFile: 'dialog:pickSaveFile',
  downloadProbe: 'download:probe',
  downloadStart: 'download:start',
  downloadCancel: 'download:cancel',
  mergeRun: 'merge:run',
  mergePreview: 'merge:preview',
  splitRun: 'split:run',
  editLoad: 'edit:load',
  editSave: 'edit:save',
  editTransform: 'edit:transform',
  editWaveform: 'edit:waveform',
  editPresetsList: 'edit:presets-list',
  editPresetsImport: 'edit:presets-import',
  editPresetsRemove: 'edit:presets-remove',
  playerCommand: 'player:command',
  libraryScan: 'library:scan',
  libraryThumbs: 'library:thumbs',
  shellOpen: 'shell:open',
  pipelineCommand: 'pipeline:command',
  liveCommand: 'live:command',
  agentHostPing: 'agentHost:ping',
  agentHostStatus: 'agentHost:status',
  agentHostControl: 'agentHost:control',
  automationCommand: 'automation:command',
  appearanceImage: 'appearance:image'
} as const satisfies Record<string, IpcChannel>

/** 事件名常量。 */
export const IPC_EVENTS = {
  log: 'subtitle:log',
  progress: 'subtitle:progress',
  agentHostStatus: 'agentHost:status',
  calibAgentEvent: 'calibAgent:event'
} as const satisfies Record<string, IpcEventChannel>

/**
 * 功能 → 通道归属表。
 * 一个通道只能属于一个功能；表中重复即视为契约错误（注册时也会拦截）。
 * 旧 6 个功能的通道清单保持迁移前原样；settings 为设置功能，独占 4 个设置通道；
 * compose 为新增业务功能（内嵌字幕），紧随 transcribe 之后；status / info / dialog
 * 为跨功能服务，各占 1 个通道；download 3 + merge 1 + split 1 为 Round5 媒体服务；
 * edit 4 个 + player:command 1 个为 Round7（ADR-0003 D10：播放器命令归 edit 功能持有），
 * 追加在归属表末尾，不挤占旧通道。
 */
export const FEATURE_IPC_CHANNELS = {
  config: ['config:get', 'config:set'],
  ffmpeg: ['ffmpeg:check'],
  subtitle: ['subtitle:pickVideos', 'subtitle:probe', 'subtitle:pickSrt', 'subtitle:saveSrt', 'subtitle:writeSrt'],
  calib: ['calib:modes', 'calib:run'],
  calibAgent: ['calibAgent:command'],
  translate: ['translate:run'],
  transcribe: ['transcribe:run', 'voiceprint:call'],
  compose: ['compose:run'],
  settings: ['settings:get', 'settings:patch', 'settings:test', 'settings:pickDirectory', 'settings:action', 'ai:discover'],
  status: ['status:get'],
  info: ['info:probe'],
  dialog: ['dialog:pickMedia', 'dialog:pickSaveFile'],
  download: ['download:probe', 'download:start', 'download:cancel'],
  merge: ['merge:run', 'merge:preview'],
  split: ['split:run'],
  edit: [
    'edit:load',
    'edit:save',
    'edit:transform',
    'edit:waveform',
    'edit:presets-list',
    'edit:presets-import',
    'edit:presets-remove',
    'player:command'
  ],
  library: ['library:scan', 'library:thumbs'],
  shell: ['shell:open'],
  pipeline: ['pipeline:command'],
  live: ['live:command'],
  agentHost: ['agentHost:ping', 'agentHost:status', 'agentHost:control'],
  automation: ['automation:command'],
  appearance: ['appearance:image'],
  summary: ['summary:run']
} as const satisfies Record<string, readonly IpcChannel[]>

export type FeatureId = keyof typeof FEATURE_IPC_CHANNELS

/** 渲染层白名单方法（不含事件订阅）：SubtitleApi / MediaApi / EditorApi / PlayerApi / LibraryApi / PipelineApi / LiveApi / AgentHostApi 的全部 invoke 方法。 */
export type SubtitleInvokeMethod = Exclude<
  keyof (SubtitleApi &
    MediaApi &
    EditorApi &
    PlayerApi &
    LibraryApi &
    PipelineApi &
    LiveApi &
    AgentHostApi &
    SettingsActionApi &
    AutomationApi),
  'onLog' | 'onProgress' | 'onStatus'
>

/**
 * preload 白名单：方法名 → 通道名。
 * 这里的键必须与 `SubtitleApi & MediaApi & EditorApi & PlayerApi & LibraryApi & PipelineApi & LiveApi` 的 invoke 方法完全一致（编译期约束），
 * 渲染层因此只可能触达契约里声明的 40 个通道。
 */
export const PRELOAD_INVOKE_CHANNELS = {
  configGet: IPC_CHANNELS.configGet,
  configSet: IPC_CHANNELS.configSet,
  ffmpegCheck: IPC_CHANNELS.ffmpegCheck,
  calibModes: IPC_CHANNELS.calibModes,
  pickVideos: IPC_CHANNELS.pickVideos,
  probe: IPC_CHANNELS.probe,
  pickSrt: IPC_CHANNELS.pickSrt,
  saveSrt: IPC_CHANNELS.saveSrt,
  writeSrt: IPC_CHANNELS.writeSrt,
  summaryRun: IPC_CHANNELS.summaryRun,
  calibRun: IPC_CHANNELS.calibRun,
  translateRun: IPC_CHANNELS.translateRun,
  transcribeRun: IPC_CHANNELS.transcribeRun,
  composeRun: IPC_CHANNELS.composeRun,
  voiceprintCall: IPC_CHANNELS.voiceprintCall,
  settingsGet: IPC_CHANNELS.settingsGet,
  settingsPatch: IPC_CHANNELS.settingsPatch,
  settingsTest: IPC_CHANNELS.settingsTest,
  pickDirectory: IPC_CHANNELS.settingsPickDirectory,
  action: IPC_CHANNELS.settingsAction,
  aiDiscover: IPC_CHANNELS.aiDiscover,
  statusGet: IPC_CHANNELS.statusGet,
  infoProbe: IPC_CHANNELS.infoProbe,
  pickMedia: IPC_CHANNELS.pickMedia,
  pickSaveFile: IPC_CHANNELS.pickSaveFile,
  downloadProbe: IPC_CHANNELS.downloadProbe,
  downloadStart: IPC_CHANNELS.downloadStart,
  downloadCancel: IPC_CHANNELS.downloadCancel,
  mergeRun: IPC_CHANNELS.mergeRun,
  mergePreview: IPC_CHANNELS.mergePreview,
  splitRun: IPC_CHANNELS.splitRun,
  editLoad: IPC_CHANNELS.editLoad,
  editSave: IPC_CHANNELS.editSave,
  editTransform: IPC_CHANNELS.editTransform,
  editWaveform: IPC_CHANNELS.editWaveform,
  editPresetsList: IPC_CHANNELS.editPresetsList,
  editPresetsImport: IPC_CHANNELS.editPresetsImport,
  editPresetsRemove: IPC_CHANNELS.editPresetsRemove,
  playerCommand: IPC_CHANNELS.playerCommand,
  libraryScan: IPC_CHANNELS.libraryScan,
  libraryThumbs: IPC_CHANNELS.libraryThumbs,
  shellOpen: IPC_CHANNELS.shellOpen,
  pipelineCommand: IPC_CHANNELS.pipelineCommand,
  liveCommand: IPC_CHANNELS.liveCommand,
  ping: IPC_CHANNELS.agentHostPing,
  status: IPC_CHANNELS.agentHostStatus,
  control: IPC_CHANNELS.agentHostControl,
  run: IPC_CHANNELS.automationCommand,
  calibAgentCommand: IPC_CHANNELS.calibAgentCommand,
  appearanceImage: IPC_CHANNELS.appearanceImage
} as const satisfies Record<SubtitleInvokeMethod, IpcChannel> & {
  calibAgentCommand: IpcChannel
  appearanceImage: IpcChannel
}

/** preload 可订阅的事件方法 → 事件通道。 */
export const PRELOAD_EVENT_CHANNELS = {
  onLog: IPC_EVENTS.log,
  onProgress: IPC_EVENTS.progress,
  onAgentHostStatus: IPC_EVENTS.agentHostStatus,
  onCalibAgentEvent: IPC_EVENTS.calibAgentEvent
} as const satisfies Record<
  'onLog' | 'onProgress' | 'onAgentHostStatus' | 'onCalibAgentEvent',
  IpcEventChannel
>

const INVOKE_WHITELIST: ReadonlySet<string> = new Set(Object.values(PRELOAD_INVOKE_CHANNELS))
const EVENT_WHITELIST: ReadonlySet<string> = new Set(Object.values(PRELOAD_EVENT_CHANNELS))

/** preload 调用前的最后一道白名单闸门（invoke）。 */
export function isRendererInvokeChannel(channel: string): channel is IpcChannel {
  return INVOKE_WHITELIST.has(channel)
}

/** preload 订阅前的白名单闸门（事件）。 */
export function isRendererEventChannel(channel: string): channel is IpcEventChannel {
  return EVENT_WHITELIST.has(channel)
}

/** 供注册器与自检使用：通道是否在契约中声明。 */
export function isIpcChannel(channel: string): channel is IpcChannel {
  return (Object.values(IPC_CHANNELS) as string[]).includes(channel)
}

/** 契约中的全部通道（按声明顺序）。 */
export const IPC_CHANNEL_LIST: readonly IpcChannel[] = Object.values(IPC_CHANNELS)

/** 便于日志与报错展示：通道 → 所属功能。 */
export function featureOfChannel(channel: IpcChannel): FeatureId {
  for (const [featureId, channels] of Object.entries(FEATURE_IPC_CHANNELS)) {
    if ((channels as readonly IpcChannel[]).includes(channel)) return featureId as FeatureId
  }
  throw new Error('[IPC] 通道未归属任何功能：' + channel)
}
