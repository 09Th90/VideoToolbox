
/**
 * 流水线独立事件平面契约（Round8 B-2，口径同 player-contract.ts）。
 *
 * - `pipeline:command` 是业务 invoke 通道（计入 34 通道契约），
 *   签名定义在 ipc-contract.ts；动作 / 结果联合定义在 contracts/pipeline.ts；
 * - `pipeline:state`（主 → 渲染差分状态帧）与 `pipeline:log`（主 → 渲染日志帧）
 *   为独立事件平面：同 player:state 口径，**不进** IpcContract / IpcEventContract，
 *   不计入 34 个业务通道计数，也不进 PRELOAD_EVENT_CHANNELS 白名单闸门；
 * - 通道字面量只允许出现在本文件，main / preload 必须引用这里的常量。
 */
import type {
  PipelineLogEvent,
  PipelineStateEvent
} from './contracts/pipeline'

/** 主 → 渲染：流水线常驻 daemon 的状态 / 日志推送事件（独立平面，不计业务通道）。 */
export const PIPELINE_EVENT_CHANNELS = {
  state: 'pipeline:state',
  log: 'pipeline:log'
} as const

export type PipelineEventChannel =
  (typeof PIPELINE_EVENT_CHANNELS)[keyof typeof PIPELINE_EVENT_CHANNELS]

/** 独立平面事件通道键清单（供门禁 / 测试读取；不含业务 pipeline:command）。 */
export const PIPELINE_EVENT_LIST: readonly PipelineEventChannel[] = [
  PIPELINE_EVENT_CHANNELS.state,
  PIPELINE_EVENT_CHANNELS.log
]

/** 事件载荷类型别名（冻结形状见 contracts/pipeline.ts，本文件不改形状）。 */
export type { PipelineStateEvent, PipelineLogEvent }
