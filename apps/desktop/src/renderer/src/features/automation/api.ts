
/**
 * 自动化积木的服务边界（唯一接触 preload 方法 / 通道语义的文件）。
 *
 * 页面只调用本文件导出的函数，不认识 automation:* / dialog:* 通道名。
 *
 * 封装的真实通道：
 * - window.api.run({ action: 'harnessProbe' | 'visionPlan' | 'biliDryRun' | 'biliFakeSubmit' })；
 * - dialog:pickMedia 选择视频 / 图片；dialog:pickDirectory 选择素材目录。
 *
 * biliFakeSubmit 只打本机假服务（主进程侧固定端点），永不请求真实 B 站；
 * 桥缺失、假服务不可达或本地校验未过时，如实返回失败信封，不伪造成功。
 */
import type {
  AutomationRequest,
  AutomationResult
} from '../../../../shared/contracts/app'
import type {
  AutomationApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type {
  PickMediaOptions,
  PickMediaResult
} from '../../../../shared/contracts/media'
import type {
  PickDirectoryOptions,
  PickDirectoryResult
} from '../../../../shared/contracts/settings'

type FullApi = SubtitleApi & Partial<AutomationApi>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface AutomationApiBoundary {
  /** 自动化命令通道是否在位。 */
  runAvailable: boolean
  run(request: AutomationRequest): Promise<AutomationResult>
  pickMedia(options?: PickMediaOptions): Promise<PickMediaResult>
  pickDirectory(options?: PickDirectoryOptions): Promise<PickDirectoryResult>
}

export function createAutomationApi(bridge?: SubtitleApi): AutomationApiBoundary {
  const candidate = bridge as FullApi | undefined
  const runAvailable = typeof candidate?.run === 'function'

  return {
    runAvailable,

    async run(request) {
      if (typeof candidate?.run !== 'function') {
        return {
          ok: false,
          action: request.action,
          message: '宿主未提供自动化命令通道。',
          error: 'bridge-missing'
        }
      }
      try {
        return await candidate.run(request)
      } catch (error) {
        return {
          ok: false,
          action: request.action,
          message: '自动化命令调用失败',
          error: errorText(error)
        }
      }
    },

    async pickMedia(options) {
      if (typeof candidate?.pickMedia !== 'function') {
        return { ok: false, error: '宿主未提供媒体选择对话框。' }
      }
      try {
        return await candidate.pickMedia(options)
      } catch (error) {
        return { ok: false, error: '媒体选择失败：' + errorText(error) }
      }
    },

    async pickDirectory(options) {
      if (typeof candidate?.pickDirectory !== 'function') {
        return { ok: false, error: '宿主未提供目录选择对话框。' }
      }
      try {
        return await candidate.pickDirectory(options)
      } catch (error) {
        return { ok: false, error: '目录选择失败：' + errorText(error) }
      }
    }
  }
}
