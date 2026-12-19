// @version 4.24.0

/**
 * 实时字幕积木的本地类型与常量。
 *
 * 页面组件签名统一使用 app/feature-types 的 FeaturePageProps（active/api/config/events/shell）；
 * 本文件只描述积木内部的数据形状与展示文案，不复制壳层类型，也不复制冻结线协议形状。
 */
import type { LogTone } from '../../ui/primitives'
import type {
  LiveBackend,
  LiveErrorCode,
  LiveLogLevel,
  LiveSourceKind
} from '../../../../shared/types'

/**
 * 连接态：
 * - idle      尚未发起首拉；
 * - starting  首拉 / 重试进行中；
 * - ready     daemon 已应答，快照在位；
 * - failed    daemon 不可用（缺通道 / asr-unavailable / backend-unavailable / engine-error 等）。
 */
export type LiveConnStatus = 'idle' | 'starting' | 'ready' | 'failed'

/** 页内提示级别。 */
export type LiveNoticeKind = 'info' | 'success' | 'warning' | 'error'

export interface LiveNotice {
  title: string
  message?: string
  kind: LiveNoticeKind
}

/** 日志环形缓冲条目（对齐 ui/primitives 的 LogEntry 形状）。 */
export interface LiveLogLine {
  time?: string
  text: string
  tone: LogTone
}

/** 设备枚举条目（由后端状态快照回显；冻结协议暂无独立枚举 op）。 */
export interface LiveDeviceEntry {
  name: string
  default: boolean
}

/** 设备下拉的占位 / 异常口径。 */
export type DeviceNote = 'ok' | 'empty' | 'failed' | 'na'

/** 字幕表上限（对齐 Qt 页 300 条上限）。 */
export const CUE_LIMIT = 300

/** 日志环形缓冲上限。 */
export const LOG_BUFFER_LIMIT = 300

/** 音源三选项（sources/__init__.py 工厂分派键，文案对齐 Qt SOURCE_ITEMS）。 */
export const SOURCE_OPTIONS: ReadonlyArray<{ value: LiveSourceKind; label: string }> = [
  { value: 'loopback', label: '系统内录（WASAPI）' },
  { value: 'mic', label: '麦克风' },
  { value: 'wav', label: 'WAV 文件（回归）' }
]

/**
 * 校准模式展示目录（对齐 Python calib_adapter.MODE_LABELS，18 项）。
 * 值原样交给 live.config.set 的 calib.mode 补丁；术语表与归一在 Python 侧。
 */
export const CALIB_MODES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'bi', label: '中英双语' },
  { value: 'ak', label: '明日方舟' },
  { value: 'ak-ja', label: '明日方舟（日）' },
  { value: 'ak-ko', label: '明日方舟（韩）' },
  { value: 'endo', label: '终末地' },
  { value: 'endo-bi', label: '终末地双语' },
  { value: 'endo-ja', label: '终末地（日）' },
  { value: 'endo-ko', label: '终末地（韩）' },
  { value: 'wwoc', label: '综合手游OST' },
  { value: 'wuwa-ja', label: '鸣潮（日）' },
  { value: 'wuwa-ko', label: '鸣潮（韩）' },
  { value: 'pgr-en', label: '战双（英）' },
  { value: 'pgr-ja', label: '战双（日）' },
  { value: 'ff14', label: 'FF14' },
  { value: 'ffrs', label: 'FFRS' },
  { value: 'pkm', label: '宝可梦' },
  { value: 'react', label: 'React' },
  { value: 'zho', label: '纯中文' }
]

export function sourceLabel(kind: LiveSourceKind): string {
  return SOURCE_OPTIONS.find((item) => item.value === kind)?.label ?? kind
}

/** 后端标记 → 展示文案。 */
export function backendLabel(backend: LiveBackend): string {
  switch (backend) {
    case 'cloud':
      return '云端'
    case 'local':
      return '本地'
    case 'fallback':
      return '回退'
    default:
      return '—'
  }
}

/** 毫秒音频时钟 → mm:ss。 */
export function fmtMs(ms: number): string {
  const value = Math.max(0, Math.round(ms ?? 0))
  const m = Math.floor(value / 60000)
  const s = Math.floor((value % 60000) / 1000)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** live 日志级别 → 日志视图色调。 */
export function logTone(level: LiveLogLevel): LogTone {
  return level
}

/**
 * 服务错误码 → 可读文案。
 * asr-unavailable / backend-unavailable 必须显式可见，不得回退成「运行中」之类成功口径。
 */
export function errorCopy(code: LiveErrorCode, message: string): string {
  switch (code) {
    case 'asr-unavailable':
      return '本机未安装实时引擎（ASR 不可用）'
    case 'backend-unavailable':
      return '后端不可用：云端与本地后端均未就绪'
    case 'invalid-source':
      return '音源类型不支持'
    case 'invalid-device':
      return '音频设备不可用'
    case 'wav-not-found':
      return 'WAV 文件不存在'
    case 'already-running':
      return '实时字幕已在运行'
    case 'engine-error':
      return '实时引擎出错'
    case 'voiceprint-unavailable':
      return message || '声纹过滤不可用：请检查目标声纹、模型文件与模板'
    case 'timeout':
      return '请求超时'
    case 'invalid-request':
      return '请求参数无效'
    case 'internal':
      return '内部错误'
    default:
      return message || '实时字幕服务返回错误'
  }
}
