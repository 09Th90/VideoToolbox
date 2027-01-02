/**
 * preload 门面契约：聚合各域 DTO 声明 window.vt 暴露的白名单 API。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */
import type { PlayerDropPayload, PlayerPointerPayload, PlayerRectPayload, PlayerStatePayload } from '../player-contract'
import type { AgentHostControlRequest, AgentHostControlResult, AgentHostPingResult, AgentHostStatus, AutomationRequest, AutomationResult, SnapZone, StatusGetResult } from './app'
import type { CalibAgentCommandResult, CalibAgentEvent, CalibAgentStartOptions } from './calib'
import type { LogPayload, ProgressPayload } from './common'
import type { EditorLoadResult, EditorSaveOptions, EditorSaveResult, EditorTransformOptions, EditorTransformResult, EditorWaveformOptions, EditorWaveformResult, PlayerCommandAction, PlayerCommandResult, StylePresetsImportResult, StylePresetsListResult, StylePresetsRemoveResult } from './editor'
import type { LibraryOpenRequest, LibraryOpenResult, LibraryScanResult, LibraryThumbsResult } from './library'
import type { LiveCommandAction, LiveCommandResult, LiveCuesEvent, LiveLogEvent, LiveStateEvent, OverlayResizeAnchor, OverlayState } from './live'
import type { DownloadCancelOptions, DownloadCancelResult, DownloadProbeResult, DownloadRunResult, DownloadStartOptions, MediaProbeResult, MergePreviewResult, MergeRunOptions, MergeRunResult, PickMediaOptions, PickMediaResult, PickSaveFileOptions, PickSaveFileResult, SplitRunOptions, SplitRunResult } from './media'
import type { PipelineCommandAction, PipelineCommandResult, PipelineLogEvent, PipelineStateEvent } from './pipeline'
import type { AiDiscoverOptions, AiDiscoverResult, AppConfig, ConfigPatch, PickDirectoryOptions, PickDirectoryResult, SettingsActionRequest, SettingsActionResult, SettingsGetResult, SettingsPatch, SettingsPatchResult, SettingsTestOptions, SettingsTestResult } from './settings'
import type { CalibModeInfo, CalibRunOptions, CalibRunResult, ComposeRunOptions, ComposeRunResult, FfmpegSelfCheck, FileMeta, PickSrtOptions, PickSrtResult, SaveSrtOptions, SaveSrtResult, SubtitleSummaryRunOptions, SubtitleSummaryRunResult, TranscribeRunOptions, TranscribeRunResult, TranslateRunOptions, TranslateRunResult, VoiceprintAction, VoiceprintCallResult, WriteSrtOptions, WriteSrtResult } from './subtitle'

/** preload 通过 contextBridge 暴露给渲染层的白名单能力。 */
export interface SubtitleApi {
  configGet(): Promise<AppConfig>
  configSet(patch: ConfigPatch): Promise<AppConfig>

  settingsGet(): Promise<SettingsGetResult>
  settingsPatch(patch: SettingsPatch): Promise<SettingsPatchResult>
  settingsTest(options: SettingsTestOptions): Promise<SettingsTestResult>
  pickDirectory(options?: PickDirectoryOptions): Promise<PickDirectoryResult>
  /** ZCode 化：模型列表 / 上下文 / 思考档位自动识别（主进程出网，密钥不回流）。 */
  aiDiscover(options?: AiDiscoverOptions): Promise<AiDiscoverResult>

  /** 跨功能只读 / 壳层服务：不绑定首页，也不触碰设置。 */
  statusGet(): Promise<StatusGetResult>
  infoProbe(path: string): Promise<MediaProbeResult>
  pickMedia(options?: PickMediaOptions): Promise<PickMediaResult>
  /** 原生另存为对话框：仅返回绝对路径，不写盘；取消返回 canceled。 */
  pickSaveFile(options?: PickSaveFileOptions): Promise<PickSaveFileResult>
  /** 壳层文件定位（可选）：在资源管理器中定位输出文件 / 报告；失败返回结构化错误。 */
  shellOpen?(request: LibraryOpenRequest): Promise<LibraryOpenResult>

