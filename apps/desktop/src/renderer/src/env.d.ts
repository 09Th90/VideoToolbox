
/// <reference types="vite/client" />
import type { JobControlsApi } from '../../shared/job-contract'
import type { PluginHostApi } from '../../shared/plugin-contract'
import type {
  AgentHostApi,
  CalibAgentApi,
  LiveApi,
  LivePlaneControlsApi,
  OverlayApi,
  PipelineApi,
  PipelineControlsApi,
  PlayerControlsApi,
  SubtitleApi,
  WinControlsApi
} from '../../shared/contracts/ipc-api'
import type { AppearanceApi } from '../../shared/contracts/settings'

declare global {
  /** 构建期由 electron.vite.config.ts 注入的应用版本（源：apps/desktop/package.json）。 */
  const __APP_VERSION__: string

  interface Window {
    api: SubtitleApi & PipelineApi & { live: LiveApi }
    winControls: WinControlsApi
    /**
     * 播放器独立平面（rect send / state 订阅）。运行期由 preload 经
     * `contextBridge.exposeInMainWorld('playerControls', ...)` 合并注入（见 src/preload/index.ts）；
     * 渲染层只允许经 features/edit/api.ts 的 `getPlayerControls()` 触碰本对象。
     */
    playerControls: PlayerControlsApi
    /**
     * 流水线独立平面（state / log 订阅）。运行期由 preload 经
     * `contextBridge.exposeInMainWorld('pipelineControls', ...)` 合并注入（见 src/preload/index.ts）；
     * 口径同 playerControls，不走 invoke 白名单、不计业务通道。
     */
    pipelineControls: PipelineControlsApi
    /**
     * 悬浮窗独立平面（show / hide / setClickThrough / setFontSize / getState / onState）。
     * 运行期由 preload 经 `contextBridge.exposeInMainWorld('liveControls', ...)` 注入；
     * getState() 同步返回 preload 侧缓存，口径同 pipelineControls。
     */
    liveControls: OverlayApi
    /**
     * live daemon 独立平面订阅（state / cues / log）。运行期由 preload 经
     * `contextBridge.exposeInMainWorld('livePlane', ...)` 注入；口径同 pipelineControls。
     */
    livePlane: LivePlaneControlsApi
    /** Agent Host 健康检查（ping / status / onStatus）；P1 只读，不承载业务 RPC。 */
    agentHost: AgentHostApi
    /** 界面背景图读取：主进程缩放后回 data URL。 */
    appearance: AppearanceApi
    /** 统一 Job 独立平面（job:command / job:event）；口径同 pipelineControls，不计业务通道。 */
    jobControls: JobControlsApi
    /** 运行期插件独立平面（plugin:command / plugin:event）；提供 list / invoke / onChanged。 */
    pluginHost: PluginHostApi
    /** 字幕校准作业 API（window.vt.calibAgent）。 */
    vt: { calibAgent: CalibAgentApi }
    filePath?: {
      forFile(file: File): string
      /** 编辑页激活期间由 preload 在隔离世界捕获文件拖放（File 不经 contextBridge）。 */
      setEditDropCapture?(enabled: boolean): void
    }
    /** P6-4 读取的关闭旁路标记：closeWindowNow() 置位后，beforeunload 确认逻辑放行关闭。 */
    __playerCloseBypass?: boolean
  }
}

export {}
