
/**
 * 视频切片积木的唯一宿主服务边界。
 *
 * 只有本文件可以碰宿主 API（components / hooks 一律不得出现 window.*、
 * Node / Electron 或兄弟积木 import）。splitRun 返回服务原意信封；
 * 桥缺失或 IPC 异常时返回可读失败，绝不伪造成功。
 *
 * 文件 / 目录选择不经本文件：共享组件 ui/FileSlot（pickMedia）与
 * ui/DirField（pickDirectory）直接持有 api，本积木无需声明这两个服务。
 */
import type {
  MediaApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type {
  SplitRunOptions,
  SplitRunResult
} from '../../../../shared/contracts/media'

/** 宿主是否实现了媒体通道（FeaturePageProps.api 按 SubtitleApi 声明）。 */
export function splitHostIssue(api: SubtitleApi): string | null {
  return typeof (api as SubtitleApi & Partial<MediaApi>).splitRun !== 'function'
    ? '宿主未提供 split:run；视频切片不可用。'
    : null
}

/** split-run：points 与 durations 恰好一个非空（由 classifySpec 归类后下发）。 */
export async function runSplit(api: SubtitleApi, options: SplitRunOptions): Promise<SplitRunResult> {
  if (splitHostIssue(api)) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: { code: 'host-not-ready', message: '宿主未提供 split:run；本次未执行。', detail: null, retryable: false }
    }
  }
  try {
    return await (api as SubtitleApi & MediaApi).splitRun(options)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: 'engine-error',
        message: '切片调用失败：' + (error instanceof Error ? error.message : String(error)),
        detail: null,
        retryable: false
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * 输入语法归类（只决定 points / durations 填哪个参数，不重写切点）。
 * 规则与引擎 video_split.classify 一致：token 含冒号 → 时间点；不含 → 时长；
 * 混用两种语法 → 返回引擎同款中文错误（由 UI 原样展示，不下发服务）。
 * ------------------------------------------------------------------ */

const TOKEN_SPLIT_RE = /[\s,，;；、]+/
const COLON_RE = /[:：]/

export type SpecKind = 'points' | 'durations'

export type ClassifyResult =
  | { kind: SpecKind; tokens: string[] }
  | { kind: null; error: string }

export function classifySpec(text: string): ClassifyResult {
  const tokens = text.trim().split(TOKEN_SPLIT_RE).filter(Boolean)
  if (tokens.length === 0) {
    return { kind: null, error: '没有可解析的切分输入' }
  }
  const colonFlags = tokens.map((token) => COLON_RE.test(token))
  if (colonFlags.every(Boolean)) return { kind: 'points', tokens }
  if (!colonFlags.some(Boolean)) return { kind: 'durations', tokens }
  const bad = tokens.find((token) => COLON_RE.test(token)) || ''
  const other = tokens.find((token) => !COLON_RE.test(token)) || ''
  return {
    kind: null,
    error:
      `同一份输入里不要混用两种语法（既有时间点 ${bad}，又有 ${other}）；` +
      '请统一成 HH:MM:SS 或 xHyMzS'
  }
}
