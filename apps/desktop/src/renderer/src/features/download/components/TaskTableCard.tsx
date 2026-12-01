/**
 * 并行下载任务表：任务 / 链接 / 画质 / 进度 / 速度 / 剩余 / 状态 / 保存位置。
 *
 * 契约裁剪（与 Qt 差异）：
 *   - 无暂停/继续按钮（冻结 op 集没有暂停 op）；
 *   - 状态只有 排队中/下载中/取消中/已取消/完成/失败；
 *   - ProgressPayload 无速度 / 剩余字段，两列恒显示「—」；
 *   - 完成不自动打开文件夹，保存位置列提供「复制路径」（剪贴板，失败降级提示）。
 */
import { Btn } from '../../../ui/primitives'
import { DOWNLOAD_STATE_TEXT, displayUrl } from '../hooks/useDownloadWorkspace'
import type { DownloadWorkspace } from '../hooks/useDownloadWorkspace'

export function TaskTableCard({ workspace }: { workspace: DownloadWorkspace }) {
  const { tasks, selectedJobId, selectTask, cancelSelected } = workspace
  const hasActive = tasks.some((task) => task.state !== 'canceled' && task.state !== 'completed' && task.state !== 'failed')

  return (
    <div className="card">
      <div className="hrow">
        <strong>并行下载任务</strong>
        <span className="field-note">点击任务行可查看对应进度</span>
        <span className="grow" />
        <Btn small disabled={!selectedJobId || !hasActive} onClick={() => void cancelSelected()}>
          取消选中任务
        </Btn>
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
            {tasks.length === 0 ? (
              <tr>
                <td colSpan={8} className="dim">
                  尚无任务；粘贴链接并检测画质后点「加入并行下载」
                </td>
              </tr>
            ) : (
              tasks.map((task) => (
                <tr
                  key={task.jobId}
                  className={task.jobId === selectedJobId ? 'selected' : ''}
                  onClick={() => selectTask(task.jobId)}
                >
                  <td title={task.jobId}>{task.jobId}</td>
                  <td title={task.url}>{displayUrl(task.url)}</td>
                  <td>{task.quality}</td>
                  <td>
                    {task.state === 'queued' || task.state === 'canceled' || task.state === 'failed'
                      ? '—'
                      : `${task.pct.toFixed(1)}%`}
                  </td>
                  <td>—</td>
                  <td>—</td>
                  <td>
                    <span className={`dl-state is-${task.state}`}>{DOWNLOAD_STATE_TEXT[task.state]}</span>
                    {task.partial ? <span className="dl-residual">存在残留</span> : null}
                  </td>
                  <td title={task.dir || task.url}>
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
                      task.state === 'failed' && task.error
                        ? task.error
                        : <span className="dim">—</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
