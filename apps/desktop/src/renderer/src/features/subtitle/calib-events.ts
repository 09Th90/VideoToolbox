/**
 * 校准页事件归属判定（纯函数，可单测）。
 *
 * 规则：
 * - 当前没有活动作业（current === null）时，第一条非忽略事件可认领为新作业（早到事件先于 start() 返回值）。
 * - 正在忽略的作业（上一轮遗留/启动失败作业）的迟到事件不得认领、不得写入日志或状态。
 * - 已有当前作业时，只接受同一 jobId 的事件。
 */
export function shouldClaimEvent(
  jobId: string,
  current: string | null,
  ignored: ReadonlySet<string>
): boolean {
  if (!jobId) return false
  if (ignored.has(jobId)) return false
  if (current === null) return true
  return jobId === current
}