  ffmpegCheck(): Promise<FfmpegSelfCheck>
  calibModes(): Promise<CalibModeInfo[]>
  pickVideos(): Promise<{ ok: boolean; files: FileMeta[] }>
  probe(paths: string[]): Promise<{ ok: boolean; files: FileMeta[] }>
  pickSrt(opts?: PickSrtOptions): Promise<PickSrtResult>
  saveSrt(opts?: SaveSrtOptions): Promise<SaveSrtResult>
  writeSrt(opts: WriteSrtOptions): Promise<WriteSrtResult>
  /** 发布总结：读源字幕 → AI 生成 10 段时间轴 / 10 个标签 / 中文标题，并落盘 .总结.md。 */
  summaryRun(opts: SubtitleSummaryRunOptions): Promise<SubtitleSummaryRunResult>
  calibRun(opts: CalibRunOptions): Promise<CalibRunResult>
  translateRun(opts: TranslateRunOptions): Promise<TranslateRunResult>
  transcribeRun(opts: TranscribeRunOptions): Promise<TranscribeRunResult>
  composeRun(opts: ComposeRunOptions): Promise<ComposeRunResult>
  /** 字幕样式预设库（字幕编辑「轨道样式」）：列表 / 导入 zip / 删除。可选，宿主未接时 UI 降级。 */
  editPresetsList?(): Promise<StylePresetsListResult>
  editPresetsImport?(): Promise<StylePresetsImportResult>
  editPresetsRemove?(id: string): Promise<StylePresetsRemoveResult>
  /** 声纹面板：查询 / 名单 / 开关 / 录入 / 删除（录入复用 Python 声纹引擎）。 */
  voiceprintCall(request: VoiceprintAction): Promise<VoiceprintCallResult>
  onLog(cb: (payload: LogPayload) => void): () => void
  onProgress(cb: (payload: ProgressPayload) => void): () => void
}

/**
 * 媒体服务（Round5）：画质探测 / 下载 / 取消 / 合并 / 切片。
 * `download:start` 的 Promise 只在任务终态 resolve；运行期通过
 * `subtitle:progress`（scope=download）更新 UI，取消可并发调用（ADR §6.3）。
 */
export interface MediaApi {
  downloadProbe(url: string): Promise<DownloadProbeResult>
  downloadStart(options: DownloadStartOptions): Promise<DownloadRunResult>
  downloadCancel(options: DownloadCancelOptions): Promise<DownloadCancelResult>
  mergeRun(options: MergeRunOptions): Promise<MergeRunResult>
  /** 只读配对预览：ffprobe 有界并发，不创建目录、不写文件、不 spawn ffmpeg。 */
  mergePreview(options: MergeRunOptions): Promise<MergePreviewResult>
  splitRun(options: SplitRunOptions): Promise<SplitRunResult>
}

/**
 * 编辑服务（Round7）：编辑档加载 / 保存导出 / 权威变换 / 波形。
 * 事件复用 subtitle:log / subtitle:progress（scope=edit，ADR D11），故无独立订阅方法。
 */
export interface EditorApi {
  editLoad(file: string, kind?: 'subtitle' | 'danmaku'): Promise<EditorLoadResult>
  editSave(options: EditorSaveOptions): Promise<EditorSaveResult>
  editTransform(options: EditorTransformOptions): Promise<EditorTransformResult>
  editWaveform(options: EditorWaveformOptions): Promise<EditorWaveformResult>
}

export interface WinControlsApi {
  minimize(): void
  toggleMaximize(): void
  close(): void
  /** Windows：把当前拖动交给系统移动循环（保留 Aero Snap / 贴边毛玻璃预览）。 */
  startSystemMove(): void
  /** 按贴靠区域把窗口贴到当前屏幕的工作区。 */
  snapTo(zone: SnapZone): void
  onMaximizedChange(cb: (maximized: boolean) => void): () => void
}

/** 播放器命令 API：经 preload 白名单通道 player:command（计入 30 通道契约）。 */
export interface PlayerApi {
  playerCommand(command: PlayerCommandAction): Promise<PlayerCommandResult>
}

/**
 * 播放器独立平面 API（照 WinControlsApi 口径，exposeInMainWorld('playerControls')）：
 * rect 为单向 send（几何同步），onPlayerState 订阅 player:state 节流事件。
 */
export interface PlayerControlsApi {
  playerRect(rect: PlayerRectPayload): void
  onPlayerState(cb: (payload: PlayerStatePayload) => void): () => void
  /**
   * 视频区鼠标动作（mpv 子窗捕获后由主进程转发）。返回取消订阅函数。
   * 宿主未接这条通道时页面降级为「视频区不可交互」，不伪造点击。
   */
  onPlayerPointer?(cb: (payload: PlayerPointerPayload) => void): () => void
  /**
   * 视频区原生拖放（mpv 子窗 WM_DROPFILES → 主进程 → 渲染层）：文件路径列表。
   * 拖到视频画面松手时 DOM 收不到 drop，这条路保证仍能导入视频 / 字幕 / 弹幕 JSON。
   */
  onPlayerDrop?(cb: (payload: PlayerDropPayload) => void): () => void
}

/** 视频库 API：经 preload 白名单通道 library:scan / library:thumbs / shell:open。 */
export interface LibraryApi {
  libraryScan(folder: string): Promise<LibraryScanResult>
  libraryThumbs(paths: string[]): Promise<LibraryThumbsResult>
  shellOpen(request: LibraryOpenRequest): Promise<LibraryOpenResult>
}

