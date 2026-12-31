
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
import type { LogLevel } from '../../../../../shared/contracts/common'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  MergeItemDto,
  MergePreviewDto,
  MergeResultDto,
  MergeRunOptions
} from '../../../../../shared/contracts/media'
import type { FeatureEventsApi } from '../../../app/feature-types'
import type { LogEntry } from '../../../ui/primitives'
import { nowClock } from '../../../lib/format'
import { loadPersistedDir, savePersistedDir } from '../../../lib/persisted-dir'
import { useToast } from '../../../ui/primitives'
import { buildManualPairs, previewMerge, runMerge, subtitleTypeOf } from '../api'

const LOG_LIMIT = 600
/** 目录固定键：选过一次后重开应用 / 面板重新挂载都沿用同一目录。 */
const INPUT_DIR_KEY = 'merge.inputDir'
const OUT_DIR_KEY = 'merge.outDir'
const MANUAL_OUT_DIR_KEY = 'merge.manualOutDir'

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
  /** 执行前配对预览；首次点击按钮生成，输入变化即清空。 */
  preview: MergePreviewDto | null
  previewError: string | null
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
  const [inputDir, setInputDirValue] = useState<string>(() => loadPersistedDir(INPUT_DIR_KEY))
  const [outDir, setOutDirValue] = useState<string>(() => loadPersistedDir(OUT_DIR_KEY))
  const setInputDir = useCallback((value: string): void => {
    setInputDirValue(value)
    savePersistedDir(INPUT_DIR_KEY, value)
  }, [])
  const setOutDir = useCallback((value: string): void => {
    setOutDirValue(value)
    savePersistedDir(OUT_DIR_KEY, value)
  }, [])
  const [assMode, setAssMode] = useState<AssModeValue>('burn')
  const [force, setForce] = useState(false)

  const [video, setVideo] = useState('')
  const [audio, setAudio] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [manualAssMode, setManualAssMode] = useState<AssModeValue>('burn')
  const [manualOutDir, setManualOutDirValue] = useState<string>(() => loadPersistedDir(MANUAL_OUT_DIR_KEY))
  const setManualOutDir = useCallback((value: string): void => {
    setManualOutDirValue(value)
    savePersistedDir(MANUAL_OUT_DIR_KEY, value)
  }, [])

  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState({ pct: 0, label: '' })
  const [runState, setRunState] = useState<MergeRunState>('idle')
  const [result, setResult] = useState<MergeResultDto | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [preview, setPreview] = useState<MergePreviewDto | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])

  const busyRef = useRef(false)
  busyRef.current = busy

  /* 输入 / 选项任何变化都使旧预览失效，避免拿过期配对结果去确认合并。 */
  useEffect(() => {
    setPreview(null)
    setPreviewError(null)
  }, [mode, inputDir, outDir, assMode, force, video, audio, subtitle, manualAssMode, manualOutDir])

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

  const composeOptions = (): MergeRunOptions | null => {
    if (mode === 'auto') {
      const dir = inputDir.trim()
      if (!dir) {
        toast('提示', '请先填写输入文件夹', 'warning')
        pushLog('[提示] 请先填写输入文件夹', 'err')
        return null
      }
      return {
        mode: 'auto',
        inputDir: dir,
        pairs: [],
        selection: [],
        outDir: outDir.trim() || null,
        assMode,
        force,
        timeoutMs: 0
      }
    }
    const videoPath = video.trim()
    const audioPath = audio.trim()
    if (!videoPath) {
      toast('提示', '请先拖入或选择视频文件', 'warning')
      pushLog('[提示] 请先拖入或选择视频文件', 'err')
      return null
    }
    if (!audioPath) {
      toast('提示', '请先拖入或选择音频文件', 'warning')
      pushLog('[提示] 请先拖入或选择音频文件', 'err')
      return null
    }
    const rawSub = subtitle.trim()
    const subType = rawSub ? subtitleTypeOf(rawSub) : null
    if (rawSub && !subType) {
      pushLog(
        `[信息] 已忽略字幕 ${rawSub}（仅支持 srt / ass；ASS 选了「忽略」时同样跳过）`,
        'dim'
      )
    }
    return {
      mode: 'manual',
      inputDir: null,
      pairs: buildManualPairs(videoPath, audioPath, rawSub),
      selection: [],
      outDir: manualOutDir.trim() || null,
      assMode: manualAssMode,
      force: false,
      timeoutMs: 0
    }
  }

  /**
   * 两段式执行：
   * 1. 首次点击 → merge:preview 只读探测（ffprobe 有界并发），展示配对摘要与告警；
   * 2. 预览无阻断项时按钮变「确认合并（N 对）」→ 再点击才真正 merge:run（执行时重新探测）。
   */
  const run = async (): Promise<void> => {
    if (busy) return
    const options = composeOptions()
    if (!options) return

    if (!preview) {
      setBusy(true)
      setPreviewError(null)
      setProgress({ pct: 0, label: '正在探测配对摘要…' })
      const scopeText =
        options.mode === 'auto'
          ? `自动配对：${options.inputDir}${options.force ? '（强制合成）' : ''}`
          : `手动配对：${video.trim()} + ${audio.trim()}`
      pushLog(`[预览] 正在探测 ${scopeText}`, 'dim')
      const previewEnvelope = await previewMerge(api, options)
      setBusy(false)
      setProgress({ pct: 0, label: '' })
      if (!previewEnvelope.ok) {
        const message = previewEnvelope.error?.message || '未知错误'
        setPreview(null)
        setPreviewError(message)
        pushLog(`[预览失败] ${message}`, 'err')
        toast('预览失败', message, 'error')
        return
      }
      const nextPreview = previewEnvelope.result
      setPreview(nextPreview)
      const s = nextPreview.summary
      pushLog(
        `[预览] 共 ${s.total} 对：可执行 ${s.executable}（就绪 ${s.ready} / 告警 ${s.warn}）、阻断 ${s.blocked}` +
        `${s.skipped > 0 ? `、跳过 ${s.skipped}` : ''}；预计总时长 ${Math.round(s.estimatedDurationSec)}s`,
        s.blocked > 0 ? 'warn' : 'ok'
      )
      for (const warning of s.warnings) pushLog(`[预览] ${warning}`, 'dim')
      for (const item of nextPreview.items) {
        for (const warning of item.warnings) pushLog(`[预览] ${item.base}: ${warning}`, 'dim')
        for (const reason of item.blockedReasons) pushLog(`[预览·阻断] ${item.base}: ${reason}`, 'err')
      }
      if (s.blocked > 0) {
        toast('存在阻断项', `有 ${s.blocked} 对无法执行，请按预览提示修正后再确认合并。`, 'error')
      } else if (s.executable === 0) {
        toast('无可执行配对', '预览中没有可执行的配对，请检查输入。', 'warning')
      } else {
        pushLog(`[预览] 请核对上方配对摘要后点击「确认合并（${s.executable} 对）」执行。`, 'info')
      }
      return
    }

    if (preview.summary.blocked > 0 || preview.summary.executable === 0) {
      toast('无法执行', '预览中存在阻断项或没有可执行配对，请修正输入后重试。', 'warning')
      return
    }

    setPreview(null)
    setPreviewError(null)
    if (mode === 'auto') {
      pushLog(`[合并] 自动配对：${options.inputDir}${options.force ? '（强制合成）' : ''}`, 'dim')
    } else {
      pushLog(`[合并] 手动配对：${video.trim()} + ${audio.trim()}`, 'dim')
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
    preview,
    previewError,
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
