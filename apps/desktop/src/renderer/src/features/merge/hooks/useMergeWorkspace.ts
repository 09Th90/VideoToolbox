// @version 4.22.5

/**
 * 音画合并工作区状态机（panel 板块，无页面级标题）。
 *
 * 纪律：
 *   - 不出现 window.* / Node / Electron；所有宿主调用经 ../api；
 *   - 事件 scope 固定 'download'（D11）：运行中的日志 / 进度只在本面板运行期间
 *     收进自己的视图（宿主页日志桶展示全量，避免重复维护两份全量日志）；
 *   - selection 恒空（契约裁剪 2）：无扫描配对预览 op，自动模式由服务内部配对，
 *     只合成 perfect/duration，force=true 才含 name_only；
 *   - partial 不得显示为完成（横幅「部分成功」）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  MergeItemDto, MergeResultDto, LogLevel, SubtitleApi
} from '../../../../../shared/types'
import type { FeatureEventsApi } from '../../../app/feature-types'
import type { LogEntry } from '../../../ui/primitives'
import { nowClock } from '../../../lib/format'
import { useToast } from '../../../ui/primitives'
import { buildManualPairs, runMerge, subtitleTypeOf } from '../api'

const LOG_LIMIT = 600

/** ASS 字幕处理三档（ADR §5.4 冻结枚举）。 */
export type AssModeValue = 'burn' | 'mkv' | 'ignore'

export type MergeMode = 'auto' | 'manual'

export type MergeRunState = 'idle' | 'running' | 'ok' | 'partial' | 'failed'

export interface MergeWorkspace {
  mode: MergeMode
  setMode: (mode: MergeMode) => void
  inputDir: string
  setInputDir: (value: string) => void
  outDir: string
  setOutDir: (value: string) => void
  assMode: AssModeValue
  setAssMode: (value: AssModeValue) => void
  force: boolean
  setForce: (value: boolean) => void
  video: string
  setVideo: (value: string) => void
  audio: string
  setAudio: (value: string) => void
  subtitle: string
  setSubtitle: (value: string) => void
  manualAssMode: AssModeValue
  setManualAssMode: (value: AssModeValue) => void
  manualOutDir: string
  setManualOutDir: (value: string) => void
  busy: boolean
  progress: { pct: number; label: string }
  runState: MergeRunState
  result: MergeResultDto | null
  errorMessage: string | null
  logs: LogEntry[]
  /** FileSlot / DirField 旁路提示 → 面板日志。 */
  notify: (text: string, tone?: 'dim' | 'ok' | 'warn' | 'err') => void
  run: () => Promise<void>
  /** 手动字幕槽的提示（ssa 归一 ass / 其它格式忽略）。 */
  subtitleNote: string | null
}

