
/**
 * 流水线积木的唯一宿主服务边界（Round8 B-2）。
 *
 * 壳层通过 FeaturePageProps.api 注入 preload 白名单，页面再把它交给本文件；
 * 页面 / hooks / components 本身不接触任何通道名，也不直接读 window.api。
 *
 * 封装的真实通道：pipeline:command（14 个冻结 op）；
 * 状态 / 日志订阅走独立平面 window.pipelineControls（onPipelineState / onPipelineLog），
 * 同 player:state 口径，不计业务 invoke 通道；打开目录复用既有 shell:open，
 * 目录浏览复用 settings:pickDirectory（只回填输入框，不写配置）。
 *
 * 桥缺失或方法形状不符时如实返回失败信封 / 空取消函数，不伪造成功。
 */
import type {
  LibraryApi,
  PipelineApi,
  PipelineControlsApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type { LibraryOpenResult } from '../../../../shared/contracts/library'
import type {
  PickMediaOptions,
  PickMediaResult
} from '../../../../shared/contracts/media'
import type {
  PipelineCommandAction,
  PipelineCommandResult,
  PipelineLogEvent,
  PipelineStateEvent
} from '../../../../shared/contracts/pipeline'
import type { PickDirectoryResult } from '../../../../shared/contracts/settings'

type FullApi = SubtitleApi & Partial<PipelineApi> & Partial<LibraryApi>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** command 失败信封（宿主缺方法 / IPC 异常时如实返回，不伪造成功）。 */
function commandUnavailable(message: string): PipelineCommandResult {
  return {
    ok: false,
    status: 'failed',
    error: { code: 'internal', message, detail: null, retryable: false }
  }
}

interface PipelineControlsWindow {
  pipelineControls?: Partial<PipelineControlsApi>
  filePath?: { forFile?: (file: File) => string }
}

/** 取独立事件平面桥；桥缺失或方法形状不符返回 null，由调用方降级。 */
function resolveControls(): Partial<PipelineControlsApi> | null {
  if (typeof window === 'undefined') return null
  const controls = (window as unknown as PipelineControlsWindow).pipelineControls
  if (
    controls &&
    typeof controls.onPipelineState === 'function' &&
    typeof controls.onPipelineLog === 'function'
  ) {
    return controls
  }
  return null
}

/** 积木对外暴露的服务方法（页面只依赖这一层）。 */
export interface PipelineApiBoundary {
  /** 下发 14 个冻结 op 之一；返回 daemon 原样信封。 */
  command(action: PipelineCommandAction): Promise<PipelineCommandResult>
  /** 订阅差分状态；事件流不可用时返回空取消函数。 */
  onState(cb: (payload: PipelineStateEvent) => void): () => void
  /** 订阅流水线日志；事件流不可用时返回空取消函数。 */
  onLog(cb: (payload: PipelineLogEvent) => void): () => void
  /** 独立事件平面是否在位；false 时页面必须提示「事件流不可用」，不得假装在线。 */
  streamAvailable: boolean
  /** 系统默认程序打开路径，或资源管理器定位并选中。 */
  openPath(path: string, reveal: boolean): Promise<LibraryOpenResult>
  /** 浏览选择目录；选中只回填输入框，不写回全局配置。 */
  browseDir(current: string): Promise<PickDirectoryResult>
  /** 选择视频/音频/字幕/txt 文件。 */
  pickMedia(options?: PickMediaOptions): Promise<PickMediaResult>
  /** Electron 32+ 拖拽文件取真实路径。 */
  pathForFile(file: File): string
}

export function createPipelineApi(bridge?: SubtitleApi): PipelineApiBoundary {
  const candidate = bridge as FullApi | undefined
  const controls = resolveControls()
  const streamAvailable = Boolean(controls)

  return {
    streamAvailable,

    async command(action) {
      if (typeof candidate?.pipelineCommand !== 'function') {
        return commandUnavailable('宿主未提供 pipeline:command 通道；流水线不可用。')
      }
      try {
        return await candidate.pipelineCommand(action)
      } catch (error) {
        return commandUnavailable('流水线调用异常：' + errorText(error))
      }
    },

    onState(cb) {
      if (controls?.onPipelineState) return controls.onPipelineState(cb)
      return () => {}
    },

    onLog(cb) {
      if (controls?.onPipelineLog) return controls.onPipelineLog(cb)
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

    async browseDir(current) {
      if (typeof candidate?.pickDirectory !== 'function') {
        return { ok: false, error: '宿主未提供目录选择通道。' }
      }
      try {
        return await candidate.pickDirectory({ title: '选择下载目录', defaultPath: current.trim() || undefined })
      } catch (error) {
        return { ok: false, error: '目录选择失败：' + errorText(error) }
      }
    },

    async pickMedia(options) {
      if (typeof candidate?.pickMedia !== 'function') {
        return { ok: false, code: 'dialog-failed', error: '宿主未提供文件选择通道。' }
      }
      try {
        return await candidate.pickMedia(options)
      } catch (error) {
        return { ok: false, code: 'dialog-failed', error: '文件选择失败：' + errorText(error) }
      }
    },

    pathForFile(file) {
      const bridge = (window as unknown as PipelineControlsWindow).filePath
      return bridge?.forFile?.(file) ?? ''
    }
  }
}
