
import fs from 'node:fs'
import path from 'node:path'
import type { WorkflowState } from './state-machine.js'

export type WorkflowEventType =
  | 'run.started'
  | 'run.resumed'
  | 'state.entered'
  | 'step.finished'
  | 'resume.replay'
  | 'chunk.skipped'
  // 本块中尝试改写上一轮已采纳文本的条目被丢弃（保留其它有效改动，不整块失败）。
  | 'chunk.prev_conflict'
  // P1-1：重试耗尽时仅剔除违规 cue（回退原字幕），保留其余合法改动提交。
  | 'chunk.partial_drop'
  // 运行级 token 预算耗尽导致的跳过（不写入 chunk.skipped 检查点，续跑可重试）。
  | 'chunk.budget_skipped'
  | 'validation.adjudicated'
  // 建议制：校验/提交返回的参考意见、轮末扫描的只读建议（不拦截、不自动改写）。
  | 'validation.advisory'
  | 'consistency.suggestions'
  | 'audit.suggestions'
  // 窗口化并发：proposeWindow 里每个 worker 真实提议的起止（带 window/worker）。
  // 与 runChunk 提交阶段的 step.finished PROPOSE 区分——后者是串行归位时刻，
  // 前者才是 LLM 实际在飞区间，用于按块区间时间戳验证并发重叠。
  | 'chunk.propose.started'
  | 'chunk.propose.finished'
  // v1.2：前缀缓存生命周期打点（warm / renew / rewarm / miss）。
  | 'plan.cache'
  // 提速改造：PLAN 后全片块上下文预扫、run 级全片专名证据、全文前缀护栏事件。
  | 'plan.prescan'
  | 'evidence.global'
  | 'prefix.disabled'
  | 'prefix.fallback'
  | 'run.finished'

export interface WorkflowEvent {
  type: WorkflowEventType
  at: string
  runId: string
  state?: WorkflowState
  chunkId?: string
  data?: Record<string, unknown>
}

/**
 * 追加式检查点日志：一行一个 JSON，崩溃只可能损坏最后一行。
 * 读取时跳过损坏行，恢复点始终落在最后一个完整 `step.finished`。
 */
export class WorkflowEventLog {
  constructor(readonly filePath: string) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
  }

  append(event: WorkflowEvent): void {
    fs.appendFileSync(this.filePath, `${JSON.stringify(event)}\n`, 'utf8')
  }

  read(): WorkflowEvent[] {
    if (!fs.existsSync(this.filePath)) return []
    const events: WorkflowEvent[] = []
    for (const line of fs.readFileSync(this.filePath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        events.push(JSON.parse(line) as WorkflowEvent)
      } catch {
        // 进程被强杀时最后一行可能只写了一半；丢弃该行并从上一检查点恢复。
      }
    }
    return events
  }

  lastFinished(state: WorkflowState): WorkflowEvent | undefined {
    const events = this.read()
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event.type === 'step.finished' && event.state === state) return event
    }
    return undefined
  }

  finishedCommits(): WorkflowEvent[] {
    return this.read().filter((event) => event.type === 'step.finished' && event.state === 'COMMIT')
  }

  finalReport(): Record<string, unknown> | undefined {
    const events = this.read()
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event.type === 'run.finished') return event.data
    }
    return undefined
  }
}
