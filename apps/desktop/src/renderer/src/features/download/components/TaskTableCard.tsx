/**
 * 并行下载任务表：任务 / 链接 / 画质 / 进度 / 速度 / 剩余 / 状态 / 保存位置。
 *
 * ADR-110 起：
 *   - 运行中任务可暂停 / 继续 / 取消（经统一 Job 平面）；失败或已取消且能力允许时可重试；
 *   - 速度 / 剩余来自 Python 进度遥测（解析不到显示「—」，不臆造）；
 *   - 完成不自动打开文件夹，保存位置列提供「复制路径」。
 */
import { Btn, Spin } from '../../../ui/primitives'
import { fmtBytes, fmtDuration } from '../../../lib/format'
import {
  DOWNLOAD_CONCURRENCY_MAX,
  DOWNLOAD_CONCURRENCY_MIN,
  DOWNLOAD_STATE_TEXT,
  displayUrl
} from '../hooks/useDownloadWorkspace'
import type { DownloadWorkspace } from '../hooks/useDownloadWorkspace'

export function TaskTableCard({ workspace }: { workspace: DownloadWorkspace }) {
  const {
    tasks,
    selectedJobId,
    selectTask,
    cancelSelected,
    pauseSelected,
    resumeSelected,
    retrySelected,
    clearFinished,
    concurrency,
    setConcurrency
  } = workspace
  const selectedTask = tasks.find((task) => task.jobId === selectedJobId) || null
  const canCancel =
    selectedTask !== null &&
    selectedTask.state !== 'canceled' &&
    selectedTask.state !== 'completed' &&
    selectedTask.state !== 'failed' &&
    selectedTask.state !== 'cancelling'
  const hasFinished = tasks.some(
    (task) => task.state === 'canceled' || task.state === 'completed' || task.state === 'failed'
  )
  const canPause = selectedTask?.state === 'downloading'
  const canResume = selectedTask?.state === 'paused'
  const pausingLike =
    selectedTask?.state === 'pausing' || selectedTask?.state === 'resuming'
  const pauseLabel =
    selectedTask?.state === 'paused'
      ? '继续'
      : selectedTask?.state === 'pausing'
        ? '暂停中…'
        : selectedTask?.state === 'resuming'
          ? '继续中…'
          : '暂停'
  const canRetry =
    selectedTask !== null &&
    (selectedTask.state === 'failed' || selectedTask.state === 'canceled') &&
    selectedTask.canRetry

  return (
    <div className="card dl-tasks">
      <div className="hrow">
        <strong>并行下载任务</strong>
        <span className="field-note">点击任务行可查看对应进度</span>
        <span className="grow" />
        <Btn
          small
          className="dl-btn-pause"
          disabled={!canPause && !canResume}
          title={pausingLike ? DOWNLOAD_STATE_TEXT[selectedTask!.state] : undefined}
          onClick={() => {
            if (canResume) void resumeSelected()
            else if (canPause) void pauseSelected()
          }}
        >
          {pauseLabel}
        </Btn>
        <Btn
          small
          className="dl-btn-retry"
          disabled={!canRetry}
          onClick={() => void retrySelected()}
        >
          重试
        </Btn>
        <Btn
          small
          className="dl-btn-cancel"
          disabled={!canCancel}
          onClick={() => void cancelSelected()}
        >
          取消选中任务
        </Btn>
        <Btn
          small
          className="dl-btn-clear"
          disabled={!hasFinished}
          onClick={clearFinished}
        >
          清理已结束
        </Btn>
      </div>

      <div className="dl-concurrency">
        <span className="field-note">下载并发上限</span>
        <Spin
          value={concurrency}
          min={DOWNLOAD_CONCURRENCY_MIN}
          max={DOWNLOAD_CONCURRENCY_MAX}
          onChange={(value) => void setConcurrency(value)}
        />
      </div>

      <div className="table-wrap dl-task-table">
        <table className="grid">
          <thead>
            <tr>
              <th>任务</th>
              <th>链接</th>
              <th>画质</th>
              <th>进度</th>
              <th>速度</th>
              <th>剩余</th>
              <th>状态</th>
              <th>保存位置</th>
            </tr>
          </thead>
          <tbody>
            {tasks.length === 0 ? null : (
              tasks.map((task) => {
                const speedText =
                  task.state === 'downloading' && task.speed !== null && task.speed > 0
                    ? `${fmtBytes(task.speed)}/s`
                    : '—'
                const etaText =
                  task.state === 'downloading' && task.eta !== null && task.eta >= 0
                    ? fmtDuration(task.eta)
                    : '—'
                const pctText =
                  task.state === 'queued' || task.state === 'failed' || task.state === 'canceled'
                    ? '—'
                    : `${task.pct.toFixed(1)}%`
                return (
                  <tr
                    key={task.jobId}
                    className={task.jobId === selectedJobId ? 'selected' : ''}
                    onClick={() => selectTask(task.jobId)}
                  >
                    <td title={task.jobId}>{task.jobId}</td>
                    <td title={task.url}>{displayUrl(task.url)}</td>
                    <td>{task.quality}</td>
                    <td title={task.detail || undefined}>{pctText}</td>
                    <td>{speedText}</td>
                    <td>{etaText}</td>
                    <td>
                      <span className={`dl-state is-${task.state}`}>{DOWNLOAD_STATE_TEXT[task.state]}</span>
                      {task.attempt > 1 ? <span className="dl-attempt">第 {task.attempt} 次</span> : null}
                      {task.partial ? <span className="dl-residual">存在残留</span> : null}
                    </td>
                    <td title={task.dir || task.error || task.url}>
                      {task.dir ? (
                        <span className="dl-dir-cell">
                          <span className="dl-dir-text">{task.dir}</span>
                          <button
                            type="button"
                            className="subtle-link"
                            onClick={(event) => {
                              event.stopPropagation()
                              void workspace.copyPath(task.dir)
                            }}
                          >
                            复制
                          </button>
                        </span>
                      ) : (
                        (task.state === 'failed' || task.state === 'canceled') && task.error
                          ? task.error
                          : <span className="dim">—</span>
                      )}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}