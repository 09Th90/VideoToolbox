/**
 * 切片 Job 适配器：把 split:run 接入统一 JobManager（pool=split，默认并发 1）。
 *
 * - jobId 由渲染层提交前生成（缺省 randomUUID）；运行中取消走 `job:command cancel`；
 * - 取消只依赖 JobManager.abortController → ctx.signal：native 由 split-native 杀掉
 *   当前子进程树、删除在写半成品并保留已完成分段；Python 回退由 media-python 写
 *   cancel.request，由 _op_split_run 轮询取消；
 * - IPC 等 job completion 后映射为既有 SplitRunResult（ok / partial / canceled / failed），
 *   渲染层继续用同一信封渲染，无需理解 Job 快照细节。
 */
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import type {
  MediaServiceError,
  SplitRunOptions,
  SplitRunResult
} from '../../../shared/types'
import type { JobError } from '../../../shared/job-contract'
import type { JobCompletion, JobManager, JobRunner } from '../jobs/job-manager'
import { splitRun, type MediaAdapterDeps } from '../media-python'

export interface SplitJobDeps {
  manager: JobManager
  mediaDeps?: MediaAdapterDeps
  /** 测试注入：替换真实拆片执行器。 */
  runSplit?: (options: SplitRunOptions, deps: MediaAdapterDeps, signal?: AbortSignal) => Promise<SplitRunResult>
}

function jobErrorToMedia(error: JobError | null, fallbackMessage: string): MediaServiceError {
  if (!error) {
    return { code: 'internal', message: fallbackMessage, detail: null, retryable: false }
  }
  return {
    code: error.code || 'internal',
    message: error.message || fallbackMessage,
    detail: error.detail ?? null,
    retryable: error.retryable === true,
    ...(error.partialOutput ? { partialOutput: true } : {})
  }
}

function failedEnvelope(error: JobError | null, fallbackMessage: string): SplitRunResult {
  return {
    ok: false,
    status: 'failed',
    result: null,
    error: jobErrorToMedia(error, fallbackMessage)
  }
}

function isSplitResult(value: unknown): value is SplitRunResult {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.ok === 'boolean' &&
    (record.status === 'ok' ||
      record.status === 'partial' ||
      record.status === 'canceled' ||
      record.status === 'failed' ||
      record.status === 'timeout') &&
    typeof record.error === 'object'
  )
}

function mapCompletion(completion: JobCompletion<SplitRunResult>): SplitRunResult {
  const raw = isSplitResult(completion.result) ? completion.result : null
  if (completion.status === 'canceled') {
    if (raw && raw.status === 'canceled') return raw
    // 取消优先：底层迟到返回成功/失败时，completed 已被 JobManager 改判 canceled；
    // 保留已完成产物引用，但信封状态必须是 canceled。
    const kept =
      raw && (raw.status === 'ok' || raw.status === 'partial') ? raw.result : null
    return {
      ok: false,
      status: 'canceled',
      result: kept,
      error: jobErrorToMedia(completion.error, '切片已取消。')
    }
  }
  if (completion.status === 'succeeded') {
    if (raw && raw.status === 'ok') return raw
    if (raw) return raw
    return {
      ok: true,
      status: 'ok',
      result: {
        source: '',
        outDir: '',
        plannedSegments: 0,
        segments: 0,
        outputs: [],
        warnings: [],
        failed: []
      },
      error: null
    }
  }
  if (raw && (raw.status === 'partial' || raw.status === 'failed' || raw.status === 'canceled')) {
    return raw
  }
  return failedEnvelope(completion.error, '切片失败。')
}

/**
 * 提交并等待一次切片任务。返回前 Job 已落终态；取消由调用方对 `jobId` 发
 * `job:command cancel` 触发。重复 jobId（仍在历史里）按 invalid-request 拒绝。
 */
export async function runSplitJob(
  options: SplitRunOptions,
  deps: SplitJobDeps
): Promise<SplitRunResult> {
  const jobId = (options.jobId || '').trim() || `split-${randomUUID()}`
  const file = (options.file || '').trim()
  const title = `切片 ${path.basename(file) || '视频'}`
  const exec = deps.runSplit ?? splitRun
  const mediaDeps = deps.mediaDeps ?? {}

  const runner: JobRunner<SplitRunResult> = {
    start: (ctx) => exec({ ...options, jobId }, mediaDeps, ctx.signal),
    outcome: (result) => {
      if (result.ok && result.status === 'ok') {
        return {
          status: 'succeeded',
          summary: `${result.result.segments}/${result.result.plannedSegments} 段 → ${result.result.outDir}`,
          retry: false
        }
      }
      if (result.status === 'canceled') {
        return {
          status: 'canceled',
          error: result.error,
          summary:
            result.result && result.result.segments > 0
              ? `已保留 ${result.result.segments}/${result.result.plannedSegments} 段`
              : undefined,
          retry: false
        }
      }
      if (result.status === 'partial') {
        return {
          status: 'failed',
          error: result.error,
          summary: `部分成功 ${result.result.segments}/${result.result.plannedSegments} 段`,
          retry: false
        }
      }
      return { status: 'failed', error: result.error, retry: false }
    },
    errorOutcome: (error) => ({
      status: 'failed',
      error: {
        code: 'internal',
        message: `切片原生执行器异常：${error instanceof Error ? error.message : String(error)}`,
        detail: null,
        retryable: false
      },
      retry: false
    })
  }

  let handle: { jobId: string; completion: Promise<JobCompletion<SplitRunResult>> }
  try {
    handle = deps.manager.submit<SplitRunResult>({
      id: jobId,
      kind: 'split',
      title,
      pool: 'split',
      maxAttempts: 1,
      capabilities: { cancel: true, pause: false, resume: false, retry: false },
      createRunner: () => runner
    })
  } catch (error) {
    const record = error as { code?: string; message?: string; detail?: string | null; retryable?: boolean }
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: {
        code: record.code || 'invalid-request',
        message: record.message || '切片任务提交失败。',
        detail: record.detail ?? null,
        retryable: record.retryable === true
      }
    }
  }

  const completion = await handle.completion
  return mapCompletion(completion)
}