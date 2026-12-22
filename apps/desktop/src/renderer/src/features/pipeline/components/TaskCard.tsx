
/**
 * 单条任务卡片：名称 / 大类 / 总状态 / 进度 / 阶段轨道 / 重试按钮。
 * 数据全部来自 daemon 全量快照或差分合并态，组件不持有任何 mock。
 *
 * 完成度口径：后端 `progress` 仅上报下载阶段进度，终态任务 progress 归 0；
 * 因此卡片完成度由 stages 计数派生（done / failed / skipped），不伪造后端 progress。
 * 校准链另有一条真实进度：daemon 以修订账本 head（revisions/ledger.jsonl +
 * plan.json）统计的 chunkDone/chunkTotal（多少块已提交）与 cueDone/cueTotal；
 * running 时优先展示它（有 cue 权重按 cue 加权），下载任务回退到 progress 百分比。
 */
import type {
  PipelineJob,
  PipelineStageKey
} from '../../../../../shared/contracts/pipeline'
import { Btn, Progress } from '../../../ui/primitives'
import { KIND_LABEL, STAGE_STATE_LABEL } from '../stages'
import { StageTrack } from './StageTrack'

interface TaskCardProps {
  job: PipelineJob
  busy: boolean
  onRetry: (jobId: string) => void
  onStop?: (jobId: string) => void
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

export function TaskCard({ job, busy, onRetry, onStop, onJump }: TaskCardProps) {
  const failed = job.status === 'failed'
  const cancelled = job.status === 'cancelled'
  const running = job.status === 'running'
  const doneJob = job.status === 'done'
  // 启动时恢复出来的未完成任务会停在 ready（等用户点「执行」）；新任务的
  // ready 只是评估前的一瞬，给按钮也不会误触。
  const ready = job.status === 'ready'
  // 2026-12-09：waiting 态也要给恢复入口。卡在「等待文件」的任务原先既无「重试」
  // 也无「停止」，界面上完全无法自救（实测：取消标志残留导致永久不点火时，
  // 用户只能反复重启应用）。retry 对正常等待的任务只是重新评估一次，无副作用。
  const stuck = job.status === 'waiting'
  // 2026-12-08：状态文本优先 daemon statusText（与 Qt 同口径：下载中 x% /
  // 失败：下载 / 等待文件 / 素材缺失），旧 daemon 缺省时回退七态视觉文案。
  const statusLabel = job.statusText || STAGE_STATE_LABEL[job.status]
  // 后端上报值（仅下载阶段）；running 态原样保留，终态不拿它当完成度。
  const backendProgress = Math.max(0, Math.min(100, Math.round(job.progress || 0)))
  // 校准块进度：daemon 以修订账本 head 为准统计（无账本的旧任务回退事件流）；
  // 非校准任务（下载/转录）没有块概念，chunkTotal 为 0，走下面的百分比回退。
  const chunkTotal = Math.max(0, Math.round(job.chunkTotal || 0))
  const chunkDone = Math.max(0, Math.min(chunkTotal, Math.round(job.chunkDone || 0)))
  // 2026-12-22：AI 分块大小不均，百分比优先按 cue 加权（旧 daemon 无 cue 字段时按块数）。
  const cueTotal = Math.max(0, Math.round(job.cueTotal || 0))
  const cueDone = Math.max(0, Math.min(cueTotal, Math.round(job.cueDone || 0)))
  const chunkPct =
    cueTotal > 0
      ? Math.round((cueDone / cueTotal) * 100)
      : chunkTotal > 0
        ? Math.round((chunkDone / chunkTotal) * 100)
        : 0
  // 校准阶段已启动但账本还没有计划（PLAN 之前）：显示「规划分块中…」而不是 0%。
  const calibRunning = job.stages.some(
    (s) => (s.key === 'calib1' || s.key === 'calib2') && s.state === 'running'
  )
  const { total, done, derived } = stageSummary(job)

  // 进度条数值：running 优先校准块进度，其次后端下载百分比；
  // failed/cancelled 按阶段派生；done 视为 100%。
  const runningPct = chunkTotal > 0 ? chunkPct : backendProgress
  const progressValue = running ? runningPct : failed || cancelled ? derived : doneJob ? 100 : derived
  let progressText: string | null = null
  if (running) {
    if (chunkTotal > 0) {
      progressText = `${chunkDone}/${chunkTotal} 块 · ${chunkPct}%`
    } else if (calibRunning) {
      progressText = '规划分块中…'
    } else {
      progressText = `${backendProgress}%`
    }
  } else if (doneJob) {
    progressText = `${done}/${total} 阶段完成`
  } else if (failed) {
    progressText = `已完成 ${done}/${total} · 失败项可重试`
  } else if (cancelled) {
    progressText = `已完成 ${done}/${total} · 已取消可重试`
  }
  const showProgressRow = running || doneJob || failed || cancelled || (total > 0 && done > 0)

  return (
    <div className={`pp-card${failed ? ' pp-card-failed' : ''}${cancelled ? ' pp-card-cancelled' : ''}`}>
      <div className="pp-card-head">
        <span className="pp-name" title={job.name}>{job.name}</span>
        <span className="pp-kind">{KIND_LABEL[job.kind]}</span>
        <span className={`pp-status${failed ? ' pp-status-err' : cancelled ? ' pp-status-warn' : ''}`}>
          {statusLabel}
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
        {ready ? (
          <Btn small icon="play" disabled={busy} onClick={() => onRetry(job.id)}>
            执行
          </Btn>
        ) : null}
        {failed || cancelled || stuck ? (
          <Btn small icon="redo" disabled={busy} onClick={() => onRetry(job.id)}>
            重试
          </Btn>
        ) : null}
        {running && onStop ? (
          <Btn small icon="close" disabled={busy} onClick={() => onStop(job.id)}>
            停止
          </Btn>
        ) : null}
      </div>

      {failed ? <div className="pp-card-error">{firstStageError(job)}</div> : null}
      {cancelled ? <div className="pp-card-note">已取消，可点「重试」继续。</div> : null}
    </div>
  )
}

function firstStageError(job: PipelineJob): string {
  const stage = job.stages.find((item) => item.state === 'failed')
  return stage?.error || stage?.reason || '该阶段执行失败，可重试；失败不会影响其他任务。'
}
