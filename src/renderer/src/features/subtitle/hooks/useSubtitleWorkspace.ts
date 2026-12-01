/**
 * 字幕工作区状态机（五段共用）。
 *
 * 纪律：
 *   - 不出现 window.* / Node / Electron；所有宿主调用经 ../api；
 *   - 转录只保留 language 一个可改项，其余 ASR 参数只读展示；
 *   - 翻译偏好保存调用 buildTranslatePreferencePatch（无 deeplKey）；
 *   - 合成只经 api.runCompose，桥缺失或外挂音轨限制时如实失败。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type {
  CalibMode,
  CalibModeInfo,
  CueDto,
  FileMeta,
  LogLevel,
  LogScope,
  SubtitleApi,
  TranscribeRunResult
} from '../../../../../shared/types'
import type { FeatureConfigApi, FeatureEventsApi, FeatureShellContext } from '../../../app/feature-types'
import type { LogEntry } from '../../../ui/primitives'
import { fmtDuration } from '../../../lib/format'
import {
  pathsFromDroppedFiles,
  pickMediaPath,
  pickSubtitleFile,
  pickTaskFiles,
  probeFiles,
  runCalib as runCalibRequest,
  runCompose as runComposeRequest,
  runTranscribe as runTranscribeRequest,
  runTranslate as runTranslateRequest,
  saveSubtitleFile,
  saveTranslatePreferences,
  composeInputIssue as composeIssue,
  checkFfmpeg,
  loadCalibModes
} from '../api'
import type { ComposeInputs, ComposeStatus, SubtitlePaneId, TranslateDraft } from '../types'
import { LEGACY_CALIB_MODES } from '../../../../../shared/calib-modes'

const LANGUAGES = ['自动检测', '中文', '英语', '日语', '韩语']

interface ProgressState {
  pct: number
  label: string
}

interface TranslateSource {
  path: string
  name: string
}

export interface SubtitleWorkspace {
  pane: SubtitlePaneId
  setPane: Dispatch<SetStateAction<SubtitlePaneId>>
  taskFiles: FileMeta[]
  trFiles: FileMeta[]
  trCues: CueDto[]
  trResult: TranscribeRunResult | null
  tlSrc: TranslateSource | null
  tlCues: CueDto[]
  trLanguage: string
  setTrLanguage: Dispatch<SetStateAction<string>>
  tlOptions: TranslateDraft
  setTlOptions: Dispatch<SetStateAction<TranslateDraft>>
  trProgress: ProgressState
  tlProgress: ProgressState
  calibStage: string
  setCalibStage: Dispatch<SetStateAction<string>>
  logs: Record<LogScope, LogEntry[]>
  busy: Record<'transcribe' | 'translate' | 'calib' | 'compose', boolean>
  modes: CalibModeInfo[]
  calibSrc: string
  setCalibSrc: Dispatch<SetStateAction<string>>
  calibOut: string
  setCalibOut: Dispatch<SetStateAction<string>>
  calibMode: string
  setCalibMode: Dispatch<SetStateAction<string>>
  calibFixEn: boolean
  setCalibFixEn: Dispatch<SetStateAction<boolean>>
  calibReport: boolean
  setCalibReport: Dispatch<SetStateAction<boolean>>
  calibStatsOnly: boolean
  setCalibStatsOnly: Dispatch<SetStateAction<boolean>>
  calibAi: boolean
  setCalibAi: Dispatch<SetStateAction<boolean>>
  calibRound: number
  hasCalibOutput: boolean
  composeInputs: ComposeInputs
  setComposeInputs: Dispatch<SetStateAction<ComposeInputs>>
  composeStatus: ComposeStatus
  composeSupported: boolean
  composeIssue: string | null
  setComposeOut: (value: string) => void
  setComposeMode: (value: ComposeInputs['mode']) => void
  pickTaskVideos: () => Promise<void>
  addDroppedFiles: (files: readonly File[]) => Promise<boolean>
  addTaskFiles: (files: FileMeta[]) => void
  removeTaskFile: (index: number) => void
  clearTaskFiles: () => void
  startTask: () => Promise<void>
  pickTranscribeFiles: () => Promise<void>
  runTranscribe: (files?: FileMeta[]) => Promise<void>
  exportTranscribe: () => Promise<void>
  pickTranslateSource: () => Promise<void>
  runTranslate: () => Promise<void>
  calibPickIn: () => Promise<void>
  calibPickOut: () => Promise<void>
  runCalib: (round?: number, overrides?: { src?: string; out?: string }) => Promise<void>
  calibAgain: () => Promise<void>
  refreshCalib: () => void
  composePick: (kind: 'video' | 'sub' | 'audio') => Promise<void>
  clearComposeAudio: () => void
  runCompose: () => Promise<void>
}

function draftFromConfig(
  translate: FeatureConfigApi['values']['translate']
): TranslateDraft {
  return {
    service: translate.service,
    enabled: translate.enabled,
    target: translate.target,
    threads: translate.threads,
    deeplxEndpoint: translate.deeplxEndpoint,
    // 密钥只在本进程内存；绝不从 config 回填。
    deeplKey: '',
    deeplPro: translate.deeplPro
  }
}

export function useSubtitleWorkspace({
  api,
  config,
  events,
  shell
}: {
  api: SubtitleApi
  config: FeatureConfigApi
  events: FeatureEventsApi
  shell: FeatureShellContext | null
}): SubtitleWorkspace {
  const [pane, setPane] = useState<SubtitlePaneId>('task')

  const [taskFiles, setTaskFiles] = useState<FileMeta[]>([])
  const [trFiles, setTrFiles] = useState<FileMeta[]>([])
  const [trCues, setTrCues] = useState<CueDto[]>([])
  const [trResult, setTrResult] = useState<TranscribeRunResult | null>(null)
  const [tlSrc, setTlSrc] = useState<TranslateSource | null>(null)
  const [tlCues, setTlCues] = useState<CueDto[]>([])

  const [trLanguage, setTrLanguage] = useState('自动检测')
  const [tlOptions, setTlOptions] = useState<TranslateDraft>(() => draftFromConfig(config.values.translate))
  const [trProgress, setTrProgress] = useState<ProgressState>({ pct: 0, label: '' })
  const [tlProgress, setTlProgress] = useState<ProgressState>({ pct: 0, label: '' })
  const [calibStage, setCalibStage] = useState('等待校准')

  const [logs, setLogs] = useState<Record<LogScope, LogEntry[]>>({
    transcribe: [],
    translate: [],
    calib: [],
    compose: [],
    download: [],
    // Round7：LogScope + 'edit'（编辑积木复用 subtitle:log/progress，D11）。
    edit: [],
    // Round8 A-2：LogScope + 'library'（视频库 sidecar 事件同平面复用）。
    library: []
  })
  const [busy, setBusy] = useState({
    transcribe: false,
    translate: false,
    calib: false,
    compose: false
  })

  const [modes, setModes] = useState<CalibModeInfo[]>([...LEGACY_CALIB_MODES])
  const [calibSrc, setCalibSrc] = useState('')
  const [calibOut, setCalibOut] = useState('')
  const [calibMode, setCalibMode] = useState('bi')
  const [calibFixEn, setCalibFixEn] = useState(false)
  const [calibReport, setCalibReport] = useState(true)
  const [calibStatsOnly, setCalibStatsOnly] = useState(false)
  const [calibAi, setCalibAi] = useState(false)
  const [calibRound, setCalibRound] = useState(0)
  const [lastCalib, setLastCalib] = useState<{ src: string; out: string } | null>(null)

  const composeSupported = typeof api.composeRun === 'function'
  const [composeInputs, setComposeInputs] = useState<ComposeInputs>({
    video: '',
    sub: '',
    audio: '',
    mode: 'soft',
    out: ''
  })
  const [composeStatus, setComposeStatus] = useState<ComposeStatus>({
    phase: composeSupported ? 'idle' : 'waiting-host',
    pct: 0,
    label: composeSupported ? '等待选择视频与字幕' : '等待宿主提供 compose:run'
  })

  const pushLog = useCallback((scope: LogScope, text: string, level: LogLevel = 'dim') => {
    setLogs((previous) => ({
      ...previous,
      [scope]: [...previous[scope], { text, tone: level }]
    }))
  }, [])

  const firstConfigSync = useRef(false)
  const previousTranslate = useRef(config.values.translate)

  // 初次配置就绪时同步语言与翻译偏好；之后只在非密钥字段变化时跟进，保留草稿密钥。
  useEffect(() => {
    if (!config.ready) return
    if (!firstConfigSync.current) {
      firstConfigSync.current = true
      const language = config.values.asr.language
      setTrLanguage(LANGUAGES.includes(language) ? language : '自动检测')
      setTlOptions(draftFromConfig(config.values.translate))
    }
  }, [config.ready, config.values.asr.language, config.values.translate])

  useEffect(() => {
    const previous = previousTranslate.current
    const next = config.values.translate
    previousTranslate.current = next
    if (previous === next) return
    setTlOptions((draft) => ({
      ...draft,
      service: next.service,
      enabled: next.enabled,
      target: next.target,
      threads: next.threads,
      deeplxEndpoint: next.deeplxEndpoint,
      deeplPro: next.deeplPro
    }))
  }, [config.values.translate])

  // 主进程日志 / 进度事件（含 compose scope）；无壳层事件时静默退化为本地状态。
  useEffect(() => {
    const offLog = events.onLog((payload) => {
      pushLog(payload.scope, payload.text, payload.level)
    })
    const offProgress = events.onProgress((payload) => {
      if (payload.scope === 'transcribe') {
        setTrProgress({ pct: payload.pct, label: payload.label })
      } else if (payload.scope === 'translate') {
        setTlProgress({ pct: payload.pct, label: payload.label })
      } else if (payload.scope === 'compose') {
        setComposeStatus((previous) => ({
          ...previous,
          phase: previous.phase === 'running' ? 'running' : 'ready',
          pct: payload.pct,
          label: payload.label
        }))
      } else {
        setCalibStage(payload.label)
      }
    })
    return () => {
      offLog()
      offProgress()
    }
  }, [events, pushLog])

  // 片源模式 + ffmpeg 自检；服务失败只记录，不阻止页面。
  useEffect(() => {
    let alive = true
    void loadCalibModes(api)
      .then((list) => {
        if (alive && list.length) setModes(list)
      })
      .catch(() => setModes([...LEGACY_CALIB_MODES]))
    void checkFfmpeg(api)
      .then((check) => {
        if (!alive) return
        if (check.ffmpeg.ok) pushLog('transcribe', 'ffmpeg 就绪：' + check.ffmpeg.cmd, 'dim')
        else pushLog('transcribe', '未找到 ffmpeg，视频抽音频将不可用（音频文件转录不受影响）。', 'warn')
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [api, pushLog])

  const addTaskFiles = useCallback((files: FileMeta[]): void => {
    setTaskFiles((previous) => {
      const merged = [...previous]
      for (const file of files) {
        if (!merged.some((item) => item.path === file.path)) merged.push(file)
      }
      return merged
    })
  }, [])

  const pickTaskVideos = async (): Promise<void> => {
    const result = await pickTaskFiles(api)
    if (result.ok) addTaskFiles(result.files)
    else if (result.error) pushLog('transcribe', result.error, 'err')
  }

  const addDroppedFiles = async (files: readonly File[]): Promise<boolean> => {
    const paths = pathsFromDroppedFiles(files, shell?.filePathForDroppedFile)
    if (paths.length === 0) {
      pushLog('transcribe', '拖拽未取得本机路径：请确认应用由 Electron 壳启动，或改用「选择视频 / 音频」。', 'warn')
      return false
    }
    const result = await probeFiles(api, paths)
    if (result.ok) {
      addTaskFiles(result.files)
      return result.files.length > 0
    }
    if (result.error) pushLog('transcribe', result.error, 'err')
    return false
  }

  const removeTaskFile = (index: number): void => {
    setTaskFiles((previous) => previous.filter((_, i) => i !== index))
  }

  const clearTaskFiles = (): void => setTaskFiles([])

  const pickTranscribeFiles = async (): Promise<void> => {
    const result = await pickTaskFiles(api)
    if (result.ok && result.files.length) setTrFiles(result.files)
    else if (result.error) pushLog('transcribe', result.error, 'err')
  }

  const runTranscribe = async (filesArg?: FileMeta[]): Promise<void> => {
    const files = filesArg || trFiles
    if (!files.length) {
      pushLog('transcribe', '请先选择视频 / 音频文件', 'warn')
      return
    }

    setTrProgress({ pct: 0, label: '准备中…' })
    setBusy((previous) => ({ ...previous, transcribe: true }))
    pushLog('transcribe', `===== 开始转录 ${files.length} 个文件 =====`, 'info')
    try {
      const result = await runTranscribeRequest(
        api,
        files.map((file) => file.path),
        trLanguage
      )
      setTrResult(result)
      if (result.activeCues) setTrCues(result.activeCues)
      const okJobs = result.jobs.filter((job) => !job.error).length
      setTrProgress({
        pct: result.failed === 0 ? 100 : 70,
        label: `完成 ${okJobs}/${result.total}${result.failed ? `，失败 ${result.failed}` : ''}`
      })
      if (result.failed === 0) pushLog('transcribe', '全部完成，字幕已写到源文件同目录', 'ok')
      else pushLog('transcribe', '有任务失败，详见转录日志', 'warn')
    } catch (error) {
      pushLog('transcribe', '[错误] ' + (error as Error).message, 'err')
    } finally {
      setBusy((previous) => ({ ...previous, transcribe: false }))
    }
  }

  const startTask = async (): Promise<void> => {
    if (!taskFiles.length) {
      pushLog('transcribe', '请先添加至少一个视频文件', 'warn')
      return
    }
    const files = taskFiles.slice()
    setTrFiles(files)
    setPane('transcribe')
    pushLog('transcribe', `任务创建：带入 ${files.length} 个视频`, 'info')
    await runTranscribe(files)
  }

  const exportTranscribe = async (): Promise<void> => {
    if (!trCues.length) {
      pushLog('transcribe', '还没有可导出的转录结果', 'warn')
      return
    }
    const base = trFiles[0]?.name ? trFiles[0].name.replace(/\.[^.]+$/, '') : 'subtitle'
    const result = await saveSubtitleFile(api, {
      title: '导出转录字幕',
      cues: trCues,
      mode: 'source',
      suggestedName: base + '.srt'
    })
    if (result.ok && result.path) {
      pushLog('transcribe', '[导出] ' + result.path, 'ok')
    } else if (result.error) {
      pushLog('transcribe', '[导出失败] ' + result.error, 'err')
    }
  }

  const pickTranslateSource = async (): Promise<void> => {
    const result = await pickSubtitleFile(api, { title: '选择要翻译的字幕', withCues: true })
    if (!result || result.canceled) return
    if (!result.ok) {
      pushLog('translate', result.error || '字幕解析失败', 'err')
      return
    }
    setTlSrc({ path: result.path || '', name: result.name || '' })
    setTlCues((result.cues || []).map((cue) => ({ ...cue, translated: '' })))
  }

  const runTranslate = async (): Promise<void> => {
    if (!tlSrc) {
      pushLog('translate', '请先选择要翻译的 .srt 字幕文件', 'warn')
      return
    }
    if (!tlOptions.enabled) {
      pushLog('translate', '「翻译字幕」开关未开启', 'warn')
      return
    }

    setTlProgress({ pct: 0, label: '准备中…' })
    setBusy((previous) => ({ ...previous, translate: true }))
    pushLog('translate', `===== 开始翻译：${tlSrc.name} =====`, 'info')
    try {
      // 偏好保存不含 deeplKey；失败只记日志，不阻止本次翻译。
      try {
        await saveTranslatePreferences(config, tlOptions)
      } catch (error) {
        pushLog('translate', '[偏好未保存] ' + (error as Error).message, 'warn')
      }
      const preview = await runTranslateRequest(api, tlSrc.path, tlOptions)
      setTlCues(preview.cues)
      if (preview.ok) {
        setTlProgress({
          pct: 100,
          label: `完成 ${preview.total} 条${preview.errors ? `，失败 ${preview.errors}` : ''}`
        })
        pushLog(
          'translate',
          preview.errors
            ? `完成，但有 ${preview.errors} 条未译出（保留原文，不写 ERROR）`
            : '翻译完成；文件为双语（原文在上、译文在下）',
          preview.errors ? 'warn' : 'ok'
        )
      } else {
        setTlProgress({ pct: 0, label: '失败' })
        pushLog('translate', preview.error || '翻译失败', 'err')
      }
    } catch (error) {
      pushLog('translate', '[错误] ' + (error as Error).message, 'err')
    } finally {
      setBusy((previous) => ({ ...previous, translate: false }))
    }
  }

  const calibPickIn = async (): Promise<void> => {
    const result = await pickSubtitleFile(api, { title: '选择要校准的 .srt 字幕' })
    if (!result.ok || result.canceled || !result.path) return
    setCalibSrc(result.path)
    setCalibStage('已选择：' + (result.name || ''))
  }

  const calibPickOut = async (): Promise<void> => {
    const result = await saveSubtitleFile(api, {
      title: '选择校准输出位置',
      suggestedName: 'subtitle.calib.srt'
    })
    if (result.ok && result.path) setCalibOut(result.path)
  }

  const runCalib = async (
    round = 0,
    overrides?: { src?: string; out?: string }
  ): Promise<void> => {
    const src = overrides?.src ?? calibSrc.trim()
    const out = overrides?.out ?? calibOut.trim()
    if (!src) {
      pushLog('calib', '请先选择 .srt 字幕文件', 'warn')
      return
    }

    setBusy((previous) => ({ ...previous, calib: true }))
    setCalibStage(calibStatsOnly ? '统计中…' : calibAi ? '机械校准 + AI 复校中…' : '校准中…')
    pushLog(
      'calib',
      `===== 开始校准（模式 ${calibMode}${calibFixEn ? ' + --fix-en' : ''}${calibAi ? ' + AI' : ''}）=====`,
      'info'
    )
    try {
      const result = await runCalibRequest(api, {
        src,
        out,
        mode: calibMode as CalibMode,
        fixEn: calibFixEn,
        report: calibReport,
        statsOnly: calibStatsOnly,
        ai: calibAi,
        round: round || undefined
      })
      if (result.ok) {
        if (result.out && !calibStatsOnly) setLastCalib({ src, out: result.out })
        if (calibAi) setCalibRound(result.round || 1)
        if (calibStatsOnly) {
          setCalibStage(`统计完成：命中 ${result.changes ?? 0} 处（未写文件）`)
        } else if (calibAi) {
          setCalibStage(`校准完成：术语 ${result.scriptChanges ?? 0} + AI ${result.aiChanges ?? 0} 处`)
        } else {
          setCalibStage(`校准完成：${result.changes ?? 0} 处`)
        }
        pushLog('calib', '校准完成', 'ok')
      } else {
        setCalibStage('失败')
        pushLog('calib', '[错误] ' + result.error, 'err')
      }
    } catch (error) {
      pushLog('calib', '[错误] ' + (error as Error).message, 'err')
    } finally {
      setBusy((previous) => ({ ...previous, calib: false }))
    }
  }

  const calibAgain = async (): Promise<void> => {
    if (!lastCalib || !calibAi) {
      pushLog('calib', '「再次校准」仅用于 AI 多轮复校，请先开启 AI 并完成一次校准。', 'warn')
      return
    }
    await runCalib(calibRound + 1, { src: lastCalib.out, out: lastCalib.out })
  }

  const refreshCalib = (): void => {
    setCalibStage('已就绪')
    pushLog('calib', '已刷新校准面板', 'dim')
  }

  const setComposeOut = (value: string): void => {
    setComposeInputs((previous) => ({ ...previous, out: value }))
  }

  const setComposeMode = (value: ComposeInputs['mode']): void => {
    setComposeInputs((previous) => ({ ...previous, mode: value }))
  }

  const composePick = async (kind: 'video' | 'sub' | 'audio'): Promise<void> => {
    const title = kind === 'video' ? '选择视频文件' : kind === 'sub' ? '选择字幕文件' : '选择外挂音轨'
    const result = await pickMediaPath(api, title)
    if (result.canceled) return
    if (!result.ok || !result.path) {
      pushLog('compose', result.error || '文件选择失败', 'err')
      return
    }
    if (kind === 'video' && result.kind !== 'video') {
      pushLog('compose', '所选文件不是视频：' + result.path, 'warn')
      return
    }
    if (kind === 'sub' && result.kind !== 'subtitle') {
      pushLog('compose', '所选文件不是 .srt 字幕：' + result.path, 'warn')
      return
    }
    if (kind === 'audio' && result.kind !== 'audio') {
      pushLog('compose', '所选文件不是音频：' + result.path, 'warn')
      return
    }
    setComposeInputs((previous) => ({ ...previous, [kind]: result.path || '' }))
    setComposeStatus((previous) => (
      previous.phase === 'running' ? previous : {
        ...previous,
        phase: composeSupported ? 'ready' : 'waiting-host',
        label: composeSupported ? '已选择输入，等待合成' : '已选择输入；宿主未提供 compose:run'
      }
    ))
    pushLog('compose', `[选择${kind === 'video' ? '视频' : kind === 'sub' ? '字幕' : '音轨'}] ${result.path}`, 'dim')
  }

  const clearComposeAudio = (): void => {
    setComposeInputs((previous) => ({ ...previous, audio: '' }))
  }

  const runCompose = async (): Promise<void> => {
    if (!composeSupported) {
      setComposeStatus({
        phase: 'waiting-host',
        pct: 0,
        label: '等待宿主提供 compose:run',
        message: '当前 preload / main 未暴露 compose:run；UI 不会伪造成功。'
      })
      pushLog('compose', '[等待] 宿主未提供 compose:run；本次未执行。', 'warn')
      return
    }
    const issue = composeIssue(composeInputs)
    if (issue) {
      setComposeStatus({ phase: 'failed', pct: 0, label: '预检未通过', message: issue })
      pushLog('compose', '[预检未通过] ' + issue, 'warn')
      return
    }

    setBusy((previous) => ({ ...previous, compose: true }))
    setComposeStatus({ phase: 'running', pct: 0, label: '正在合成…' })
    pushLog('compose', '===== 开始字幕合成 =====', 'info')
    try {
      const result = await runComposeRequest(api, composeInputs)
      if (result.ok) {
        setComposeStatus({
          phase: 'success',
          pct: 100,
          label: '合成完成',
          result
        })
        pushLog('compose', '[完成] ' + (result.out || '输出已生成'), 'ok')
      } else if (result.partialOutput) {
        setComposeStatus({
          phase: 'partial',
          pct: 100,
          label: '失败但可能留下半成品',
          message: result.error || '合成失败，输出可能已部分落盘，不能当作成功。',
          result
        })
        pushLog('compose', '[半成品] ' + (result.error || '失败，输出可能部分落盘'), 'err')
      } else {
        setComposeStatus({
          phase: 'failed',
          pct: 0,
          label: '合成失败',
          message: result.error || '合成失败',
          result
        })
        pushLog('compose', '[失败] ' + (result.error || '未知错误'), 'err')
      }
    } catch (error) {
      setComposeStatus({
        phase: 'failed',
        pct: 0,
        label: '合成调用异常',
        message: (error as Error).message
      })
      pushLog('compose', '[错误] ' + (error as Error).message, 'err')
    } finally {
      setBusy((previous) => ({ ...previous, compose: false }))
    }
  }

  const issue = composeIssue(composeInputs)

  return {
    pane,
    setPane,
    taskFiles,
    trFiles,
    trCues,
    trResult,
    tlSrc,
    tlCues,
    trLanguage,
    setTrLanguage,
    tlOptions,
    setTlOptions,
    trProgress,
    tlProgress,
    calibStage,
    setCalibStage,
    logs,
    busy,
    modes,
    calibSrc,
    setCalibSrc,
    calibOut,
    setCalibOut,
    calibMode,
    setCalibMode,
    calibFixEn,
    setCalibFixEn,
    calibReport,
    setCalibReport,
    calibStatsOnly,
    setCalibStatsOnly,
    calibAi,
    setCalibAi,
    calibRound,
    hasCalibOutput: Boolean(lastCalib),
    composeInputs,
    setComposeInputs,
    composeStatus,
    composeSupported,
    composeIssue: issue,
    setComposeOut,
    setComposeMode,
    pickTaskVideos,
    addDroppedFiles,
    addTaskFiles,
    removeTaskFile,
    clearTaskFiles,
    startTask,
    pickTranscribeFiles,
    runTranscribe,
    exportTranscribe,
    pickTranslateSource,
    runTranslate,
    calibPickIn,
    calibPickOut,
    runCalib,
    calibAgain,
    refreshCalib,
    composePick,
    clearComposeAudio,
    runCompose
  }
}

export function summarizeFiles(files: FileMeta[]): string {
  if (!files.length) return ''
  const duration = files.reduce((total, file) => total + (file.duration || 0), 0)
  return `共 ${files.length} 个文件，总时长 ${fmtDuration(duration)}`
}
