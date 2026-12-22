
/**
 * 主进程 IPC 注册入口 —— 只做功能装配与完整性校验。
 *
 * 具体处理器按功能拆在 ./ipc/features/ 下：
 *   config    → 配置读写
 *   ffmpeg    → 外部依赖自检
 *   subtitle  → 字幕 / 媒体文件 IO（选文件、探针、保存、写盘）
 *   calib     → 字幕校准（含 AI 复校编排）
 *   translate → 字幕翻译
 *   transcribe→ 语音转录
 *   compose   → 内嵌字幕（视频 + 字幕 → 单容器）
 *   settings  → 设置服务（Python 持有的 AI / ASR / 目录 / 校准）
 *   status    → Python 环境 / AI 配置自检（只读）
 *   info      → 本地媒体 / 字幕元信息（Python info）
 *   dialog    → 跨功能媒体文件选择（Electron 原生对话框）
 *   download  → 视频下载（画质探测 / 队列下载 / 取消；Round5 媒体服务）
 *   merge     → 音画合并（merge_pair 引擎；panel 挂在 download 页）
 *   split     → 视频切片（split_video 引擎；panel 挂在 download 页）
 *   edit      → 字幕编辑（编辑档 load / save / transform / waveform + 播放器命令 player:command；Round7）
 *   library   → 视频库（scan / thumbs；Round8 A-2，无 Qt Python sidecar）
 *   shell     → 系统壳层打开（shell:open；Round8 A-2，跨功能服务，无导航页）
 *   pipeline  → 流水线命令（pipeline:command；Round8 B-2，常驻 Python daemon 门面）
 *   live      → 实时字幕命令（live:command；Round9 I7，常驻 Python daemon 门面）
 *
 * 每个功能通过 registerFeatureIpc(featureId, handlers) 挂载，
 * unregisterFeatureIpc(featureId) 可只卸下该功能的通道。
 */
import { FEATURE_IPC_CHANNELS, IPC_CHANNEL_LIST, type FeatureId } from '../shared/ipc-contract'
import { agentHostHandlers } from './ipc/features/agent-host'
import { appearanceHandlers } from './ipc/features/appearance'
import { automationHandlers } from './ipc/features/automation'
import { calibHandlers } from './ipc/features/calib'
import { calibAgentHandlers } from './ipc/features/calib-agent'
import { composeHandlers } from './ipc/features/compose'
import { configHandlers } from './ipc/features/config'
import { dialogHandlers } from './ipc/features/dialog'
import { downloadHandlers } from './ipc/features/download'
import { editHandlers } from './ipc/features/edit'
import { ffmpegHandlers } from './ipc/features/ffmpeg'
import { infoHandlers } from './ipc/features/info'
import { libraryHandlers } from './ipc/features/library'
import { liveHandlers, registerOverlayIpc } from './ipc/features/live'
import { mergeHandlers } from './ipc/features/merge'
import { pipelineHandlers } from './ipc/features/pipeline'
import { settingsHandlers } from './ipc/features/settings'
import { settingsActionHandlers } from './ipc/features/settings-actions'
import { shellHandlers } from './ipc/features/shell'
import { statusHandlers } from './ipc/features/status'
import { splitHandlers } from './ipc/features/split'
import { subtitleHandlers } from './ipc/features/subtitle'
import { summaryHandlers } from './ipc/features/summary'
import { transcribeHandlers } from './ipc/features/transcribe'
import { translateHandlers } from './ipc/features/translate'
import { voiceprintHandlers } from './ipc/features/voiceprint'
import { ipcRegistry, registerFeatureIpc, unregisterFeatureIpc } from './ipc/host'
import { registerHarnessIpc } from './ipc/harness-plane'
import { registerJobIpc } from './ipc/job-plane'
import type { FeatureIpcHandlers } from './ipc/registry'

interface FeatureMount {
  readonly id: FeatureId
  readonly handlers: FeatureIpcHandlers
}

/**
 * 功能装配表：顺序即启动注册顺序。
 * 旧 7 项（旧 6 项 + settings）相对顺序不变；compose 作为新增业务功能排在
 * transcribe 之后；status / info / dialog 为跨功能服务；Round5 媒体服务
 * download / merge / split 与 Round7 编辑服务 edit 追加在末尾，不改动既有顺序。
 */
