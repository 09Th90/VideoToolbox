
/**
 * 实时字幕积木的唯一宿主服务边界（Round9 C-3）。
 *
 * 壳层通过 FeaturePageProps.api 注入 preload 白名单，页面再把它交给本文件；
 * 页面 / hooks / components 本身不接触通道名，也不直接读 window.api。
 *
 * 封装的真实通道：live:command（8 个 op）；
 * 状态 / 字幕 / 日志订阅走独立平面 window.livePlane（onLiveState / onLiveCues / onLiveLog），
 * 同 pipelineControls 口径，不计业务 invoke 通道；悬浮窗 show / hide / 穿透 / 字号 / 状态
 * 走独立平面 window.liveControls（OverlayApi）；打开目录复用既有 shell:open，WAV 选择复用 dialog:pickMedia。
 *
 * 桥缺失或方法形状不符时如实返回失败信封 / 空取消函数，不伪造成功。
 */
import type {
  LibraryApi,
  LiveApi,
  LivePlaneControlsApi,
  OverlayApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type { LibraryOpenResult } from '../../../../shared/contracts/library'
import type {
  LiveCommandAction,
  LiveCommandResult,
  LiveCuesEvent,
  LiveLogEvent,
  LiveStateEvent,
  OverlayState
} from '../../../../shared/contracts/live'
import type { PickMediaResult } from '../../../../shared/contracts/media'
import type { VoiceprintCallResult } from '../../../../shared/contracts/subtitle'

type FullApi = SubtitleApi & Partial<LiveApi> & Partial<LibraryApi>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** command 失败信封（宿主缺方法 / IPC 异常时如实返回，不伪造成功）。 */
function commandUnavailable(message: string): LiveCommandResult {
  return {
    ok: false,
    status: 'failed',
    error: { code: 'internal', message, detail: null, retryable: false }
  }
}

/**
 * 三平面订阅桥与悬浮窗平面分桥注入（口径同 pipelineControls / playerControls）：
 * - window.livePlane ：live:state / live:cues / live:log 三个独立平面（LivePlaneControlsApi）；
 * - window.liveControls ：悬浮窗 show / hide / 穿透 / 字号 / 状态（OverlayApi）。
 * 方法缺失时对应订阅返回空取消函数，页面据此降级，不假装事件流在线。
 */
interface LivePlaneWindow {
  livePlane?: Partial<LivePlaneControlsApi>
}

interface LiveOverlayWindow {
  liveControls?: Partial<OverlayApi>
}

/** 取三平面桥；桥缺失或方法形状不符返回 null，由调用方降级。 */
function resolvePlane(): Partial<LivePlaneControlsApi> | null {
  if (typeof window === 'undefined') return null
  const plane = (window as unknown as LivePlaneWindow).livePlane
  if (
    plane &&
    typeof plane.onLiveState === 'function' &&
    typeof plane.onLiveCues === 'function' &&
    typeof plane.onLiveLog === 'function'
  ) {
    return plane
  }
  return null
}

/** 取悬浮窗桥；桥缺失或方法形状不符返回 null，由调用方降级。 */
function resolveOverlay(): Partial<OverlayApi> | null {
  if (typeof window === 'undefined') return null
  const overlay = (window as unknown as LiveOverlayWindow).liveControls
  if (overlay && typeof overlay.show === 'function' && typeof overlay.hide === 'function') {
    return overlay
  }
  return null
}

/** 积木对外暴露的服务方法（页面只依赖这一层）。 */
export interface LiveApiBoundary {
  /** 三平面事件流是否在位；false 时页面必须提示「事件流不可用」，不得假装在线。 */
  streamAvailable: boolean
  /** 悬浮窗平面是否在位。 */
  overlayAvailable: boolean
  /** 下发 8 个 op 之一；返回 daemon 原样信封。 */
  command(action: LiveCommandAction): Promise<LiveCommandResult>
  /** 读取已有声纹库（模板 / 启用名单）；复用 voiceprint:call，不新增通道。 */
  voiceprintStatus(): Promise<VoiceprintCallResult>
  /** 订阅运行态 / 状态快照；事件流不可用时返回空取消函数。 */
  onState(cb: (payload: LiveStateEvent) => void): () => void
  /** 订阅字幕帧；事件流不可用时返回空取消函数。 */
  onCues(cb: (payload: LiveCuesEvent) => void): () => void
  /** 订阅日志帧；事件流不可用时返回空取消函数。 */
  onLog(cb: (payload: LiveLogEvent) => void): () => void
  /** 显示悬浮窗。 */
  showOverlay(): void
  /** 隐藏悬浮窗（不销毁窗口）。 */
  hideOverlay(): void
  /** 字号微调（±2）。 */
  overlaySetFontSize(delta: number): void
  /** 宽度增量（>0 变宽，<0 变窄）；锚点默认居中。 */
  overlayResizeWidth(delta: number): void
  /**
   * 设置鼠标穿透。穿透态下悬浮窗收不到任何指针事件（拖不动、右键菜单也打不开），
   * 页面必须保留一个「取消穿透」出口，避免用户把自己锁死。
   */
  overlaySetClickThrough(enabled: boolean): void
  /** 取当前悬浮窗状态快照；不可用时返回 null。 */
  overlayGetState(): OverlayState | null
  /** 订阅悬浮窗状态变化；平面不可用时返回空取消函数。 */
  overlayOnState(cb: (state: OverlayState) => void): () => void
  /** 系统默认程序打开路径，或资源管理器定位并选中。 */
  openPath(path: string, reveal: boolean): Promise<LibraryOpenResult>
  /** 浏览选择回归 WAV；选中只回填路径，不写回配置。 */
  browseWav(): Promise<PickMediaResult>
}

export function createLiveApi(bridge?: SubtitleApi): LiveApiBoundary {
  const candidate = bridge as FullApi | undefined
  const plane = resolvePlane()
  const overlay = resolveOverlay()
  const streamAvailable = Boolean(
    plane?.onLiveState && plane?.onLiveCues && plane?.onLiveLog
  )
  const overlayAvailable = Boolean(overlay?.show && overlay?.hide)

  // preload 按 A.9 将 live 业务命令嵌套于 window.api.live.liveCommand；
  // 兼容扁平直挂与嵌套两种形状，解析不到才如实降级为不可用信封。
  const nestedLive = (candidate as { live?: Partial<LiveApi> } | undefined)?.live
  const liveCommand: LiveApi['liveCommand'] | undefined =
    typeof candidate?.liveCommand === 'function'
      ? candidate.liveCommand
      : typeof nestedLive?.liveCommand === 'function'
        ? nestedLive.liveCommand
        : undefined

  return {
    streamAvailable,
    overlayAvailable,

    async command(action) {
      if (typeof liveCommand !== 'function') {
        return commandUnavailable('宿主未提供 live:command 通道；实时字幕不可用。')
      }
      try {
        return await liveCommand(action)
      } catch (error) {
        return commandUnavailable('实时字幕调用异常：' + errorText(error))
      }
    },

    async voiceprintStatus() {
      if (typeof candidate?.voiceprintCall !== 'function') {
        return { ok: false, error: '宿主未提供 voiceprint:call 通道；声纹库不可用。' }
      }
      try {
        return await candidate.voiceprintCall({ action: 'status' })
      } catch (error) {
        return { ok: false, error: '读取声纹库失败：' + errorText(error) }
      }
    },

    onState(cb) {
      if (plane?.onLiveState) return plane.onLiveState(cb)
      return () => {}
    },

    onCues(cb) {
      if (plane?.onLiveCues) return plane.onLiveCues(cb)
      return () => {}
    },

    onLog(cb) {
      if (plane?.onLiveLog) return plane.onLiveLog(cb)
      return () => {}
    },

    showOverlay() {
      overlay?.show?.()
    },

    hideOverlay() {
      overlay?.hide?.()
    },

    overlaySetFontSize(delta) {
      if (!Number.isFinite(delta) || delta === 0) return
      overlay?.setFontSize?.(delta)
    },

    overlayResizeWidth(delta) {
      if (!Number.isFinite(delta) || delta === 0) return
      overlay?.resizeWidth?.(delta, 'center')
    },

    overlaySetClickThrough(enabled) {
      overlay?.setClickThrough?.(Boolean(enabled))
    },

    overlayGetState() {
      try {
        return overlay?.getState ? overlay.getState() : null
      } catch {
        return null
      }
    },

    overlayOnState(cb) {
      if (overlay?.onState) return overlay.onState(cb)
      return () => {}
    },

    async openPath(path, reveal) {
      if (typeof candidate?.shellOpen !== 'function') {
        return { ok: false, error: { code: 'internal', message: '宿主未提供 shell:open 通道；无法打开目录。' } }
      }
      try {
        return await candidate.shellOpen({ path, reveal })
      } catch (error) {
        return { ok: false, error: { code: 'internal', message: '打开目录失败：' + errorText(error) } }
      }
    },

    async browseWav() {
      if (typeof candidate?.pickMedia !== 'function') {
        return { ok: false, error: '宿主未提供 dialog:pickMedia 通道。' }
      }
      try {
        return await candidate.pickMedia({ title: '选择 WAV（16 kHz / 单声道 / 16-bit）' })
      } catch (error) {
        return { ok: false, error: '文件选择失败：' + errorText(error) }
      }
    }
  }
}
