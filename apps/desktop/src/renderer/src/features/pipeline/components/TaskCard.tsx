/**
 * 单条任务卡片：名称 / 大类 / 总状态 / 进度 / 阶段轨道 / 重试按钮。
 * 数据全部来自 daemon 全量快照或差分合并态，组件不持有任何 mock。
 *
 * 完成度口径：后端 `progress` 仅上报下载阶段进度，终态任务 progress 归 0；
 * 因此卡片完成度由 stages 计数派生（done / failed / skipped），不伪造后端 progress。
 */
import type { PipelineJob, PipelineStageKey } from '../../../../../shared/types'
import { Btn, Progress } from '../../../ui/primitives'
import { KIND_LABEL, STAGE_STATE_LABEL } from '../stages'
import { StageTrack } from './StageTrack'

interface TaskCardProps {
  job: PipelineJob
  busy: boolean
  onRetry: (jobId: string) => void
  onJump: (stageKey: PipelineStageKey) => void
}

/** 阶段计数派生：total / done / failed；完成度百分比按 done 占比折算。 */
function stageSummary(job: PipelineJob): { total: number; done: number; failed: number; derived: number } {
  const total = job.stages.length
  const done = job.stages.filter((s) => s.state === 'done').length
  const failed = job.stages.filter((s) => s.state === 'failed').length
  const derived = total > 0 ? Math.round((done / total) * 100) : 0
  return { total, done, failed, derived }
}

export function TaskCard({ job, busy, onRetry, onJump }: TaskCardProps) {
  const failed = job.status === 'failed'
  const running = job.status === 'running'
  const doneJob = job.status === 'done'
  // 后端上报值（仅下载阶段）；running 态原样保留，终态不拿它当完成度。
  const backendProgress = Math.max(0, Math.min(100, Math.round(job.progress || 0)))
  const { total, done, derived } = stageSummary(job)

  // 进度条数值：running 用后端上报值；failed 按阶段派生；done 视为 100%。
  const progressValue = running ? backendProgress : failed ? derived : doneJob ? 100 : derived
  let progressText: string | null = null
  if (running) {
    progressText = `${backendProgress}%`
  } else if (doneJob) {
    progressText = `${done}/${total} 阶段完成`
  } else if (failed) {
    progressText = `已完成 ${done}/${total} · 失败项可重试`
  }
  const showProgressRow = running || doneJob || failed || (total > 0 && done > 0)

  return (
    <div className={`pp-card${failed ? ' pp-card-failed' : ''}`}>
      <div className="pp-card-head">
        <span className="pp-name" title={job.name}>{job.name}</span>
        <span className="pp-kind">{KIND_LABEL[job.kind]}</span>
        <span className={`pp-status${failed ? ' pp-status-err' : ''}`}>
          {STAGE_STATE_LABEL[job.status]}
        </span>
      </div>

      {showProgressRow && progressText && (
        <div className="pp-progress-row">
          <Progress value={progressValue} className="pp-progress" />
          <span className="pp-progress-pct">{progressText}</span>
        </div>
      )}

      <div className="pp-card-body">
        <StageTrack stages={job.stages} onJump={onJump} />
        <span className="pp-grow" />
        {failed ? (
          <Btn small icon="redo" disabled={busy} onClick={() => onRetry(job.id)}>
            重试
          </Btn>
        ) : null}
      </div>

      {failed ? <div className="pp-card-error">{firstStageError(job)}</div> : null}
    </div>
  )
}

function firstStageError(job: PipelineJob): string {
  const stage = job.stages.find((item) => item.state === 'failed')
  return stage?.error || stage?.reason || '该阶段执行失败，可重试；失败不会影响其他任务。'
}
