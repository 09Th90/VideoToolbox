
/**
 * 视频切片工作区状态机（panel 板块，无页面级标题）。
 *
 * 纪律：
 *   - 不出现 window.* / Node / Electron；所有宿主调用经 ../api；
 *   - 无独立「解析预览」op（契约裁剪 3）：输入切点 / 时长 → 开始切片，
 *     解析错误（混用语法 / 越界等）由 split-run 信封原样回传展示；
 *   - 换源清空旧结果（防止拿旧段表切新视频，Qt 同语义）；
 *   - 统一 Job 接入（ADR-110）：提交前生成 jobId 随 split:run 下发；运行中取消走
 *     window.jobControls 的 `job:command cancel`；取消后保留已完成段并展示 canceled 态。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { LogLevel } from '../../../../../shared/contracts/common'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type { SplitResultDto } from '../../../../../shared/contracts/media'
import type { FeatureEventsApi } from '../../../app/feature-types'
import type { LogEntry } from '../../../ui/primitives'
import { nowClock } from '../../../lib/format'
import { sendJobCommand, onJobEvent } from '../../../lib/job-controls'
import { loadPersistedDir, savePersistedDir } from '../../../lib/persisted-dir'
import { useToast } from '../../../ui/primitives'
import { classifySpec, runSplit } from '../api'

const LOG_LIMIT = 600
/** 输出文件夹固定键：选过一次后重开应用 / 面板重新挂载都沿用同一目录。 */
const OUT_DIR_KEY = 'split.outDir'

export type SplitSpecMode = 'auto' | 'points' | 'durations'
export type SplitRunMode = 'copy' | 'auto' | 'encode'
export type SplitVerifyMode = 'quick' | 'full'
export type SplitRunState = 'idle' | 'running' | 'ok' | 'partial' | 'canceled' | 'failed'

let splitJobSeq = 0
function newSplitJobId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `split-${cryptoObj.randomUUID()}`
  }
  splitJobSeq += 1
  return `split-${Date.now().toString(36)}-${splitJobSeq}`
}

export interface SplitWorkspace {
  file: string
  setFile: (value: string) => void
  specMode: SplitSpecMode
  setSpecMode: (value: SplitSpecMode) => void
  specText: string
  setSpecText: (value: string) => void
  runMode: SplitRunMode
  setRunMode: (value: SplitRunMode) => void
  verify: SplitVerifyMode
  setVerify: (value: SplitVerifyMode) => void
  withCompanions: boolean
  setWithCompanions: (value: boolean) => void
  outDir: string
  setOutDir: (value: string) => void
  busy: boolean
  canceling: boolean
  progress: { pct: number; label: string }
  runState: SplitRunState
  result: SplitResultDto | null
  errorMessage: string | null
  logs: LogEntry[]
  notify: (text: string, tone?: 'dim' | 'ok' | 'warn' | 'err') => void
  run: () => Promise<void>
  cancel: () => Promise<void>
}

