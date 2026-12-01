import { useEffect, useMemo, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import type {
  CalibAgentEvent,
  CalibAgentStartOptions,
  CalibJobStatus
} from '../../../../shared/types'
import { Icon } from '../../ui/Icon'
import './styles/cockpit.css'

const STAGES = [
  'OPEN',
  'PLAN',
  'PREPARE',
  'PROPOSE',
  'VALIDATE',
  'COMMIT',
  'MERGE',
  'VERIFY',
  'REPORT',
  'DONE'
] as const

const FLAG_KEY = 'vt.cockpit.enabled'

function flagEnabled(): boolean {
  try {
    return window.localStorage.getItem(FLAG_KEY) === 'on'
  } catch {
    return false
  }
}

function eventLabel(event: CalibAgentEvent): string {
  if (event.type === 'commit') return `提交 ${event.chunkId ?? ''}`.trim()
  if (event.type === 'validation') {
    const ok = (event.data as { ok?: boolean } | undefined)?.ok
    return `校验 ${event.chunkId ?? ''} ${ok === false ? '拒绝' : '通过'}`.trim()
  }
  return event.type
}

export function CockpitPage({ active, api }: FeaturePageProps) {
  const [enabled, setEnabled] = useState(flagEnabled)
  const [sourcePath, setSourcePath] = useState('')
  const [mode, setMode] = useState('zho')
  const [modes, setModes] = useState<Array<{ id: string; label: string }>>([])
  const [job, setJob] = useState<CalibJobStatus | null>(null)
  const [events, setEvents] = useState<CalibAgentEvent[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void api.calibModes().then((list) => {
      setModes(list.map((item) => ({ id: item.key, label: item.name || item.label })))
      if (list[0]) setMode((current) => (list.some((item) => item.key === current) ? current : list[0].key))
    })
  }, [api])

  useEffect(() => {
    if (!enabled) return
    const off = window.vt.calibAgent.onEvent((event) => {
      setJob((current) => {
        if (current && current.jobId !== event.jobId) return current
        if (!current) return current
        const next: CalibJobStatus = { ...current, updatedAt: Date.now() }
        if (event.type === 'stage' && event.state) next.stage = event.state
        if (event.type === 'commit') next.commits += 1
        if (event.type === 'job.done') next.state = 'done'
        if (event.type === 'job.failed') next.state = 'failed'
        if (event.type === 'job.cancelled') next.state = 'cancelled'
        return next
      })
      setEvents((list) => [...list.slice(-199), event])
    })
    void window.vt.calibAgent.status().then((result) => {
      if (result.ok && result.jobs && result.jobs.length > 0) {
        const latest = result.jobs[result.jobs.length - 1]
        setJob(latest)
      }
    })
    return off
  }, [enabled])

  const activeEvent = useMemo(
    () => events.filter((event) => event.type === 'validation' || event.type === 'commit').slice(-8).reverse(),
    [events]
  )
  const rejections = useMemo(
    () =>
      events
        .filter((event) => event.type === 'validation')
        .flatMap((event) => {
          const errors = (event.data as { errors?: string[] } | undefined)?.errors ?? []
          return errors.map((reason) => ({ chunkId: event.chunkId ?? '', reason }))
        })
        .slice(-8),
    [events]
  )
  const latestChanges = useMemo(() => {
    const latest = [...events].reverse().find((event) => event.type === 'commit')
    return ((latest?.data as { changes?: Array<{ cueIndex: number; text: string }> } | undefined)?.changes ?? []).slice(0, 20)
  }, [events])

  const updateFlag = (next: boolean): void => {
    setEnabled(next)
    try {
      window.localStorage.setItem(FLAG_KEY, next ? 'on' : 'off')
    } catch {
      /* 本地存储不可用时仅影响下次启动 */
    }
  }

  const pickSource = async (): Promise<void> => {
    setError('')
    const result = await api.pickSrt()
    if (result.ok && result.path) setSourcePath(result.path)
    else if (!result.canceled) setError(result.error || '未选择字幕')
  }

  const start = async (): Promise<void> => {
    if (!enabled || !sourcePath) {
      setError('请先启用 Cockpit 并选择 SRT 文件')
      return
    }
    setBusy(true)
    setError('')
    setEvents([])
    try {
      const options: CalibAgentStartOptions = { sourcePath, mode }
      const result = await window.vt.calibAgent.start(options)
      if (!result.ok || !result.job) throw new Error(result.error || '启动失败')
      setJob(result.job)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async (): Promise<void> => {
    if (!job) return
    const result = await window.vt.calibAgent.cancel(job.jobId)
    if (result.ok && result.job) setJob(result.job)
    else setError(result.error || '取消失败')
  }

  const resume = async (): Promise<void> => {
    if (!job) return
    const result = await window.vt.calibAgent.resume(job.jobId)
    if (result.ok && result.job) setJob(result.job)
    else setError(result.error || '恢复失败')
  }

  const stageIndex = job ? STAGES.indexOf(job.stage as (typeof STAGES)[number]) : -1

  return (
    <section className={`page cockpit-page${active ? ' active' : ''}`} data-feature="cockpit">
      <header className="cockpit-header">
        <div>
          <h2>校准驾驶舱</h2>
          <p>阶段、块、diff、拒绝原因与工具事件；作业 API 只走 window.vt.calibAgent。</p>
        </div>
        <label className="cockpit-flag">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => updateFlag(event.target.checked)}
            aria-label="启用 Cockpit 作业链路"
          />
          启用 Agent 链路
        </label>
      </header>

      {!enabled ? (
        <div className="cockpit-fallback" role="status">
          <Icon name="info" />
          Cockpit 已关闭；字幕页原有「字幕校准」链路不受影响。
        </div>
      ) : (
        <>
          <div className="cockpit-toolbar">
            <button type="button" className="btn" onClick={() => void pickSource()}>
              <Icon name="folder" /> 选择 SRT
            </button>
            <span className="cockpit-path" title={sourcePath}>{sourcePath || '未选择文件'}</span>
            <select value={mode} onChange={(event) => setMode(event.target.value)} aria-label="校准模式">
              {modes.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
            <button type="button" className="btn primary" disabled={busy || !sourcePath} onClick={() => void start()}>
              <Icon name="play" /> 启动
            </button>
            <button type="button" className="btn" disabled={!job || !['running', 'queued'].includes(job.state)} onClick={() => void cancel()}>
              取消
            </button>
            <button type="button" className="btn" disabled={!job || !['cancelled', 'failed'].includes(job.state)} onClick={() => void resume()}>
              <Icon name="redo" /> 恢复
            </button>
          </div>

          {error ? <div className="cockpit-error" role="alert">{error}</div> : null}

          <div className="cockpit-grid">
            <section className="cockpit-card">
              <h3>阶段</h3>
              {job ? (
                <ol className="cockpit-stages" aria-label="作业阶段">
                  {STAGES.map((stage, index) => (
                    <li key={stage} className={index < stageIndex ? 'done' : index === stageIndex ? 'active' : ''}>
                      <span>{stage}</span>
                    </li>
                  ))}
                </ol>
              ) : <p className="muted">尚未启动作业。</p>}
            </section>

            <section className="cockpit-card">
              <h3>作业</h3>
              {job ? (
                <dl className="cockpit-facts">
                  <dt>状态</dt><dd>{job.state}</dd>
                  <dt>阶段</dt><dd>{job.stage}</dd>
                  <dt>块</dt><dd>{job.commits} / {job.chunks}</dd>
                  <dt>run</dt><dd className="mono">{job.runId}</dd>
                  <dt>工作目录</dt><dd className="mono wrap">{job.workDir}</dd>
                  {job.error ? <><dt>错误</dt><dd className="error">{job.error}</dd></> : null}
                </dl>
              ) : <p className="muted">无作业。</p>}
            </section>

            <section className="cockpit-card cockpit-wide">
              <h3>最近事件</h3>
              <div className="cockpit-events" role="log" aria-live="polite">
                {activeEvent.length === 0 ? <p className="muted">暂无事件。</p> : activeEvent.map((event) => (
                  <div key={`${event.jobId}:${event.seq}`} className={`cockpit-event ${event.type}`}>
                    <span className="seq">#{event.seq}</span>
                    <span>{eventLabel(event)}</span>
                    <time>{new Date(event.at).toLocaleTimeString()}</time>
                  </div>
                ))}
              </div>
            </section>

            <section className="cockpit-card">
              <h3>diff（本轮提议）</h3>
              {latestChanges.length === 0 ? <p className="muted">本轮无文本改动。</p> : (
                <ul className="cockpit-diff">
                  {latestChanges.map((change) => (
                    <li key={change.cueIndex}><span>cue {change.cueIndex}</span><pre>{change.text}</pre></li>
                  ))}
                </ul>
              )}
            </section>

            <section className="cockpit-card">
              <h3>拒绝原因</h3>
              {rejections.length === 0 ? <p className="muted">无拒绝。</p> : (
                <ul className="cockpit-rejections">
                  {rejections.map((item, index) => (
                    <li key={`${item.chunkId}:${index}`}><span>{item.chunkId}</span>{item.reason}</li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </section>
  )
}

export default CockpitPage
