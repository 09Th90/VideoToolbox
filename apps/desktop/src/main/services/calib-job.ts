import type { CalibAgentEvent, CalibAgentStartOptions, CalibJobState, CalibJobStatus } from '../../shared/types'
import path from 'node:path'
import type { WorkflowEvent } from '@vt/calib-workflow'
import { AgentEventBridge } from './agent-event-bridge'
import {
  CalibWorkflow,
  NoopProposer,
  StdioCalibToolPort,
  WorkflowCancelledError,
  type CalibToolPort,
  type WorkflowOptions
} from '@vt/calib-workflow'

export interface JobRecord {
  status: CalibJobStatus
  controller: AbortController
  bridge: AgentEventBridge
}

export interface CalibJobServiceOptions {
  workRoot: string
  memoryPath?: string
  serverPath: string
  pythonExe?: string
  pythonArgsPrefix?: string[]
  onEvent?: (event: CalibAgentEvent) => void
  createPort?: () => CalibToolPort
  createWorkflow?: (options: WorkflowOptions) => CalibWorkflow
}

function now(): number {
  return Date.now()
}

/**
 * Main 侧校准作业服务：start/cancel/resume/status。
 * 一作业一 run 一 Python MCP 进程；取消通过 AbortSignal，工作流在下一个状态边界退出。
 */
export class CalibJobService {
  private readonly jobs = new Map<string, JobRecord>()
  private seq = 0

  constructor(private readonly options: CalibJobServiceOptions) {}

  start(input: CalibAgentStartOptions): CalibJobStatus {
    const jobId = `job-${now()}-${++this.seq}`
    const status: CalibJobStatus = {
      jobId,
      state: 'queued',
      stage: 'OPEN',
      sourcePath: input.sourcePath,
      mode: input.mode,
      runId: input.runId ?? jobId,
      parentRunId: input.parentRunId,
      workDir: input.workDir ?? path.join(this.options.workRoot, jobId),
      startedAt: now(),
      updatedAt: now(),
      chunks: 0,
      commits: 0
    }
    const controller = new AbortController()
    const record: JobRecord = { status, controller, bridge: this.createBridge(jobId) }
    this.jobs.set(jobId, record)
    this.emit(record, { type: 'job.started', at: new Date().toISOString(), data: { workDir: status.workDir } })
    void this.execute(record, input)
    return { ...status }
  }

  cancel(jobId: string): CalibJobStatus {
    const record = this.require(jobId)
    if (record.status.state !== 'running' && record.status.state !== 'queued') {
      throw new Error(`作业当前不可取消：${record.status.state}`)
    }
    record.status.state = 'cancelling'
    record.status.updatedAt = now()
    record.controller.abort()
    return { ...record.status }
  }

  resume(jobId: string): CalibJobStatus {
    const record = this.require(jobId)
    if (record.status.state !== 'cancelled' && record.status.state !== 'failed') {
      throw new Error(`作业当前不可恢复：${record.status.state}`)
    }
    const controller = new AbortController()
    record.controller = controller
    record.status.state = 'queued'
    record.status.error = undefined
    record.status.updatedAt = now()
    this.emit(record, { type: 'resumed', at: new Date().toISOString() })
    void this.execute(record, {
      sourcePath: record.status.sourcePath,
      mode: record.status.mode,
      workDir: record.status.workDir,
      runId: record.status.runId,
      parentRunId: record.status.parentRunId
    })
    return { ...record.status }
  }

  status(jobId?: string): CalibJobStatus | CalibJobStatus[] {
    if (jobId) return { ...this.require(jobId).status }
    return [...this.jobs.values()].map((record) => ({ ...record.status }))
  }

  private require(jobId: string): JobRecord {
    const record = this.jobs.get(jobId)
    if (!record) throw new Error(`未知作业：${jobId}`)
    return record
  }

  private createBridge(jobId: string): AgentEventBridge {
    return new AgentEventBridge((event) => this.options.onEvent?.(event))
  }

  private emit(
    record: JobRecord,
    input: Omit<CalibAgentEvent, 'jobId' | 'seq'>
  ): void {
    record.bridge.push({ ...input, jobId: record.status.jobId })
    record.bridge.flush()
  }

  private async execute(record: JobRecord, input: CalibAgentStartOptions): Promise<void> {
    record.status.state = 'running'
    record.status.updatedAt = now()
    const workflow = (this.options.createWorkflow ?? ((options) => new CalibWorkflow(options)))({
      runId: record.status.runId,
      sourcePath: record.status.sourcePath,
      mode: record.status.mode,
      workDir: record.status.workDir,
      maxCues: input.maxCues,
      maxChars: input.maxChars,
      memoryPath: this.options.memoryPath ?? path.join(this.options.workRoot, 'calib-memory.jsonl'),
      parentRunId: record.status.parentRunId,
      proposer: new NoopProposer(),
      createPort:
        this.options.createPort ??
        (() =>
          new StdioCalibToolPort({
            command: this.options.pythonExe ?? process.env.VT_PYTHON_EXE ?? 'py',
            args: this.options.pythonArgsPrefix
              ? [...this.options.pythonArgsPrefix, this.options.serverPath]
              : [this.options.serverPath],
            cwd: process.cwd(),
            timeoutMs: 60000
          })),
      signal: record.controller.signal,
      onEvent: (event) => this.onWorkflowEvent(record, event)
    })
    try {
      const report = await workflow.run()
      record.status.state = 'done'
      record.status.report = report
      record.status.commits = report.committedChunks
      record.status.chunks = report.chunkCount
      record.status.updatedAt = now()
      this.emit(record, { type: 'job.done', at: new Date().toISOString(), data: { report } })
    } catch (error) {
      if (error instanceof WorkflowCancelledError || record.controller.signal.aborted) {
        record.status.state = 'cancelled'
        record.status.updatedAt = now()
        this.emit(record, { type: 'job.cancelled', at: new Date().toISOString() })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      record.status.state = 'failed'
      record.status.error = message
      record.status.updatedAt = now()
      this.emit(record, { type: 'job.failed', at: new Date().toISOString(), data: { error: message } })
    }
  }

  private onWorkflowEvent(record: JobRecord, event: WorkflowEvent): void {
    if (event.type === 'state.entered' && event.state) {
      record.status.stage = event.state
      record.status.updatedAt = now()
      this.emit(record, {
        type: 'stage',
        at: event.at,
        state: event.state
      })
      return
    }
    if (event.type === 'step.finished' && event.state === 'PLAN') {
      record.status.chunks = Number((event.data as { count?: number } | undefined)?.count ?? record.status.chunks)
    }
    if (event.type === 'step.finished' && event.state === 'COMMIT') {
      record.status.commits += 1
      record.status.updatedAt = now()
      this.emit(record, {
        type: 'commit',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: event.data
      })
      return
    }
    if (event.type === 'step.finished' && event.state === 'VALIDATE') {
      this.emit(record, {
        type: 'validation',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: event.data
      })
      return
    }
    if (event.type === 'run.resumed') {
      this.emit(record, { type: 'resumed', at: event.at })
    }
  }
}
