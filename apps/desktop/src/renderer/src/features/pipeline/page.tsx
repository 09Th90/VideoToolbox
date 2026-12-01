/**
 * 流水线积木页面（默认导出即被自动发现）。
 *
 * 只使用 FeaturePageProps 的 api / config / events / shell 四个口子：
 * - api     ：preload 白名单，在本积木 api.ts 内再包一层，页面不碰通道名；
 * - config  ：只读 dirs.download 作为下载目录来源；
 * - events  ：壳层事件总线；页内提示同时 emit 一份 pipeline:notice；
 * - shell   ：阶段圆点跳转只经 shell.navigate(注册表 id)，不 import 兄弟页面。
 *
 * 三态：首拉中 / daemon 不可用（如实显示原因 + 重试）/ 就绪（空队列引导或任务列表）。
 */
import { useCallback, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import type { PipelineStageKey } from '../../../../shared/types'
import { usePipelineWorkspace } from './hooks/usePipelineWorkspace'
import { PipelineToolbar } from './components/PipelineToolbar'
import { TaskCard } from './components/TaskCard'
import { LogPanel } from './components/LogPanel'
import { EmptyState } from './components/EmptyState'
import { ConfirmDialog } from './components/ConfirmDialog'
import { PageNotice } from './components/PageNotice'
import { STAGE_JUMP } from './stages'
import './styles/pipeline.css'

export function PipelineFeaturePage({ active, api, config, events, shell = null }: FeaturePageProps) {
  const workspace = usePipelineWorkspace({ api, config, events, shell })
  const [link, setLink] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)

  const jobs = workspace.status?.jobs ?? []
  const failedCount = jobs.filter((job) => job.status === 'failed').length
  const busy = workspace.busyOp !== null
  const auto = workspace.status?.auto ?? false
  const workers = workspace.status?.workers ?? 3

  const jump = useCallback(
    (stageKey: PipelineStageKey) => {
      const target = STAGE_JUMP[stageKey]
      shell?.navigate?.(target)
    },
    [shell]
  )

  const addLink = useCallback(async () => {
    const ok = await workspace.addLink(link)
    if (ok) setLink('')
  }, [workspace, link])

  const confirmClearHandler = useCallback(async () => {
    await workspace.clear()
    setConfirmClear(false)
  }, [workspace])

  const loading = workspace.conn === 'idle' || workspace.conn === 'starting'
  const failed = workspace.conn === 'failed'

  return (
    <section className={`page pp-page${active ? ' active' : ''}`} id="page-pipeline" data-feature="pipeline">
      <div className="pp-head">
        <div className="pp-title">流水线</div>
        <div className="pp-caption">
          链接 / 目录任务自动编排：下载 → 转录或合并 → 翻译 → 校准 → 发布素材 → 成品输出
        </div>
      </div>

      <div className="pp-scroll">
        <div className="pp-stack">
          {!workspace.streamAvailable ? (
            <div className="pp-banner" role="status">
              事件流不可用：状态与日志可能不实时，可点「立即扫描」手动刷新。
            </div>
          ) : null}

          <PageNotice notice={workspace.notice} />

          {loading ? (
            <EmptyState variant="loading" />
          ) : failed ? (
            <EmptyState
              variant="failed"
              message={workspace.connReason}
              busy={busy}
              onRetry={() => void workspace.refresh()}
            />
          ) : (
            <>
              <PipelineToolbar
                link={link}
                onLinkChange={setLink}
                auto={auto}
                onAutoChange={(flag) => void workspace.setAuto(flag)}
                workers={workers}
                onWorkersChange={(value) => void workspace.setWorkers(value)}
                busy={busy}
                jobCount={jobs.length}
                failedCount={failedCount}
                downloadDir={workspace.downloadDir}
                onAddLink={() => void addLink()}
                onStart={() => void workspace.start()}
                onScan={() => void workspace.scan()}
                onRetryFailed={() => void workspace.retryFailed()}
                onClear={() => setConfirmClear(true)}
                onOpenDir={() => void workspace.openDownloadDir()}
                onBrowseDir={() => void workspace.browseDownloadDir()}
              />

              {jobs.length === 0 ? (
                <EmptyState variant="empty" />
              ) : (
                <div className="pp-job-list">
                  {jobs.map((job) => (
                    <TaskCard
                      key={job.id}
                      job={job}
                      busy={busy}
                      onRetry={(jobId) => void workspace.retryJob(jobId)}
                      onJump={jump}
                    />
                  ))}
                </div>
              )}

              <LogPanel entries={workspace.logs} />
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        busy={busy}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => void confirmClearHandler()}
      />
    </section>
  )
}

export default PipelineFeaturePage
