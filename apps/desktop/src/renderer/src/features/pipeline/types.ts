// @version 4.22.5

/**
 * 流水线积木的本地类型与常量。
 *
 * 页面组件签名统一使用 app/feature-types 的 FeaturePageProps（active/api/config/events/shell）；
 * 本文件只描述积木内部的数据形状，不复制壳层类型。
 */
import type { LogTone } from '../../ui/primitives'

/**
 * 连接态：
 * - idle      尚未发起首拉；
 * - starting  首拉 / 重试进行中；
 * - ready     daemon 已应答，快照在位；
 * - failed    daemon 不可用（缺通道 / engine-error / already-running / refuse-prod-state 等）。
 */
export type PipelineConnStatus = 'idle' | 'starting' | 'ready' | 'failed'

/** 页内提示级别。 */
export type PipelineNoticeKind = 'info' | 'success' | 'warning' | 'error'

export interface PipelineNotice {
  title: string
  message?: string
  kind: PipelineNoticeKind
}

/** 日志环形缓冲条目（对齐 ui/primitives 的 LogEntry 形状）。 */
export interface PipelineLogLine {
  time?: string
  text: string
  tone: LogTone
}

/** 并发槽上下限（对齐 Python MIN_WORKERS / MAX_WORKERS）。 */
export const PIPELINE_WORKERS_MIN = 1
export const PIPELINE_WORKERS_MAX = 8

/** 日志环形缓冲上限。 */
export const LOG_BUFFER_LIMIT = 300
