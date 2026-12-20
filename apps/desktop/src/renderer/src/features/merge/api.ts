
/**
 * 音画合并积木的唯一宿主服务边界。
 *
 * 只有本文件可以碰宿主 API（components / hooks 一律不得出现 window.*、
 * Node / Electron 或兄弟积木 import）。mergeRun 返回服务原意信封；
 * 桥缺失或 IPC 异常时返回可读失败，绝不伪造成功。
 *
 * 目录 / 文件选择不经本文件：共享组件 ui/DirField（pickDirectory）与
 * ui/FileSlot（pickMedia）直接持有 api，本积木无需声明这两个服务。
 */
import type {
  MediaApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type {
  MergePreviewResult,
  MergeRunOptions,
  MergeRunResult
} from '../../../../shared/contracts/media'

/** 宿主是否实现了媒体通道（FeaturePageProps.api 按 SubtitleApi 声明）。 */
export function mergeHostIssue(api: SubtitleApi): string | null {
  return typeof (api as SubtitleApi & Partial<MediaApi>).mergeRun !== 'function'
    ? '宿主未提供 merge:run；音画合并不可用。'
    : null
}

/** merge-run：auto 模式由服务内部 scan_media + smart_pair 配对；manual 模式 pairs 必填。 */
export async function runMerge(api: SubtitleApi, options: MergeRunOptions): Promise<MergeRunResult> {
  if (mergeHostIssue(api)) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: { code: 'host-not-ready', message: '宿主未提供 merge:run；本次未执行。', detail: null, retryable: false }
    }
  }
  try {
    return await (api as SubtitleApi & MediaApi).mergeRun(options)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: 'engine-error',
        message: '合并调用失败：' + (error instanceof Error ? error.message : String(error)),
        detail: null,
        retryable: false
      }
    }
  }
}

/** merge-preview：只读配对预览；宿主未实现时返回可读失败，绝不伪造成功。 */
export async function previewMerge(
  api: SubtitleApi,
  options: MergeRunOptions
): Promise<MergePreviewResult> {
  const candidate = api as SubtitleApi & Partial<MediaApi>
  if (typeof candidate.mergePreview !== 'function') {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: { code: 'host-not-ready', message: '宿主未提供 merge:preview；无法生成配对预览。', detail: null, retryable: false }
    }
  }
  try {
    return await candidate.mergePreview(options)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: 'engine-error',
        message: '合并预览调用失败：' + (error instanceof Error ? error.message : String(error)),
        detail: null,
        retryable: false
      }
    }
  }
}

/** 手动模式字幕归一：ssa 按 ass 传（服务同族处理）；其它格式返回 null 并提示。 */
export function subtitleTypeOf(path: string): 'srt' | 'ass' | null {
  const value = path.trim().toLowerCase()
  if (value.endsWith('.srt')) return 'srt'
  if (value.endsWith('.ass') || value.endsWith('.ssa')) return 'ass'
  return null
}

/** 手动模式出参装配（ADR §5.4 冻结字段；audioType 恒 auto 由服务实测编码）。 */
export function buildManualPairs(
  video: string,
  audio: string,
  subtitle: string
): MergeRunOptions['pairs'] {
  const subtitleType = subtitle.trim() ? subtitleTypeOf(subtitle) : null
  if (!subtitle.trim() || !subtitleType) return [{ video, audio, subtitle: null, subtitleType: null, audioType: 'auto' }]
  return [{ video, audio, subtitle, subtitleType, audioType: 'auto' }]
}
