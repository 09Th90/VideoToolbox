/**
 * 统一主进程 Job 契约（独立 IPC 平面，同 player / pipeline 口径）。
 *
 * - 本文件只放纯类型与常量，node / web 两套 tsconfig 均可编译；
 * - `job:command` 与 `job:event` 为独立平面，不进入 `ipc-contract.ts` 的业务通道
 *   契约与计数；主进程经 `registerJobIpc()` 单独挂载，preload 暴露 `jobControls`；
 * - 渲染层只会拿到 `JobSnapshot`（可序列化快照）；`AbortController`、适配器闭包、
 *   子进程句柄一律只留在主进程 JobManager 内部。
 */

/** 已接入 / 预留的任务种类；本轮只实现 download 与 split。 */
export type JobKind = 'download' | 'split' | 'transcribe' | 'translate' | 'merge'

export type JobStatus =
  | 'queued'
  | 'running'
  | 'pausing'
  | 'paused'
  | 'resuming'
  | 'canceling'
  | 'succeeded'
  | 'failed'
  | 'canceled'

export interface JobError {
  code: string
  message: string
  detail: string | null
  retryable: boolean
  partialOutput?: boolean
}

export interface JobCapabilities {
  cancel: boolean
  pause: boolean
  resume: boolean
  retry: boolean
}

/** 渲染层可见的任务快照。 */
export interface JobSnapshot {
  id: string
  kind: JobKind
  title: string
  status: JobStatus
  stage: string
  /** 0..100；null 表示不确定进度。 */
  progress: number | null
  /** 字节/秒；不适用或未知为 null。 */
  speed: number | null
  /** 剩余秒数；未知为 null。 */
  eta: number | null
  attempt: number
  maxAttempts: number
  capabilities: JobCapabilities
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  error: JobError | null
  resultSummary?: string
  /** 非终态过渡态（暂停中/恢复中/取消中）的附加提示，例如“正在停止下载…”。 */
  message?: string
}

export type JobCommand =
  | { action: 'list' }
  | { action: 'get'; jobId: string }
  | { action: 'cancel'; jobId: string }
  | { action: 'pause'; jobId: string }
  | { action: 'resume'; jobId: string }
  | { action: 'retry'; jobId: string }

export type JobCommandResult =
  | { ok: true; status: 'ok'; jobs: JobSnapshot[]; error: null }
  | { ok: true; status: 'ok'; job: JobSnapshot; error: null }
  | { ok: false; status: 'failed'; error: JobError }

/** 主 → 渲染：任务快照更新（独立事件平面，不进 PRELOAD_EVENT_CHANNELS）。 */
export interface JobEvent {
  snapshot: JobSnapshot
}

/** preload 注入 window.jobControls 的 API。 */
export interface JobControlsApi {
  command(command: JobCommand): Promise<JobCommandResult>
  onEvent(callback: (event: JobEvent) => void): () => void
}

export const JOB_COMMAND_CHANNEL = 'job:command' as const

export const JOB_EVENT_CHANNELS = {
  event: 'job:event'
} as const

export type JobEventChannel = (typeof JOB_EVENT_CHANNELS)[keyof typeof JOB_EVENT_CHANNELS]

export const JOB_EVENT_LIST: readonly JobEventChannel[] = [JOB_EVENT_CHANNELS.event]

export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ['succeeded', 'failed', 'canceled']

export function isTerminalJobStatus(status: JobStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'canceled'
}

/** 归一化主进程收到的未知 command，非法形状返回 null（IPC 边界防御）。 */
export function parseJobCommand(input: unknown): JobCommand | null {
  if (!input || typeof input !== 'object') return null
  const record = input as Record<string, unknown>
  const action = record.action
  if (action === 'list') return { action: 'list' }
  if (
    action !== 'get' &&
    action !== 'cancel' &&
    action !== 'pause' &&
    action !== 'resume' &&
    action !== 'retry'
  ) {
    return null
  }
  if (typeof record.jobId !== 'string' || !record.jobId.trim()) return null
  return { action, jobId: record.jobId.trim() }
}