export function useMergeWorkspace({
  api,
  events
}: {
  api: SubtitleApi
  events: FeatureEventsApi
}): MergeWorkspace {
  const toast = useToast()

  const [mode, setMode] = useState<MergeMode>('auto')
  const [inputDir, setInputDir] = useState('')
  const [outDir, setOutDir] = useState('')
  const [assMode, setAssMode] = useState<AssModeValue>('burn')
  const [force, setForce] = useState(false)

  const [video, setVideo] = useState('')
  const [audio, setAudio] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [manualAssMode, setManualAssMode] = useState<AssModeValue>('burn')
  const [manualOutDir, setManualOutDir] = useState('')

  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState({ pct: 0, label: '' })
  const [runState, setRunState] = useState<MergeRunState>('idle')
  const [result, setResult] = useState<MergeResultDto | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])

  const busyRef = useRef(false)
  busyRef.current = busy

  const pushLog = useCallback((text: string, level: LogLevel = 'dim') => {
    setLogs((previous) => {
      const next = [...previous, { time: nowClock(), text, tone: level }]
      return next.length > LOG_LIMIT ? next.slice(next.length - LOG_LIMIT) : next
    })
  }, [])

  /* 事件：运行期间的合并日志 / 进度收进本面板（scope 固定 download）。 */
  useEffect(() => {
    const offLog = events.onLog((payload) => {
      if (payload.scope !== 'download') return
      if (!busyRef.current) return
      // 下载队列日志带 [jobId] 前缀（归宿主页任务行），不收进合并面板。
      if (payload.text.startsWith('[dl-')) return
      pushLog(payload.text, payload.level)
    })
    const offProgress = events.onProgress((payload) => {
      if (payload.scope !== 'download') return
      if (!busyRef.current) return
      // 合并进度没有 jobId 前缀（主进程只给下载队列打包 jobId）；按运行独占期接受。
      if (payload.label.startsWith('[')) return
      setProgress({ pct: payload.pct, label: payload.label })
    })
    return () => {
      offLog()
      offProgress()
    }
  }, [events, pushLog])

  const run = async (): Promise<void> => {
    if (busy) return

    let options
    if (mode === 'auto') {
      const dir = inputDir.trim()
      if (!dir) {
        toast('提示', '请先填写输入文件夹', 'warning')
        pushLog('[提示] 请先填写输入文件夹', 'err')
        return
      }
      pushLog(`[合并] 自动配对：${dir}${force ? '（强制合成）' : ''}`, 'dim')
      options = {
        mode: 'auto' as const,
        inputDir: dir,
        pairs: [],
        selection: [], // 契约裁剪 2：无配对预览/行选择；服务只合成 perfect/duration，force 才含 name_only
        outDir: outDir.trim() || null,
        assMode,
        force,
        timeoutMs: 0
      }
    } else {
      const videoPath = video.trim()
      const audioPath = audio.trim()
      if (!videoPath) {
        toast('提示', '请先拖入或选择视频文件', 'warning')
        pushLog('[提示] 请先拖入或选择视频文件', 'err')
        return
      }
      if (!audioPath) {
        toast('提示', '请先拖入或选择音频文件', 'warning')
        pushLog('[提示] 请先拖入或选择音频文件', 'err')
        return
      }
      const rawSub = subtitle.trim()
      const subType = rawSub ? subtitleTypeOf(rawSub) : null
      if (rawSub && !subType) {
        pushLog(
          `[信息] 已忽略字幕 ${rawSub}（仅支持 srt / ass；ASS 选了「忽略」时同样跳过）`,
          'dim'
        )
      }
      pushLog(`[合并] 手动配对：${videoPath} + ${audioPath}`, 'dim')
      options = {
        mode: 'manual' as const,
        inputDir: null,
        pairs: buildManualPairs(videoPath, audioPath, rawSub),
        selection: [],
        outDir: manualOutDir.trim() || null,
        assMode: manualAssMode,
        force: false, // manual 模式冻结规则：force 必须 false
        timeoutMs: 0
      }
    }

    setBusy(true)
    setProgress({ pct: 0, label: '正在合并…' })
    setRunState('running')
    setErrorMessage(null)

    const envelope = await runMerge(api, options)

    if (envelope.ok) {
      setResult(envelope.result)
      setRunState('ok')
      setProgress({ pct: 100, label: '完成' })
      pushLog(
        `[完成] 合并 ${envelope.result.okCount}/${envelope.result.items.length} 对 → ${envelope.result.outDir}`,
        'ok'
      )
      toast(
        '合并完成',
        `成功 ${envelope.result.okCount} / 失败 ${envelope.result.failCount} → ${envelope.result.outDir}`,
        'success'
      )
    } else if (envelope.status === 'partial') {
      setResult(envelope.result)
      setRunState('partial')
      setProgress({ pct: 100, label: '部分成功' })
      const message = envelope.error?.message || '部分配对未能产出。'
      setErrorMessage(message)
      pushLog(`[部分成功] ${message}（已产出的文件保留，不会视为完成）`, 'warn')
      toast('部分成功', `${envelope.result.okCount} 成功 / ${envelope.result.failCount} 失败；详见结果表`, 'warning')
    } else {
      setResult(null)
      setRunState('failed')
      setProgress({ pct: 0, label: '失败' })
      const message = envelope.error?.message || '未知错误'
      setErrorMessage(message)
      pushLog(`[错误] 合并失败：${message}`, 'err')
      toast('合并失败', message, 'error')
    }

    const warnings = envelope.ok || envelope.status === 'partial' ? envelope.result.warnings : []
    for (const warning of warnings) pushLog(`[信息] ${warning}`, 'dim')

    setBusy(false)
  }

  /* 手动字幕槽提示：ssa 归一 ass；其它格式将被忽略。 */
  const subtitleNote = (() => {
    const value = subtitle.trim().toLowerCase()
    if (!value) return null
    if (value.endsWith('.ssa')) return 'SSA 与 ASS 同族，将按 ASS 处理'
    if (value.endsWith('.srt') || value.endsWith('.ass')) return null
    return '仅支持 srt / ass；该文件将被忽略'
  })()

  return {
    mode,
    setMode,
    inputDir,
    setInputDir,
    outDir,
    setOutDir,
    assMode,
    setAssMode,
    force,
    setForce,
    video,
    setVideo,
    audio,
    setAudio,
    subtitle,
    setSubtitle,
    manualAssMode,
    setManualAssMode,
    manualOutDir,
    setManualOutDir,
    busy,
    progress,
    runState,
    result,
    errorMessage,
    logs,
    notify: pushLog,
    run,
    subtitleNote
  }
}

/** 结果表行展示辅助：字幕列（无字幕显示「—」）。 */
export function subtitleCell(item: MergeItemDto): string {
  if (!item.subtitle) return '—'
  return `${item.subtitleType === 'ass' ? 'ASS' : 'SRT'} 字幕`
}
