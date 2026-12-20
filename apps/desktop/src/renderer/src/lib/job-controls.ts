/**
 * 渲染层访问统一 Job 平面（window.jobControls）的唯一薄封装。
 *
 * - preload 缺失（旧宿主 / 单测）时返回可读失败，不抛异常；
 * - 组件 / hook 不直接触碰 window.*，统一走本文件。
 */
import type {
  JobCommand,
  JobCommandResult,
  JobControlsApi,
  JobEvent
} from '../../../shared/job-contract'

export function getJobControls(): JobControlsApi | null {
  if (typeof window === 'undefined') return null
  const api = (window as Window & { jobControls?: JobControlsApi }).jobControls
  return api && typeof api.command === 'function' ? api : null
}

export async function sendJobCommand(command: JobCommand): Promise<JobCommandResult> {
  const api = getJobControls()
  if (!api) {
    return {
      ok: false,
      status: 'failed',
      error: {
        code: 'unavailable',
        message: '当前宿主未提供任务控制通道（jobControls）。',
        detail: null,
        retryable: false
      }
    }
  }
  try {
    return await api.command(command)
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      error: {
        code: 'internal',
        message: error instanceof Error ? error.message : String(error),
        detail: null,
        retryable: false
      }
    }
  }
}

export function onJobEvent(callback: (event: JobEvent) => void): () => void {
  const api = getJobControls()
  if (!api || typeof api.onEvent !== 'function') return () => {}
  try {
    return api.onEvent(callback)
  } catch {
    return () => {}
  }
}