const FEATURE_MOUNTS: readonly FeatureMount[] = [
  { id: 'config', handlers: configHandlers },
  { id: 'ffmpeg', handlers: ffmpegHandlers },
  { id: 'subtitle', handlers: subtitleHandlers },
  { id: 'calib', handlers: calibHandlers },
  { id: 'calibAgent', handlers: calibAgentHandlers },
  { id: 'translate', handlers: translateHandlers },
  { id: 'transcribe', handlers: { ...transcribeHandlers, ...voiceprintHandlers } },
  { id: 'compose', handlers: composeHandlers },
  { id: 'settings', handlers: { ...settingsHandlers, ...settingsActionHandlers } },
  { id: 'status', handlers: statusHandlers },
  { id: 'info', handlers: infoHandlers },
  { id: 'dialog', handlers: dialogHandlers },
  { id: 'download', handlers: downloadHandlers },
  { id: 'merge', handlers: mergeHandlers },
  { id: 'split', handlers: splitHandlers },
  { id: 'edit', handlers: editHandlers },
  { id: 'library', handlers: libraryHandlers },
  { id: 'shell', handlers: shellHandlers },
  { id: 'pipeline', handlers: pipelineHandlers },
  { id: 'live', handlers: liveHandlers },
  { id: 'agentHost', handlers: agentHostHandlers },
  { id: 'automation', handlers: automationHandlers },
  { id: 'appearance', handlers: appearanceHandlers },
  { id: 'summary', handlers: summaryHandlers }
]

/** 注册全部 IPC。须在 app ready 前调用。 */
export function registerIpc(): void {
  for (const mount of FEATURE_MOUNTS) {
    registerFeatureIpc(mount.id, mount.handlers)
  }
  // 悬浮窗独立平面（5 个单向 send）：非契约业务通道，单独挂载。
  registerOverlayIpc()
  // 统一 Job 独立平面（job:command / job:event）：非业务通道，不计入通道表。
  registerJobIpc()
  // 外部 DeepSeek Harness（dsh）独立平面：不计入业务通道契约。
  registerHarnessIpc()
  assertAllChannelsRegistered()
}

/**
 * 启动自检口径 = 契约里的**全部通道**（当前 37 个）：
 * 1. 每个契约通道必须且只能归属一个功能；
 * 2. 每个契约通道必须真的挂到 ipcMain，且不得出现契约外的多余通道。
 * 50 个契约通道（旧 12 / 设置 6 / 服务 4 / compose 1 / 媒体 6 / 编辑 7 + 播放器 1 / 视频库 2 / shell 1 / 流水线 1 / 实时字幕 1 / Agent Host 3 / automation 1 / appearance 1 / summary 1 / calibAgent 1）的逐项兼容断言分别在
 * ipc-registry.test.ts 与 tools/settings/ipc-contract.test.ts 中固化。
 */
function assertAllChannelsRegistered(): void {
  const expected = IPC_CHANNEL_LIST
  const owned = Object.values(FEATURE_IPC_CHANNELS).flat() as readonly string[]
  const duplicated = owned.filter((channel, index) => owned.indexOf(channel) !== index)
  const unowned = expected.filter((channel) => !owned.includes(channel))

  if (duplicated.length || unowned.length) {
    throw new Error(
      `[IPC] 通道归属表不完整：重复归属 ${duplicated.join('、') || '无'}；` +
        `未归属任何功能 ${unowned.join('、') || '无'}。`
    )
  }

  const registered = ipcRegistry.registeredChannels()
  const missing = expected.filter((channel) => !registered.includes(channel))
  const extra = registered.filter((channel) => !(expected as readonly string[]).includes(channel))

  if (missing.length || extra.length || registered.length !== expected.length) {
    throw new Error(
      `[IPC] 启动注册不完整：已注册 ${registered.length}/${expected.length} 个通道；` +
        `缺少 ${missing.join('、') || '无'}；多出 ${extra.join('、') || '无'}。`
    )
  }
}

/** 当前已挂载的功能（供诊断 / 按需卸载使用）。 */
export function registeredIpcFeatures(): readonly FeatureId[] {
  return FEATURE_MOUNTS.filter((mount) => ipcRegistry.hasFeature(mount.id)).map((mount) => mount.id)
}

export { registerFeatureIpc, unregisterFeatureIpc, ipcRegistry }
export type { FeatureIpcHandlers }
