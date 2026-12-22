/**
 * 流水线日志回放工具（纯函数，主进程 / 渲染层共用）。
 *
 * 背景：pipeline:log 是独立事件平面，原来只做「实时广播」；页面切走再回来、
 * HMR 重载或窗口重载后，渲染层日志缓冲从空开始，要等到下一条日志才有内容，
 * 长校准等待模型时看起来就是整块空白。
 *
 * 约定：主进程保存最近 N 条已广播日志；preload 每次 onPipelineLog 订阅时向主进程
 * 发一条同通道同步请求（控制载荷 `PIPELINE_LOG_SYNC_REQUEST`），主进程把快照按
 * 原通道回投给该 sender；渲染层按 `seq|ts|level|message` 去重，避免与同时到达的
 * 实时帧重复。
 */
import type { PipelineLogEvent } from './contracts/pipeline'

/** 控制载荷标记：preload → 主进程，请求回放当前日志缓冲。 */
export const PIPELINE_LOG_SYNC_REQUEST = 'pipeline:log:sync-request'

/** 主进程日志环形缓冲上限（与渲染层 LOG_BUFFER_LIMIT 对齐）。 */
export const PIPELINE_LOG_HISTORY_LIMIT = 300

export interface PipelineLogHistory {
  push(event: PipelineLogEvent): void
  snapshot(): PipelineLogEvent[]
  size(): number
}

export function createPipelineLogHistory(limit = PIPELINE_LOG_HISTORY_LIMIT): PipelineLogHistory {
  const capacity = Math.max(1, Math.floor(limit))
  const items: PipelineLogEvent[] = []
  return {
    push(event: PipelineLogEvent): void {
      items.push(event)
      if (items.length > capacity) items.splice(0, items.length - capacity)
    },
    snapshot(): PipelineLogEvent[] {
      return items.slice()
    },
    size(): number {
      return items.length
    }
  }
}

/** 日志帧去重键：同一条 daemon 日志在快照与实时帧里 seq/ts/level/message 完全一致。 */
export function pipelineLogDedupeKey(
  event: Pick<PipelineLogEvent, 'seq' | 'ts' | 'level' | 'message'>
): string {
  return `${String(event.seq)}|${String(event.ts)}|${event.level}|${String(event.message).slice(0, 120)}`
}