export function useSplitWorkspace({
  api,
  events
}: {
  api: SubtitleApi
  events: FeatureEventsApi
}): SplitWorkspace {
  const toast = useToast()

  const [file, setFile] = useState('')
  const [specMode, setSpecMode] = useState<SplitSpecMode>('auto')
  const [specText, setSpecText] = useState('')
  const [runMode, setRunMode] = useState<SplitRunMode>('auto')
  const [verify, setVerify] = useState<SplitVerifyMode>('quick')
  const [withCompanions, setWithCompanions] = useState(true)
  const [outDir, setOutDirValue] = useState<string>(() => loadPersistedDir(OUT_DIR_KEY))
  const setOutDir = useCallback((value: string): void => {
    setOutDirValue(value)
    savePersistedDir(OUT_DIR_KEY, value)
  }, [])

  const [busy, setBusy] = useState(false)
  const [canceling, setCanceling] = useState(false)
  const [progress, setProgress] = useState({ pct: 0, label: '' })
  const [runState, setRunState] = useState<SplitRunState>('idle')
  const [result, setResult] = useState<SplitResultDto | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])

  const busyRef = useRef(false)
  busyRef.current = busy
  const activeJobIdRef = useRef<string | null>(null)

  const pushLog = useCallback((text: string, level: LogLevel = 'dim') => {
    setLogs((previous) => {
      const next = [...previous, { time: nowClock(), text, tone: level }]
      return next.length > LOG_LIMIT ? next.slice(next.length - LOG_LIMIT) : next
    })
  }, [])

  /* 事件：运行期间的切片日志 / 进度收进本面板（scope 固定 download）。 */
  useEffect(() => {
    const offLog = events.onLog((payload) => {
      if (payload.scope !== 'download') return
      if (!busyRef.current) return
      // 下载队列日志带 [jobId] 前缀（归宿主页任务行），不收进切片面板。
      if (payload.text.startsWith('[dl-')) return
      pushLog(payload.text, payload.level)
    })
    const offProgress = events.onProgress((payload) => {
      if (payload.scope !== 'download') return
      if (!busyRef.current) return
      // 切片进度没有 jobId 前缀（主进程只给下载队列打包 jobId）；按运行独占期接受。
      if (payload.label.startsWith('[')) return
      setProgress({ pct: payload.pct, label: payload.label })
    })
    return () => {
      offLog()
      offProgress()
    }
  }, [events, pushLog])

  /* Job 事件：仅跟当前切片 job；进入 canceling 时更新提示（进度仍由日志事件驱动）。 */
  useEffect(() => {
    const offJob = onJobEvent(({ snapshot }) => {
      if (snapshot.kind !== 'split') return
      if (!busyRef.current || snapshot.id !== activeJobIdRef.current) return
      if (snapshot.status === 'canceling') {
        setCanceling(true)
        setProgress((prev) => ({ ...prev, label: '正在取消…' }))
      }
    })
    return () => offJob()
  }, [])

  /** 换源清空旧结果（Qt accept_media / pick_video 同语义）。 */
  const changeFile = (value: string): void => {
    if (value === file) return
    setFile(value)
    setResult(null)
    setRunState('idle')
    setErrorMessage(null)
    setProgress({ pct: 0, label: '' })
    if (value) pushLog(`[拖入] 视频 ${value}`, 'ok')
  }

  const run = async (): Promise<void> => {
    if (busy) return
    const source = file.trim()
    if (!source) {
      toast('提示', '请先选择要切片的视频', 'warning')
      pushLog('[提示] 请先选择要切片的视频', 'err')
      return
    }
    const text = specText.trim()
    if (!text) {
      toast('提示', '请输入切分输入（时间点或时长）', 'warning')
      pushLog('[提示] 请输入切分输入（时间点或时长）', 'err')
      return
    }

    // 自动识别 → 与引擎 classify 同款规则归类（含冒号 → 时间点；混用 → 引擎文案）
    let options
    if (specMode === 'auto') {
      const classified = classifySpec(text)
      if (!classified.kind) {
        const message = classified.error
        pushLog(`[X] ${message}`, 'err')
        toast('无法开始', message, 'warning')
        return
      }
      options = {
        points: classified.kind === 'points' ? text : null,
        durations: classified.kind === 'durations' ? text : null
      }
    } else {
      options = { points: specMode === 'points' ? text : null, durations: specMode === 'durations' ? text : null }
    }

    const jobId = newSplitJobId()
    activeJobIdRef.current = jobId
    setCanceling(false)
    setBusy(true)
    setProgress({ pct: 0, label: '正在切片…' })
    setRunState('running')
    setErrorMessage(null)
    setResult(null)
    pushLog(
      `[切片] ${fileNameOf(source)} / ${runMode} / ${verify === 'full' ? '完整校验' : '快速校验'}${
        withCompanions ? ' / 同步切分同名字幕弹幕' : ' / 仅视频'
      }`,
      'dim'
    )

    const envelope = await runSplit(api, {
      file: source,
      points: options.points,
      durations: options.durations,
      mode: runMode,
      verify,
      withCompanions,
      out: outDir.trim() || null,
      timeoutMs: 0,
      jobId
    })

    if (activeJobIdRef.current === jobId) activeJobIdRef.current = null

    if (envelope.ok) {
      setResult(envelope.result)
      setRunState('ok')
      setProgress({ pct: 100, label: '完成' })
      pushLog(
        `[完成] 切片 ${envelope.result.segments}/${envelope.result.plannedSegments} 段 → ${envelope.result.outDir}`,
        'ok'
      )
      toast(
        '切片完成',
        `${envelope.result.segments}/${envelope.result.plannedSegments} 段 → ${envelope.result.outDir}`,
        'success'
      )
    } else if (envelope.status === 'partial') {
      setResult(envelope.result)
      setRunState('partial')
      setProgress({ pct: 100, label: '部分成功' })
      const message = envelope.error?.message || '部分段未能产出可播放文件。'
      setErrorMessage(message)
      pushLog(`[部分成功] ${message}（已产出的段保留，不会视为完成）`, 'warn')
      toast('部分成功', `${envelope.result.segments}/${envelope.result.plannedSegments} 段成功；详见段表`, 'warning')
    } else if (envelope.status === 'canceled') {
      const partial = envelope.result
      setResult(partial)
      setRunState('canceled')
      setErrorMessage(null)
      const kept = partial ? partial.segments : 0
      setProgress({
        pct: partial && partial.plannedSegments > 0 ? Math.round((partial.segments / partial.plannedSegments) * 100) : 0,
        label: '已取消'
      })
      if (partial && kept > 0) {
        pushLog(`[已取消] 切片已取消，已保留 ${kept}/${partial.plannedSegments} 段已完成切片`, 'warn')
      } else {
        pushLog(`[已取消] ${envelope.error?.message || '切片已取消'}`, 'warn')
      }
      toast(
        '切片已取消',
        partial && kept > 0 ? `已保留 ${kept}/${partial.plannedSegments} 段已完成切片` : '未产出新的分段',
        'warning'
      )
    } else {
      setResult(null)
      setRunState('failed')
      setProgress({ pct: 0, label: '失败' })
      // 解析错误（混用语法 / 越界等）等引擎中文文案原样展示（契约裁剪 3）。
      const message = envelope.error?.message || '未知错误'
      setErrorMessage(message)
      pushLog(`[X] 切片失败：${message}`, 'err')
      toast('切片失败', message.length > 200 ? message.slice(0, 200) : message, 'error')
    }

    const warnings =
      (envelope.ok || envelope.status === 'partial' || envelope.status === 'canceled') && envelope.result
        ? envelope.result.warnings
        : []
    for (const warning of warnings) pushLog(`[信息] ${warning}`, 'dim')

    setCanceling(false)
    setBusy(false)
  }

  const cancel = async (): Promise<void> => {
    const jobId = activeJobIdRef.current
    if (!jobId || !busyRef.current) return
    setCanceling(true)
    setProgress((prev) => ({ ...prev, label: '正在取消…' }))
    pushLog('[取消] 正在取消切片…', 'warn')
    const response = await sendJobCommand({ action: 'cancel', jobId })
    if (!response.ok) {
      setCanceling(false)
      pushLog(`[X] 取消失败：${response.error.message}`, 'err')
      toast('取消失败', response.error.message, 'error')
    }
  }

  return {
    file,
    setFile: changeFile,
    specMode,
    setSpecMode,
    specText,
    setSpecText,
    runMode,
    setRunMode,
    verify,
    setVerify,
    withCompanions,
    setWithCompanions,
    outDir,
    setOutDir,
    busy,
    canceling,
    progress,
    runState,
    result,
    errorMessage,
    logs,
    notify: pushLog,
    run,
    cancel
  }
}

export function fileNameOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return cut >= 0 ? path.slice(cut + 1) : path
}