/** 流水线 API：经 preload 白名单通道 pipeline:command（计入 34 通道契约）。 */
export interface PipelineApi {
  pipelineCommand(action: PipelineCommandAction): Promise<PipelineCommandResult>
}

/**
 * 流水线独立平面 API（照 PlayerControlsApi 口径，exposeInMainWorld('pipelineControls')）：
 * onPipelineState 订阅差分状态，onPipelineLog 订阅日志；不走 invoke 白名单、不计业务通道。
 */
export interface PipelineControlsApi {
  onPipelineState(cb: (payload: PipelineStateEvent) => void): () => void
  onPipelineLog(cb: (payload: PipelineLogEvent) => void): () => void
}

/** 业务通道 API（preload 暴露于 window.api.live）。 */
export interface LiveApi {
  liveCommand(action: LiveCommandAction): Promise<LiveCommandResult>
}

/**
 * live daemon 独立平面订阅（口径同 PipelineControlsApi）：
 * state / cues / log 三平面事件；不走 invoke 白名单、不计业务通道。
 */
export interface LivePlaneControlsApi {
  onLiveState(cb: (payload: LiveStateEvent) => void): () => void
  onLiveCues(cb: (payload: LiveCuesEvent) => void): () => void
  onLiveLog(cb: (payload: LiveLogEvent) => void): () => void
}

/** 悬浮窗独立平面 API（preload 暴露于 window.liveControls，对齐 pipelineControls 口径）。 */
export interface OverlayApi {
  /** 显示悬浮窗（首显回底部）。 */
  show(): void
  /** 隐藏悬浮窗（不销毁窗口）。 */
  hide(): void
  /** 切换鼠标穿透；穿透时全窗无输入（滚轮 / 菜单 / 拖拽均不可用）。 */
  setClickThrough(enabled: boolean): void
  /** 字号微调；delta 通常为 ±2；主进程执行 main 14–72 钳制与 sub 派生。 */
  setFontSize(delta: number): void
  /** 宽度增量；anchor 决定固定边（默认 center）。高度由内容实测自动决定。 */
  resizeWidth(delta: number, anchor?: OverlayResizeAnchor): void
  /** 渲染层实测内容高度上报（自动高度，防止换行被裁）。 */
  reportContentHeight(height: number): void
  /** 自绘拖动：按屏幕像素增量移动窗口。 */
  moveBy(dx: number, dy: number): void
  /** 取当前悬浮窗状态快照。 */
  getState(): OverlayState
  /** 订阅状态变化；返回取消函数。 */
  onState(cb: (state: OverlayState) => void): () => void
}

/** window.agentHost：宿主健康检查与状态订阅；业务 RPC 在 P6 起由 CalibrationJobService 收口。 */
export interface AgentHostApi {
  ping(): Promise<AgentHostPingResult>
  status(): Promise<AgentHostStatus>
  /** Round14：启动 / 停止 / 重启 Host，或透传只读 RPC（capabilities / rpc）。 */
  control(request: AgentHostControlRequest): Promise<AgentHostControlResult>
  onStatus(cb: (status: AgentHostStatus) => void): () => void
}

/** window.vt.calibAgent：字幕校准作业 API；只暴露白名单命令与事件订阅。 */
export interface CalibAgentApi {
  start(options: CalibAgentStartOptions): Promise<CalibAgentCommandResult>
  cancel(jobId: string): Promise<CalibAgentCommandResult>
  resume(jobId: string): Promise<CalibAgentCommandResult>
  status(jobId?: string): Promise<CalibAgentCommandResult>
  probe(options?: { warmup?: boolean }): Promise<CalibAgentCommandResult>
  resolve(sourcePath: string, mode: string): Promise<CalibAgentCommandResult>
  lineage(options: {
    sourcePath: string
    mode: string
    forced?: boolean
    round?: 'R1' | 'R2' | 'SUMMARY'
    resume?: boolean
    stopAfter?: 'R1' | 'R2' | 'SUMMARY'
  }): Promise<CalibAgentCommandResult>
  lineageStatus(lineageId: string): Promise<CalibAgentCommandResult>
  lineageResume(lineageId: string): Promise<CalibAgentCommandResult>
  lineageCancel(lineageId: string): Promise<CalibAgentCommandResult>
  summary(lineageId: string): Promise<CalibAgentCommandResult>
  forceRerun(sourcePath: string, mode: string, round: 'R1' | 'R2' | 'SUMMARY'): Promise<CalibAgentCommandResult>
  onEvent(cb: (event: CalibAgentEvent) => void): () => void
}

/** window.api 上的三组新入口（preload 白名单）。 */
export interface SettingsActionApi {
  action(request: SettingsActionRequest): Promise<SettingsActionResult>
}

export interface AutomationApi {
  run(request: AutomationRequest): Promise<AutomationResult>
}
