
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  CalibJobDoneInfo,
  CalibJobState,
  CalibLogTone,
  CalibProbeResult
} from '../../../../../shared/contracts/calib'
import type { SubtitleSummaryView } from '../../../../../shared/contracts/subtitle'
import type { LogEntry } from '../../../ui/primitives'
import { Btn, Combo, LogView, Progress, Switch } from '../../../ui/primitives'
import { Icon } from '../../../ui/Icon'
import {
  calibCancel,
  calibOnEvent,
  calibPickOutput,
  calibPickSource,
  calibProbe,
  calibReveal,
  calibStart,
  errorText,
  runSubtitleSummary
} from '../api'
import { writeClipboardText } from '../../../lib/clipboard'
import { suggestCalibOutputPath } from '../calib-paths'
import { shouldClaimEvent } from '../calib-events'
import { validateCalibStart } from '../../../../../shared/calib-preflight'
import { useCalibSettings } from '../hooks/useCalibSettings'
import type { SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'
import type { FeatureEventsApi } from '../../../app/feature-types'
import '../styles/calib-workbench.css'

const STATUS_LABEL: Record<CalibJobState | 'idle', string> = {
  idle: '未开始',
  queued: '排队中',
  running: '运行中',
  cancelling: '取消中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

const FLOW_STEPS = ['会话分块', '逐块校对', '定稿写出', '结构校验'] as const

type Tone = 'idle' | 'run' | 'ok' | 'warn' | 'err'

function stripIpcError(err: unknown): string {
  return errorText(err).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

function baseName(full: string): string {
  return full.split(/[\\/]/).pop() ?? full
}

function fmtCount(value?: number): string {
  return typeof value === 'number' ? value.toLocaleString('zh-CN') : '—'
}

/** 选项磁贴：整块可点切换，点开关本身时交给 Switch 处理，避免触发两次。 */
function OptionTile({
  title,
  checked,
  disabled,
  onChange
}: {
  title: string
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  const tone = checked ? ' is-on' : ''
  const lock = disabled ? ' is-disabled' : ''
  return (
    <div
      className={`calib-opt${tone}${lock}`}
      onClick={(event) => {
        if (disabled) return
        if ((event.target as HTMLElement).closest('.switch')) return
        onChange(!checked)
      }}
    >
      <div className="calib-opt-copy">
        <span className="calib-opt-title">{title}</span>
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  )
}

/**
 * 字幕校准页：三块工作台（文件 / 选项 / 运行控制台）。
 * 页面只负责收集参数、展示事件流与日志；所有进程与工具面调度在主进程（hermes-runner）。
 * 与旧壳层的边界：文件名与输出路径沿用 workspace（拖入 .srt 会直接填入源字幕），
 * 所有 IPC 调用统一经 features/subtitle/api.ts，本组件不直接触碰 window.vt。
 */
export function CalibPane({
  workspace,
  api,
  events,
  active = false
}: {
  workspace: SubtitleWorkspace
  api: SubtitleApi
  events?: FeatureEventsApi
  active?: boolean
}) {
  const modes = workspace.modes
  const src = workspace.calibSrc
  const out = workspace.calibOut
  const setSrc = workspace.setCalibSrc
  const setOut = workspace.setCalibOut

  const settings = useCalibSettings({ api, events, active })
  const calib = settings.calib
  const ai = settings.ai

  const [probe, setProbe] = useState<CalibProbeResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [jobId, setJobId] = useState<string | null>(null)
  const [jobStatus, setJobStatus] = useState<CalibJobState | 'idle'>('idle')
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [progress, setProgress] = useState(0)
  const [stage, setStage] = useState('')
  const [error, setError] = useState('')
  const [doneInfo, setDoneInfo] = useState<CalibJobDoneInfo | null>(null)
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [summary, setSummary] = useState<SubtitleSummaryView | null>(null)
  const [summaryError, setSummaryError] = useState('')
  const [summaryNotice, setSummaryNotice] = useState('')

  const jobIdRef = useRef<string | null>(null)
  // 同步锁：同一 tick 内连续点击“开始”只允许发出一次 calibStart
  const startingRef = useRef(false)
  // 已作废作业（上一轮作业 / 启动失败前遗留）：其迟到事件不得认领为当前作业或写入日志
  const ignoredJobIdsRef = useRef<Set<string>>(new Set())

  const refreshProbe = useCallback(async (): Promise<void> => {
    const result = await calibProbe()
    setProbe(result)
  }, [])

  useEffect(() => {
    void refreshProbe()
  }, [refreshProbe])

  // 换源字幕后旧总结不再对应本片，直接作废避免误复制。
  useEffect(() => {
    setSummary(null)
    setSummaryError('')
    setSummaryNotice('')
  }, [src])

  // 校准设置来自 settings.json 单一真源（useCalibSettings），这里不再保留本地副本。
  const mediaEnabled = Boolean(calib?.mediaEnabled)
  const clusterEnabled = Boolean(calib?.clusterEnabled)
  const clusterModels = Array.isArray(calib?.clusterModels) ? calib.clusterModels : []
  const fixEn = Boolean(calib?.fixEn)
  const report = calib?.report !== false
  const statsOnly = Boolean(calib?.statsOnly)
  const settingsReady = settings.status === 'ready' && calib !== null && ai !== null

  const savedModeKey = (calib?.modeKey || workspace.calibMode || 'bi').trim() || 'bi'
  const fallbackModeKey = modes.some((mode) => mode.key === workspace.calibMode) ? workspace.calibMode : 'bi'
  const modeKey =
    modes.length > 0 && !modes.some((mode) => mode.key === savedModeKey) ? fallbackModeKey : savedModeKey

  useEffect(() => {
    if (settings.status !== 'ready' || !calib?.modeKey) return
    // 保存值不在片源模式目录内时不写回 workspace，交给后端启动校验拒绝而非静默改写。
    if (modes.length > 0 && !modes.some((mode) => mode.key === calib.modeKey)) return
    if (calib.modeKey !== workspace.calibMode) workspace.setCalibMode(calib.modeKey)
    // modes 由 workspace 首次加载后保持稳定；只在设置快照到达或模式变化时同步。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.status, calib?.modeKey, modes])

  const changeMode = (next: string): void => {
    workspace.setCalibMode(next)
    setError('')
    void settings.patch('modeKey', next)
  }

  const changeMediaEnabled = (next: boolean): void => {
    setError('')
    void settings.patch('mediaEnabled', next)
  }

  const changeClusterEnabled = (next: boolean): void => {
    setError('')
    void settings.patch('clusterEnabled', next)
  }

  const changeFixEn = (next: boolean): void => {
    setError('')
    void settings.patch('fixEn', next)
  }

  const changeReport = (next: boolean): void => {
    setError('')
    void settings.patch('report', next)
  }

  const changeStatsOnly = (next: boolean): void => {
    setError('')
    void settings.patch('statsOnly', next)
  }

  useEffect(() => {
    const off = calibOnEvent((ev) => {
      // 只消费当前作业的事件；旧作业/已作废作业的迟到事件忽略；start() 返回前的早到事件可认领
      if (!shouldClaimEvent(ev.jobId, jobIdRef.current, ignoredJobIdsRef.current)) return
      if (jobIdRef.current === null) {
        jobIdRef.current = ev.jobId
        setJobId(ev.jobId)
      }

      if (ev.kind === 'log') {
        const text = ev.text ?? ''
        const time = ev.time
        const tone: CalibLogTone | undefined = ev.tone
        const entry: LogEntry = {
          time,
          text,
          tone: tone as LogEntry['tone'],
          ...(ev.meta ? { meta: ev.meta } : {}),
          ...(ev.key ? { key: ev.key } : {})
        }
        setLogs((prev) => {
          if (ev.key) {
            const index = prev.findIndex((item) => item.key === ev.key)
            if (index >= 0) {
              const next = prev.slice()
              next[index] = entry
              return next
            }
          }
          return [...prev, entry]
        })
      } else if (ev.kind === 'stage') {
        if (typeof ev.stage === 'string') setStage(ev.stage)
        if (typeof ev.progress === 'number') setProgress(ev.progress)
      } else if (ev.kind === 'done' && ev.info) {
        setBusy(false)
        setJobStatus(ev.info.status)
        setDoneInfo(ev.info)
        if (ev.info.status === 'done') {
          setProgress(100)
          setStage((prev) => (prev && !prev.startsWith('准备中') ? prev : '校准完成'))
        } else if (ev.info.status === 'failed') {
          setStage('校准失败')
        } else {
          setStage('已取消')
        }
      }
    })
    return off
  }, [])

  const pickIn = async (): Promise<void> => {
    try {
      const picked = await calibPickSource(api)
      if (picked) setSrc(picked)
    } catch (err) {
      setError(stripIpcError(err))
    }
  }

  const pickOut = async (): Promise<void> => {
    try {
      const suggested = src ? suggestCalibOutputPath(src) : undefined
      const picked = await calibPickOutput(api, suggested)
      if (picked) setOut(picked)
    } catch (err) {
      setError(stripIpcError(err))
    }
  }

  const startJob = async (input: { src: string; out?: string; pass: 1 | 2; mediaPath?: string }): Promise<void> => {
    if (startingRef.current || busy) return
    if (!settingsReady) {
      setError('校准设置尚未就绪，无法开始校准')
      return
    }
    startingRef.current = true
    setBusy(true)
    setError('')
    setDoneInfo(null)
    setSummary(null)
    setSummaryError('')
    setSummaryNotice('')
    setLogs([])
    setProgress(0)
    setStage('准备中…')
    setJobStatus('running')
    const previousJobId = jobIdRef.current
    if (previousJobId) ignoredJobIdsRef.current.add(previousJobId)
    jobIdRef.current = null
    setJobId(null)
    let gotJobId = false
    try {
      const res = await calibStart({
        sourcePath: input.src,
        outPath: input.out,
        modeKey,
        pass: input.pass,
        mediaPath: input.mediaPath
      })
      gotJobId = true
      jobIdRef.current = res.jobId
      setJobId(res.jobId)
      setJobStatus('running')
    } catch (err) {
      if (!gotJobId) {
        setBusy(false)
        setJobStatus('idle')
        setError(stripIpcError(err))
      }
    } finally {
      startingRef.current = false
    }
  }

  const start = async (): Promise<void> => {
    await startJob({ src, out: out.trim() || undefined, pass: 1 })
  }

  const startSecondPass = async (): Promise<void> => {
    const prevOut = doneInfo?.outPath
    if (!prevOut || doneInfo?.statsOnly) return
    setSrc(prevOut)
    setOut('')
    await startJob({ src: prevOut, out: undefined, pass: 2, mediaPath: doneInfo?.mediaPath })
  }

  const summarySource =
    doneInfo?.status === 'done' && !doneInfo.statsOnly && doneInfo.outPath
      ? doneInfo.outPath
      : src.trim()
  const canSummary = !busy && !summaryBusy && Boolean(summarySource)
  const summaryTitle = busy
    ? '校准进行中，完成后再生成总结'
    : summaryBusy
      ? '正在生成发布总结…'
      : summarySource
        ? '基于当前字幕生成时间轴 / 标签 / 中文标题'
        : '请先选择 .srt 字幕文件'

  const generateSummary = async (): Promise<void> => {
    if (!summarySource || summaryBusy || busy) return
    setSummaryBusy(true)
    setSummaryError('')
    setSummaryNotice('')
    try {
      const result = await runSubtitleSummary(api, summarySource)
      if (!result.ok || !result.summary) {
        setSummary(null)
        setSummaryError(result.error || '生成总结失败')
        return
      }
      setSummary(result.summary)
    } catch (err) {
      setSummary(null)
      setSummaryError(errorText(err))
    } finally {
      setSummaryBusy(false)
    }
  }

  const copySummaryText = async (label: string, text: string): Promise<void> => {
    if (!text.trim()) return
    try {
      await writeClipboardText(text)
      setSummaryNotice(`已复制${label}`)
    } catch {
      setSummaryNotice('复制失败：窗口未聚焦或剪贴板不可用')
    }
  }

  const copyAllSummary = (): void => {
    if (!summary) return
    const text = [
      summary.title,
      summary.tags.join(' '),
      ...summary.chapters.map((chapter) => `${chapter.start} ${chapter.label}`)
    ].join('\n')
    void copySummaryText('全部', text)
  }

  const cancel = async (): Promise<void> => {
    if (!jobIdRef.current) return
    try {
      await calibCancel(jobIdRef.current)
    } catch (err) {
      setError(stripIpcError(err))
    }
  }

  const refresh = async (): Promise<void> => {
    if (busy) return
    setError('')
    await Promise.all([refreshProbe(), settings.reload()])
  }

  const reveal = async (target: string): Promise<void> => {
    try {
      const msg = await calibReveal(api, target)
      if (msg) setError(msg)
    } catch (err) {
      setError(errorText(err))
    }
  }

  const modeOptions = modes.map((mode) => ({
    value: mode.key,
    label: mode.label,
    group: `${mode.gameLabel} · ${mode.versionLabel}`
  }))
  const selectedMode = modes.find((mode) => mode.key === modeKey)
  const modeLabel = selectedMode?.label ?? modeKey
  const outputShown = doneInfo?.outPath ?? ''

  const running = busy || jobStatus === 'running'
  const progressActive = running || progress > 0
  const statusLabel = busy ? '运行中' : STATUS_LABEL[jobStatus]

  // 阶段条：按主进程推送的 progress 阈值映射四个节点
  const flowIndex = progress >= 97 ? 3 : progress >= 90 ? 2 : progress >= 15 ? 1 : 0
  const flowIdle = !busy && progress <= 0
  const flowState = (index: number): 'idle' | 'current' | 'done' | 'warn' | 'err' => {
    if (jobStatus === 'done') return 'done'
    if (flowIdle) return jobStatus === 'failed' && index === 0 ? 'err' : 'idle'
    if (index < flowIndex) return 'done'
    if (index > flowIndex) return 'idle'
    if (busy) return 'current'
    if (jobStatus === 'failed') return 'err'
    if (jobStatus === 'cancelled') return 'warn'
    return 'done'
  }

  const stageText = stage
    ? stage
    : busy
      ? '运行中…'
      : jobStatus === 'done'
        ? '已完成'
        : jobStatus === 'failed'
          ? '已失败'
          : jobStatus === 'cancelled'
            ? '已取消'
            : '等待开始'

  const resultTone: Tone = !doneInfo
    ? 'idle'
    : doneInfo.status === 'done'
      ? doneInfo.verified === false
        ? 'warn'
        : 'ok'
      : doneInfo.status === 'failed'
        ? 'err'
        : 'warn'
  const resultIcon = resultTone === 'err' ? 'warning' : resultTone === 'warn' ? 'info' : 'success'
  const resultTitle = !doneInfo
    ? ''
    : doneInfo.status === 'done'
      ? '校准完成'
      : doneInfo.status === 'failed'
        ? '校准失败'
        : '已取消'
  const verifiedTone = doneInfo?.verified === true ? 'ok' : doneInfo?.verified === false ? 'err' : 'none'

  const clusterReady = !clusterEnabled || clusterModels.length > 0

  const canSecondPass =
    !busy && jobStatus === 'done' && Boolean(doneInfo?.outPath) && !doneInfo?.statsOnly && clusterReady && !(probe && !probe.ok)
  const secondPassTitle = canSecondPass
    ? '以上一次输出字幕为输入，再执行一轮二校'
    : doneInfo?.statsOnly
      ? '仅统计模式未产出 .srt，无法二校'
      : '一校完成后可用'

  const settingsBlocked =
    settings.status === 'loading'
      ? '正在读取校准设置…'
      : settings.status === 'error'
        ? `校准设置读取失败：${settings.error || '未知错误'}`
        : settings.saving
          ? '正在保存校准设置…'
          : ''

  const preflightReason = settingsReady
    ? validateCalibStart({
        src,
        out,
        ai: {
          enabled: ai?.enabled !== false,
          baseUrl: ai?.baseUrl ?? '',
          textModel: ai?.textModel ?? '',
          keyConfigured: Boolean(ai?.secret?.configured ?? ai?.configured)
        },
        calib: { clusterEnabled, clusterModels }
      })
    : null

  const statusHint = settingsBlocked || preflightReason || (!probe ? '正在检查内置 Hermes 内核…' : '')
  const startBlockedReason = statusHint || (probe && !probe.ok ? `内置 Hermes 内核不可用：${probe.reason ?? ''}` : '')
  const startTitle = startBlockedReason || '内核静态检查通过，可以开始校准'

  const alertMessage = error || settings.error
  const revealTarget = doneInfo?.outPath || doneInfo?.reportPath || out.trim() || ''

  return (
    <div className="calib-wb calib-page">
      <div className="calib-grid">
        <div className="calib-col">
          <section className="calib-panel" aria-labelledby="calib-sec-files">
            <header className="calib-panel-head">
              <div className="calib-panel-heading">
                <span className="calib-step-no">01</span>
                <h3 className="calib-panel-title" id="calib-sec-files">
                  字幕文件
                </h3>
              </div>
            </header>

            <div className="calib-filebox">
              <div className="calib-field">
                <div className="calib-field-head">
                  <span className="calib-field-label">源字幕</span>
                </div>
                <div className="calib-field-control">
                  <div className="calib-path-wrap">
                    <Icon name="document" size={14} className="calib-path-icon" />
                    <input
                      className="input calib-path-input calib-input-row"
                      readOnly
                      value={src}
                      placeholder="选择 .srt 字幕文件"
                      title={src || '选择 .srt 字幕文件'}
                      spellCheck={false}
                      aria-label="源字幕文件"
                    />
                  </div>
                  <Btn icon="folder" disabled={busy} onClick={() => void pickIn()}>
                    浏览…
                  </Btn>
                </div>
              </div>

              <div className="calib-field">
                <div className="calib-field-head">
                  <span className="calib-field-label">输出路径</span>
                </div>
                <div className="calib-field-control">
                  <div className="calib-path-wrap">
                    <Icon name="save" size={14} className="calib-path-icon" />
                    <input
                      className="input calib-path-input calib-input-row"
                      readOnly
                      value={out}
                      placeholder="留空默认保存到作业目录（源文件名.calib.srt）"
                      title={out || '留空默认保存到作业目录（源文件名.calib.srt）'}
                      spellCheck={false}
                      aria-label="输出字幕路径"
                    />
                  </div>
                  <Btn icon="save" disabled={busy} onClick={() => void pickOut()}>
                    浏览…
                  </Btn>
                </div>
              </div>
            </div>
          </section>

          <section className="calib-panel" aria-labelledby="calib-sec-options">
            <header className="calib-panel-head">
              <div className="calib-panel-heading">
                <span className="calib-step-no">02</span>
                <h3 className="calib-panel-title" id="calib-sec-options">
                  片源与选项
                </h3>
              </div>
            </header>

            <div className="calib-field calib-mode-field">
              <div className="calib-field-head">
                <span className="calib-field-label">片源模式</span>
              </div>
              <Combo
                value={modeKey}
                options={modeOptions.length > 0 ? modeOptions : [{ value: modeKey, label: modeKey }]}
                onChange={changeMode}
              />
            </div>

            <div className="calib-options-block">
              <div className="calib-field-head">
                <span className="calib-field-label">校准选项</span>
              </div>
              <div className="calib-options-grid">
                <OptionTile
                  title="修正英文参考行"
                  checked={fixEn}
                  disabled={busy || settings.saving}
                  onChange={changeFixEn}
                />
                <OptionTile
                  title="生成改动对照报告"
                  checked={report}
                  disabled={busy || settings.saving}
                  onChange={changeReport}
                />
                <OptionTile
                  title="仅统计术语命中（不写 .srt）"
                  checked={statsOnly}
                  disabled={busy || settings.saving}
                  onChange={changeStatsOnly}
                />
                <OptionTile
                  title="音画证据"
                  checked={mediaEnabled}
                  disabled={busy}
                  onChange={changeMediaEnabled}
                />
                <OptionTile
                  title="集群模式"
                  checked={clusterEnabled}
                  disabled={busy}
                  onChange={changeClusterEnabled}
                />
              </div>
            </div>

            {!clusterReady ? (
              <div className="calib-inline-note calib-inline-note--warn" role="status">
                <Icon name="info" size={14} />
                <span>集群模式已开启，请先在设置页填写集群成员模型。</span>
              </div>
            ) : null}
          </section>
        </div>

        <section className="calib-panel calib-run-panel" aria-labelledby="calib-sec-run">
          <header className="calib-panel-head">
            <div className="calib-panel-heading">
              <span className="calib-step-no">03</span>
              <h3 className="calib-panel-title" id="calib-sec-run">
                运行控制台
              </h3>
            </div>
          </header>

          <div className="calib-flow" aria-label="校准流程">
            {FLOW_STEPS.map((label, index) => {
              const state = flowState(index)
              return (
                <div key={label} className={`calib-flow-step is-${state}`}>
                  <span className="calib-flow-node">{state === 'done' ? '✓' : index + 1}</span>
                  <span className="calib-flow-label">{label}</span>
                </div>
              )
            })}
          </div>

          <div className="calib-progress-block">
            <div className="calib-progress-info">
              <span className="calib-stage-text" id="calibStage" aria-live="polite">
                {stageText}
              </span>
              <span className="calib-progress-pct">
                {progressActive ? `${Math.round(progress)}%` : '—'}
              </span>
            </div>
            <div id="calibProgress" className="calib-progress-wrap">
              <Progress value={progressActive ? progress : 0} />
            </div>
          </div>

          <div className="calib-facts">
            <div className="calib-fact" title={modeLabel}>
              <span className="calib-fact-label">片源模式</span>
              <span className="calib-fact-value">{modeLabel}</span>
            </div>
            <div className="calib-fact">
              <span className="calib-fact-label">对照报告</span>
              <span className="calib-fact-value">{report ? '生成 .md' : '不生成'}</span>
            </div>
            <div className="calib-fact">
              <span className="calib-fact-label">输出</span>
              <span className="calib-fact-value">{statsOnly ? '仅统计命中' : '写入 .srt'}</span>
            </div>
          </div>

          {probe && !probe.ok ? (
            <div className="calib-alert calib-alert--err" role="alert" id="calibAiNote">
              <Icon name="warning" size={15} />
              <span>内置 Hermes 内核不可用：{probe.reason ?? '未知原因'}</span>
            </div>
          ) : null}

          {!busy && statusHint ? (
            <div className="calib-inline-note calib-inline-note--warn calib-start-hint" role="status">
              <Icon name="info" size={14} />
              <span>{statusHint}</span>
            </div>
          ) : null}

          <div className="calib-actions">
            <Btn
              primary
              icon="play"
              className="calib-start-btn"
              disabled={busy || !settingsReady || settings.saving || Boolean(startBlockedReason)}
              title={startTitle}
              onClick={() => void start()}
            >
              开始校准
            </Btn>
            <Btn icon="history" disabled={busy} title="刷新内核探测状态" onClick={() => void refresh()}>
              刷新
            </Btn>
            {busy ? (
              <Btn icon="close" className="calib-cancel-btn" onClick={() => void cancel()}>
                取消
              </Btn>
            ) : null}
          </div>

          {alertMessage ? (
            <div className="calib-alert calib-alert--err" role="alert">
              <Icon name="warning" size={15} />
              <span>{alertMessage}</span>
            </div>
          ) : null}

          <div className="calib-followups">
            <span className="calib-followups-label">后续环节</span>
            <Btn small icon="sync" disabled={!canSecondPass} title={secondPassTitle} onClick={() => void startSecondPass()}>
              再次校准（二校）
            </Btn>
            <Btn small icon="document" disabled={!canSummary} title={summaryTitle} onClick={() => void generateSummary()}>
              {summaryBusy ? '总结中…' : '生成总结'}
            </Btn>
          </div>

          {summaryError ? (
            <div className="calib-alert calib-alert--err" role="alert">
              <Icon name="warning" size={15} />
              <span>总结失败：{summaryError}</span>
            </div>
          ) : null}

          {summary ? (
            <section className="calib-publish-summary" aria-label="发布总结">
              <div className="calib-publish-head">
                <div>
                  <div className="calib-publish-title">发布总结 · 时间轴 / 标签 / 标题</div>
                  <div className="calib-publish-meta">
                    {summary.cueCount} 条字幕 · {summary.durationSec.toFixed(0)} 秒
                    {summaryNotice ? ` · ${summaryNotice}` : ''}
                  </div>
                </div>
                <Btn small icon="saveAs" onClick={copyAllSummary}>
                  复制全部
                </Btn>
              </div>

              <div className="calib-publish-block">
                <div className="calib-publish-block-head">
                  <span className="calib-publish-label">中文标题</span>
                  <Btn small icon="saveAs" onClick={() => void copySummaryText('标题', summary.title)}>
                    复制标题
                  </Btn>
                </div>
                <div className="calib-publish-value">{summary.title}</div>
              </div>

              <div className="calib-publish-block">
                <div className="calib-publish-block-head">
                  <span className="calib-publish-label">标签（{summary.tags.length}）</span>
                  <Btn small icon="saveAs" onClick={() => void copySummaryText('标签', summary.tags.join(' '))}>
                    复制标签
                  </Btn>
                </div>
                <div className="calib-publish-tags">
                  {summary.tags.map((tag) => (
                    <code key={tag}>{tag}</code>
                  ))}
                </div>
              </div>

              <div className="calib-publish-block">
                <div className="calib-publish-block-head">
                  <span className="calib-publish-label">时间轴（{summary.chapters.length} 段）</span>
                  <Btn
                    small
                    icon="saveAs"
                    onClick={() =>
                      void copySummaryText(
                        '时间轴',
                        summary.chapters.map((chapter) => `${chapter.start} ${chapter.label}`).join('\n')
                      )
                    }
                  >
                    复制时间轴
                  </Btn>
                </div>
                <ol className="calib-publish-timeline">
                  {summary.chapters.map((chapter, index) => (
                    <li key={`${chapter.start}-${index}`}>
                      <span className="t">{chapter.start}</span>
                      <span>{chapter.label}</span>
                    </li>
                  ))}
                </ol>
              </div>

              {summary.warnings.length ? (
                <p className="calib-publish-warn">规则提示：{summary.warnings.join('；')}</p>
              ) : null}

              <div className="calib-publish-actions">
                <Btn small icon="folder" onClick={() => void reveal(summary.path)}>
                  打开总结文件
                </Btn>
                <code className="calib-publish-path" title={summary.path}>
                  {baseName(summary.path)}
                </code>
              </div>
            </section>
          ) : null}

          {doneInfo ? (
            <section className={`calib-result calib-summary-card is-${resultTone}`} aria-label="校准结果">
              <div className="calib-result-head">
                <span className="calib-result-ico" aria-hidden="true">
                  <Icon name={resultIcon} size={16} />
                </span>
                <div className="calib-result-heading">
                  <h4 className="calib-result-title">{resultTitle}</h4>
                </div>
                <span className={`calib-result-tag is-${resultTone}`}>
                  {STATUS_LABEL[doneInfo.status]}
                </span>
              </div>

              {doneInfo.message ? (
                <p className={`calib-result-msg${doneInfo.status === 'failed' ? ' is-err' : ''}`}>
                  {doneInfo.message}
                </p>
              ) : null}

              <div className="calib-kpis">
                <div className="calib-kpi">
                  <span className="calib-kpi-label">改动 cue</span>
                  <span className="calib-kpi-value">
                    {typeof doneInfo.changedCues === 'number' ? (
                      <>
                        {fmtCount(doneInfo.changedCues)}
                        <small> / {fmtCount(doneInfo.totalCues)} 条</small>
                      </>
                    ) : (
                      '—'
                    )}
                  </span>
                </div>
                <div className="calib-kpi">
                  <span className="calib-kpi-label">结构校验</span>
                  <span className={`calib-kpi-value is-${verifiedTone}`}>
                    {doneInfo.verified === true ? '通过' : doneInfo.verified === false ? '未通过' : '—'}
                  </span>
                </div>
                <div className="calib-kpi">
                  <span className="calib-kpi-label">耗时</span>
                  <span className="calib-kpi-value">
                    {doneInfo.durationMs !== undefined ? (doneInfo.durationMs / 1000).toFixed(1) : '—'}
                    {doneInfo.durationMs !== undefined ? <small> s</small> : null}
                  </span>
                </div>
              </div>

              {doneInfo.status === 'done' || outputShown || doneInfo.reportPath ? (
                <div className="calib-result-paths">
                  <div className="calib-path-line">
                    <span>输出文件</span>
                    <code title={outputShown}>
                      {doneInfo.statsOnly
                        ? '（仅统计模式：不写出 .srt）'
                        : outputShown || '—'}
                    </code>
                  </div>
                  {doneInfo.reportPath ? (
                    <div className="calib-path-line">
                      <span>对照报告</span>
                      <code title={doneInfo.reportPath}>{doneInfo.reportPath}</code>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {doneInfo.tokens ? (
                <div className="calib-tokens">
                  <div className="calib-block-label">Token 用量</div>
                  <div className="calib-token-grid">
                    <div>
                      <span>输入</span>
                      <b>{fmtCount(doneInfo.tokens.input)}</b>
                    </div>
                    <div>
                      <span>输出</span>
                      <b>{fmtCount(doneInfo.tokens.output)}</b>
                    </div>
                    <div>
                      <span>缓存读</span>
                      <b>{fmtCount(doneInfo.tokens.cacheRead)}</b>
                    </div>
                    <div>
                      <span>缓存写</span>
                      <b>{fmtCount(doneInfo.tokens.cacheWrite)}</b>
                    </div>
                  </div>
                </div>
              ) : null}

              {doneInfo.summary ? (
                <div className="calib-summary-block">
                  <div className="calib-block-label">Hermes 摘要</div>
                  <div className="calib-summary-text">{doneInfo.summary}</div>
                </div>
              ) : null}

              {doneInfo.outPath || doneInfo.reportPath ? (
                <div className="calib-result-actions">
                  {doneInfo.outPath ? (
                    <Btn icon="folder" onClick={() => void reveal(doneInfo.outPath ?? '')}>
                      打开输出目录
                    </Btn>
                  ) : null}
                  {doneInfo.reportPath ? (
                    <Btn icon="document" onClick={() => void reveal(doneInfo.reportPath ?? '')}>
                      打开对照报告
                    </Btn>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          <div className="calib-console">
            <div className="calib-log-head">
              <div className="calib-log-heading">
                <span className="calib-log-glyph" aria-hidden="true">
                  ›_
                </span>
                <div>
                  <h4 className="calib-log-title">运行日志</h4>
                  {jobId ? (
                    <div className="calib-log-sub">
                      作业 <code>{jobId}</code> · {statusLabel}
                    </div>
                  ) : null}
                </div>
              </div>
              <Btn
                icon="folder"
                disabled={!revealTarget}
                title="打开输出目录"
                onClick={() => void reveal(revealTarget)}
              >
                打开输出目录
              </Btn>
            </div>

            {logs.length > 0 ? (
              <div className="calib-log-frame">
                <LogView entries={logs} height={190} />
              </div>
            ) : (
              <div className="calib-log-empty">
                <span className="calib-log-empty-glyph" aria-hidden="true">
                  ›_
                </span>
                <span className="calib-log-empty-title">暂无日志</span>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
