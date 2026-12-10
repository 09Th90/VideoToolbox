// @version 4.22.5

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
import { Btn } from '../../ui/primitives'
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
  const [cookieHintDismissed, setCookieHintDismissed] = useState(false)

  const jobs = workspace.status?.jobs ?? []
  const failedCount = jobs.filter((job) => job.status === 'failed').length
  const busy = workspace.busyOp !== null
  const auto = workspace.status?.auto ?? false
  const workers = workspace.status?.workers ?? 3
  const asrWorkers = workspace.status?.asrWorkers ?? 1
  const calibWorkers = workspace.status?.calibWorkers ?? 1
  const downloadWorkers = workspace.status?.downloadWorkers ?? 2
  const publishWorkers = workspace.status?.publishWorkers ?? 2
  const outputWorkers = workspace.status?.outputWorkers ?? 2
  // 2026-12-08：日志命中 cookie 库被锁警告时，给可点击入口跳设置页导入登录态。
  const cookieWarn = workspace.logs.some((line) => line.text.includes('浏览器登录态不可用'))

  const jump = useCallback(
    (stageKey: PipelineStageKey) => {
      const target = STAGE_JUMP[stageKey]
      shell?.navigate?.(target)
    },
    [shell]
  )

  const addInput = useCallback(async () => {
    const ok = await workspace.addText(link)
    if (ok) setLink('')
  }, [workspace, link])

  const confirmClearHandler = useCallback(async () => {
    await workspace.clear()
    setConfirmClear(false)
  }, [workspace])

  const failed = workspace.conn === 'failed'

  return (
    <section className={`page pp-page${active ? ' active' : ''}`} id="page-pipeline" data-feature="pipeline">
      <div className="pp-scroll">
        <div className="pp-stack">
          {!workspace.streamAvailable ? (
            <div className="pp-banner" role="status">
              事件流不可用：状态与日志可能不实时，可点「立即扫描」手动刷新。
            </div>
          ) : null}

          {failed ? (
            <div className="pp-banner" role="status">
              流水线守护不可用：{workspace.connReason || '未能连上本地流水线进程'}；可点「刷新任务」重试。
            </div>
          ) : null}

          {cookieWarn && !cookieHintDismissed ? (
            <div className="pp-banner" role="status">
              浏览器登录态不可用（运行中的浏览器锁住 cookie 库）。
              <Btn small icon="save" onClick={() => shell?.navigate?.('settings')}>
                去设置导入登录态
              </Btn>
              <Btn small onClick={() => setCookieHintDismissed(true)}>
                忽略
              </Btn>
            </div>
          ) : null}

          <PageNotice notice={workspace.notice} />

          <PipelineToolbar
            link={link}
            onLinkChange={setLink}
            auto={auto}
            onAutoChange={(flag) => void workspace.setAuto(flag)}
            workers={workers}
            onWorkersChange={(value) => void workspace.setWorkers(value)}
            asrWorkers={asrWorkers}
            onAsrWorkersChange={(value) => void workspace.setAsrWorkers(value)}
            calibWorkers={calibWorkers}
            onCalibWorkersChange={(value) => void workspace.setCalibWorkers(value)}
            downloadWorkers={downloadWorkers}
            onDownloadWorkersChange={(value) => void workspace.setDownloadWorkers(value)}
            publishWorkers={publishWorkers}
            onPublishWorkersChange={(value) => void workspace.setPublishWorkers(value)}
            outputWorkers={outputWorkers}
            onOutputWorkersChange={(value) => void workspace.setOutputWorkers(value)}
            busy={busy}
            failedCount={failedCount}
            onAddLink={() => void addInput()}
            onPickFile={() => void workspace.pickInputFile()}
            onPickFolder={() => void workspace.pickInputFolder()}
            onDropFiles={(files) => void workspace.addDroppedFiles(files)}
            onScan={() => void workspace.scan()}
            onRetryFailed={() => void workspace.retryFailed()}
            onOpenDir={() => void workspace.openDownloadDir()}
          />

          <div className="pp-progress-head">
            <span className="pp-section-title">任务进度</span>
            <Btn
              small
              icon="trash"
              disabled={busy || jobs.length === 0}
              onClick={() => setConfirmClear(true)}
            >
              清空任务进度
            </Btn>
          </div>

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
                  onStop={(jobId) => void workspace.cancelJob(jobId)}
                  onJump={jump}
                />
              ))}
            </div>
          )}

          <LogPanel entries={workspace.logs} />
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
