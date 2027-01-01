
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
import type { LogLevel, LogScope } from '../../../../../shared/contracts/common'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  CalibModeInfo,
  CueDto,
  FileMeta,
  PickSrtResult,
  TranscribeRunResult
} from '../../../../../shared/contracts/subtitle'
import type { FeatureConfigApi, FeatureEventsApi, FeatureShellContext } from '../../../app/feature-types'
import type { LogEntry } from '../../../ui/primitives'
import { consumeSubtitleFiles, onIntake } from '../../../app/intake'
import { fmtDuration } from '../../../lib/format'
import {
  pathsFromDroppedFiles,
  pickMediaPath,
  pickSubtitleFile,
  pickTaskFiles,
  probeFiles,
  readSubtitlePath,
  subtitleDropIssue,
  runCompose as runComposeRequest,
  runTranscribe as runTranscribeRequest,
  runTranslate as runTranslateRequest,
  runTranslateBatch as runTranslateBatchRequest,
  saveSubtitleFile,
  saveTranslatePreferences,
  composeInputIssue as composeIssue,
  checkFfmpeg,
  loadCalibModes
  } from '../api'
import { useSubtitleVoiceprint } from './useSubtitleVoiceprint'
import type { ComposeInputs, ComposeStatus, SubtitlePaneId, TranslateDraft } from '../types'
import { CALIB_MODES } from '../../../../../shared/calib-modes'
import { splitBilingualCues } from '../../../../../shared/subtitle-bilingual'
import { TRANSLATE_INPUT_LABEL, isTranslateSubtitleFile } from '../../../../../shared/subtitle-formats'
import {
  DEFAULT_TRANSCRIBE_OUTPUT_FORMAT,
  normalizeLanguageLabel,
  normalizeOutputFormat,
  type TranscribeEngineMode,
  type TranscribeOutputFormat
} from '../../../../../shared/transcribe-prefs'
import {
  DEFAULT_SUBTITLE_LAYOUT,
  normalizeSubtitleLayout,
  saveFileName,
  type SubtitleLayout,
  type SubtitleSaveFormat
} from '../../../../../shared/subtitle-export'

/** 取同目录路径（渲染层没有 node:path）：`D:\a\b.srt` → `D:\a`。 */
function siblingPath(sourcePath: string | undefined, name: string): string {
  const file = String(sourcePath || '').trim()
  const cut = Math.max(file.lastIndexOf('\\'), file.lastIndexOf('/'))
  if (cut <= 0) return ''
  return `${file.slice(0, cut)}\\${name}`
}

/** 语言列表已迁到 shared/transcribe-prefs（19 项，与 Python 下拉逐字一致）。 */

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
  /** 切「本地 / 云端」：写 settings 的 asr.mode（与设置页同一份真值）。 */
  selectTranscribeMode: (mode: TranscribeEngineMode) => Promise<void>
  trMode: TranscribeEngineMode
  /** 输出格式：写 config.transcribe.outputFormat，下一次转录生效。 */
  selectOutputFormat: (format: TranscribeOutputFormat) => Promise<void>
  trFormat: TranscribeOutputFormat
  /** 声纹筛选开关：真值在 `data/voiceprint/selection.json`（与 Python 引擎同一份），
   *  不再是 config 摆设；切换失败会回滚并记日志。 */
  setVoiceprintAutoFilter: (enabled: boolean) => Promise<void>
  voiceprintAutoFilter: boolean
  /** 声纹名单（模板名 / 已启用）+ 数据目录，供名单弹窗回显。 */
  vpTemplates: string[]
  vpSelection: string[]
  vpDir: string
  /** 录入中（Python 推理可能需要几十秒）。 */
  voiceprintBusy: boolean
  voiceprintNote: string
  refreshVoiceprints: () => Promise<void>
  selectVoiceprint: (name: string, checked: boolean) => Promise<void>
  deleteVoiceprint: (name: string) => Promise<void>
  /** 声纹录入表单（原为页面本地 state，挪到工作区才能被执行链读取）。 */
  voiceSource: string
  setVoiceSource: Dispatch<SetStateAction<string>>
  voiceAutoSegment: boolean
  setVoiceAutoSegment: Dispatch<SetStateAction<boolean>>
  voiceStartAt: number
  setVoiceStartAt: Dispatch<SetStateAction<number>>
  voiceDuration: number
  setVoiceDuration: Dispatch<SetStateAction<number>>
  voiceSpeaker: string
  setVoiceSpeaker: Dispatch<SetStateAction<string>>
  voiceAppend: boolean
  setVoiceAppend: Dispatch<SetStateAction<boolean>>
  pickVoiceSource: () => Promise<void>
  enrollVoiceprint: () => Promise<void>
  /** 识别语言落盘（settings 的 asr.language），供下次转录与任务创建复用。 */
  commitTrLanguage: (label: string) => Promise<void>
  tlOptions: TranslateDraft
  setTlOptions: Dispatch<SetStateAction<TranslateDraft>>
  trProgress: ProgressState
  tlProgress: ProgressState
  logs: Record<LogScope, LogEntry[]>
  busy: Record<'transcribe' | 'translate' | 'calib' | 'compose', boolean>
  modes: CalibModeInfo[]
  calibSrc: string
  setCalibSrc: Dispatch<SetStateAction<string>>
  calibOut: string
  setCalibOut: Dispatch<SetStateAction<string>>
  calibMode: string
  setCalibMode: Dispatch<SetStateAction<string>>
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
  dropTranscribeFiles: (files: readonly File[]) => Promise<boolean>
  runTranscribe: (files?: FileMeta[]) => Promise<void>
  exportTranscribe: () => Promise<void>
  pickTranslateSource: () => Promise<void>
  /** 拖入字幕：translate 直接载入表格，calib 只填输入路径。 */
  dropSubtitleFiles: (files: readonly File[], target: 'translate' | 'calib') => Promise<boolean>
  /** 表格内直接校对：原文 / 译文按序号回写，不改时间轴与序号。 */
  updateCue: (no: number, patch: { text?: string; translated?: string }) => void
  saveTranslate: () => Promise<void>
  /** 保存▾：按指定格式导出（srt/ass/vtt/json/txt），排布取 subtitle.layout。 */
  saveTranslateAs: (format: SubtitleSaveFormat) => Promise<void>
  /** 字幕排布（译文在上 / 原文在上 / 仅译文 / 仅原文），落 config.subtitle.layout。 */
  tlLayout: SubtitleLayout
  selectTlLayout: (layout: SubtitleLayout) => Promise<void>
  /** 自定义 Prompt（落 config.subtitle.customPrompt），空串表示未设置。 */
  customPrompt: string
  saveCustomPrompt: (text: string) => Promise<void>
  runTranslate: () => Promise<void>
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
  const [pane, setPane] = useState<SubtitlePaneId>('transcribe')

  const [taskFiles, setTaskFiles] = useState<FileMeta[]>([])
  const [trFiles, setTrFiles] = useState<FileMeta[]>([])
  const [trCues, setTrCues] = useState<CueDto[]>([])
  const [trResult, setTrResult] = useState<TranscribeRunResult | null>(null)
  const [tlSrc, setTlSrc] = useState<TranslateSource | null>(null)
  const [tlCues, setTlCues] = useState<CueDto[]>([])

  const [trLanguage, setTrLanguage] = useState('自动检测')
  const [trMode, setTrMode] = useState<TranscribeEngineMode>(
    config.values.asr.mode === 'local' ? 'local' : 'service'
  )
  const [trFormat, setTrFormat] = useState<TranscribeOutputFormat>(() =>
    normalizeOutputFormat(config.values.transcribe?.outputFormat ?? DEFAULT_TRANSCRIBE_OUTPUT_FORMAT)
  )
  const [tlOptions, setTlOptions] = useState<TranslateDraft>(() => draftFromConfig(config.values.translate))
  const [tlLayout, setTlLayoutState] = useState<SubtitleLayout>(() =>
    normalizeSubtitleLayout(config.values.subtitle?.layout ?? DEFAULT_SUBTITLE_LAYOUT)
  )
  const [customPrompt, setCustomPromptState] = useState(config.values.subtitle?.customPrompt ?? '')
  const [trProgress, setTrProgress] = useState<ProgressState>({ pct: 0, label: '' })
  const [tlProgress, setTlProgress] = useState<ProgressState>({ pct: 0, label: '' })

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

  // 翻译任务计数：批量可以连续追加，单个布尔会在第一批 finally 时把第二批的 busy 提前关掉。
  const translateWorkRef = useRef(0)
  const beginTranslateWork = (): void => {
    translateWorkRef.current += 1
    setBusy((previous) => ({ ...previous, translate: true }))
  }
  const endTranslateWork = (): void => {
    translateWorkRef.current = Math.max(0, translateWorkRef.current - 1)
    if (translateWorkRef.current === 0) {
      setBusy((previous) => ({ ...previous, translate: false }))
    }
  }

  const [modes, setModes] = useState<CalibModeInfo[]>([...CALIB_MODES])
  const [calibSrc, setCalibSrc] = useState('')
  const [calibOut, setCalibOut] = useState('')
  const [calibMode, setCalibMode] = useState('bi')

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

  /* ---------------- 声纹子域（useSubtitleVoiceprint） ---------------- */
  const {
    voiceprintAutoFilter,
    vpTemplates,
    vpSelection,
    vpDir,
    voiceprintBusy,
    voiceprintNote,
    voiceSource,
    setVoiceSource,
    voiceAutoSegment,
    setVoiceAutoSegment,
    voiceStartAt,
    setVoiceStartAt,
    voiceDuration,
    setVoiceDuration,
    voiceSpeaker,
    setVoiceSpeaker,
    voiceAppend,
    setVoiceAppend,
    refreshVoiceprints,
    setVoiceprintAutoFilter,
    selectVoiceprint,
    deleteVoiceprint,
    pickVoiceSource,
    enrollVoiceprint
  } = useSubtitleVoiceprint({
    api,
    pushLog,
    initialAutoFilter: config.values.transcribe?.voiceprintAutoFilter === true
  })

  /**
   * 初值对齐：设置页「转录模型来源 / 识别语言」与字幕页命令栏是同一份真值
   * （settings 的 asr 段）。挂载时重新读一次，避免用 config 镜像里的旧快照
   * 把下拉留在上一次的模式上。
   */
  useEffect(() => {
    let alive = true
    if (typeof api.settingsGet !== 'function') return
    api
      .settingsGet()
      .then((result) => {
        if (!alive || !result.ok || !result.snapshot) return
        const mode = result.snapshot.asr.mode === 'local' ? 'local' : 'service'
        setTrMode((current) => (current === mode ? current : mode))
        const language = normalizeLanguageLabel(result.snapshot.asr.language || '自动检测')
        setTrLanguage((current) => (current === language ? current : language))
      })
      .catch(() => {
        /* 读不到设置就沿用 config 旧值，不阻断页面 */
      })
    return () => {
      alive = false
    }
  }, [api])

  /**
   * 切「本地 / 云端」：写 settings 的 asr.mode，与设置页共用同一份真值。
   * 失败时回滚界面状态并如实记日志，不把界面留在「显示云端、实际本地」的分叉上。
   */
  const selectTranscribeMode = useCallback(
    async (mode: TranscribeEngineMode) => {
      const previous = trMode
      setTrMode(mode)
      try {
        const result = await api.settingsPatch({ asr: { mode } })
        if (!result.ok) {
          setTrMode(previous)
          pushLog(
            'transcribe',
            `切换转录模型失败：${result.error ?? result.code ?? '未知原因'}`,
            'err'
          )
          return
        }
        if (result.warning) pushLog('transcribe', result.warning, 'warn')
        pushLog('transcribe', `已切换到「${mode === 'local' ? '本地' : '云端'}」转录`, 'info')
      } catch (error) {
        setTrMode(previous)
        pushLog('transcribe', `切换转录模型失败：${(error as Error).message}`, 'err')
      }
    },
    [api, pushLog, trMode]
  )

  /** 识别语言落盘：与 Python 一致存中文标签（引擎与任务创建都按标签反构造）。 */
  const commitTrLanguage = useCallback(
    async (label: string) => {
      const value = normalizeLanguageLabel(label)
      const previous = trLanguage
      setTrLanguage(value)
      try {
        const result = await api.settingsPatch({ asr: { language: value } })
        if (!result.ok) {
          setTrLanguage(previous)
          pushLog('transcribe', `识别语言未保存：${result.error ?? result.code ?? '未知原因'}`, 'err')
        }
      } catch (error) {
        setTrLanguage(previous)
        pushLog('transcribe', `识别语言未保存：${(error as Error).message}`, 'err')
      }
    },
    [api, pushLog, trLanguage]
  )

  /** 输出格式：写 config.transcribe.outputFormat，下一次转录生效。 */
  const selectOutputFormat = useCallback(
    async (format: TranscribeOutputFormat) => {
      const value = normalizeOutputFormat(format)
      const previous = trFormat
      setTrFormat(value)
      try {
        await config.save({ transcribe: { outputFormat: value } })
      } catch (error) {
        setTrFormat(previous)
        pushLog('transcribe', `输出格式未保存：${(error as Error).message}`, 'err')
      }
    },
    [config, pushLog, trFormat]
  )

  /** 字幕排布：写 config.subtitle.layout（保存▾ 与合成共用同一份真值）。 */
  const selectTlLayout = useCallback(
    async (layout: SubtitleLayout) => {
      const value = normalizeSubtitleLayout(layout)
      const previous = tlLayout
      setTlLayoutState(value)
      try {
        await config.save({ subtitle: { layout: value } })
        pushLog('translate', `[排布] 已切换为「${value}」：保存▾ 与翻译产物均按此排布`, 'info')
      } catch (error) {
        setTlLayoutState(previous)
        pushLog('translate', `字幕排布未保存：${(error as Error).message}`, 'err')
      }
    },
    [config, pushLog, tlLayout]
  )

  /** 自定义 Prompt：写 config.subtitle.customPrompt（空串＝清除，按钮恢复默认色）。 */
  const saveCustomPrompt = useCallback(
    async (text: string) => {
      const value = String(text ?? '')
      const previous = customPrompt
      setCustomPromptState(value)
      try {
        await config.save({ subtitle: { customPrompt: value } })
        pushLog(
          'translate',
          value.trim() ? '[Prompt] 已保存文稿提示' : '[Prompt] 已清除文稿提示',
          'info'
        )
      } catch (error) {
        setCustomPromptState(previous)
        pushLog('translate', `Prompt 未保存：${(error as Error).message}`, 'err')
      }
    },
    [config, customPrompt, pushLog]
  )

  const firstConfigSync = useRef(false)
  const previousTranslate = useRef(config.values.translate)

  // 初次配置就绪时同步语言与翻译偏好；之后只在非密钥字段变化时跟进，保留草稿密钥。
  useEffect(() => {
    if (!config.ready) return
    if (!firstConfigSync.current) {
      firstConfigSync.current = true
      const language = config.values.asr.language
      setTrLanguage(normalizeLanguageLabel(language))
      setTlOptions(draftFromConfig(config.values.translate))
      setTlLayoutState(normalizeSubtitleLayout(config.values.subtitle?.layout ?? DEFAULT_SUBTITLE_LAYOUT))
      setCustomPromptState(config.values.subtitle?.customPrompt ?? '')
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
      .catch(() => setModes([...CALIB_MODES]))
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

  // 拖入即用：拖拽的文件直接进转录列表，不再回弹一个“选择文件”对话框。
  const dropTranscribeFiles = async (files: readonly File[]): Promise<boolean> => {
    const paths = pathsFromDroppedFiles(files, shell?.filePathForDroppedFile)
    if (paths.length === 0) {
      pushLog('transcribe', '拖拽未取得本机路径：请确认应用由 Electron 壳启动，或改用「打开文件」。', 'warn')
      return false
    }
    const result = await probeFiles(api, paths)
    if (!result.ok) {
      pushLog('transcribe', result.error || '读取拖入文件失败', 'err')
      return false
    }
    if (result.files.length === 0) {
      pushLog('transcribe', '拖入的文件读不到音视频信息，已忽略', 'warn')
      return false
    }
    setTrFiles(result.files)
    pushLog('transcribe', `[拖入] ${summarizeFiles(result.files)}`, 'info')
    return true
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
      const trOutputFormat: 'srt' | 'vtt' = trFormat === 'VTT' ? 'vtt' : 'srt'
      const result = await runTranscribeRequest(
        api,
        files.map((file) => file.path),
        trLanguage,
        trOutputFormat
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

  /* ---------------- 首页带入的文件（原版任务创建 → 语音转录） ---------------- */
  const intakeRunRef = useRef(runTranscribe)
  intakeRunRef.current = runTranscribe
  useEffect(() => {
    const take = (): void => {
      const paths = consumeSubtitleFiles()
      if (paths.length === 0) return
      void (async () => {
        const result = await probeFiles(api, paths)
        if (!result.ok) {
          if (result.error) pushLog('transcribe', result.error, 'err')
          return
        }
        if (result.files.length === 0) return
        setTrFiles(result.files)
        setPane('transcribe')
        pushLog('transcribe', `首页带入 ${result.files.length} 个文件，开始转录`, 'info')
        await intakeRunRef.current(result.files)
      })()
    }
    take()
    return onIntake(take)
  }, [api, pushLog])

  const exportTranscribe = async (): Promise<void> => {
    if (!trCues.length) {
      pushLog('transcribe', '还没有可导出的转录结果', 'warn')
      return
    }
    const useVtt = trFormat === 'VTT'
    const name = saveFileName(useVtt ? 'vtt' : 'srt', trFiles[0]?.name || 'subtitle')
    const result = await saveSubtitleFile(api, {
      title: '导出转录字幕',
      cues: trCues,
      ...(useVtt ? { format: 'vtt' as const, layout: tlLayout } : { mode: 'source' as const }),
      suggestedName: name,
      sourcePath: trFiles[0]?.path,
      path: siblingPath(trFiles[0]?.path, name) || undefined
    })
    if (result.ok && result.path) {
      pushLog('transcribe', '[导出] ' + result.path, 'ok')
    } else if (result.error) {
      pushLog('transcribe', '[导出失败] ' + result.error, 'err')
    }
  }

  // 校准产物载入发生在事件回调里（闭包只建一次），目标语言用 ref 取当前值。
  const tlTargetRef = useRef(tlOptions.target)
  tlTargetRef.current = tlOptions.target

  const applyTranslateFile = (result: PickSrtResult): boolean => {
    const cues = result.cues || []
    if (cues.length === 0) {
      pushLog('translate', `没有解析到字幕条目：${result.name || result.path || ''}`, 'warn')
      setTlProgress({ pct: 0, label: '未解析到条目' })
      return false
    }
    setTlSrc({ path: result.path || '', name: result.name || '' })
    // 双语 SRT（校准产物 / 本应用保存的双语字幕）每条正文是「原文 + 译文」两行，
    // 解析器只给一个 text；不拆开就会全堆在原文列、译文列永远是空的。
    const { cues: loaded, split } = splitBilingualCues(cues, tlTargetRef.current)
    setTlCues(loaded)
    setTlProgress({
      pct: 0,
      label: `已载入 ${loaded.length} 条${split ? `（双语 ${split} 条已拆成原文/译文）` : ''}`
    })
    pushLog(
      'translate',
      `[载入] ${result.path || result.name || ''}（${loaded.length} 条${
        split ? `，识别为双语字幕：${split} 条已拆成原文/译文` : ''
      }）`,
      'ok'
    )
    return true
  }

  const pickTranslateSource = async (): Promise<void> => {
    const result = await pickSubtitleFile(api, { title: '选择要翻译的字幕', withCues: true })
    if (!result || result.canceled) return
    if (!result.ok) {
      pushLog('translate', result.error || '字幕解析失败', 'err')
      return
    }
    applyTranslateFile(result)
  }

  const dropSubtitleFiles = async (
    files: readonly File[],
    target: 'translate' | 'calib'
  ): Promise<boolean> => {
    const scope: LogScope = target === 'translate' ? 'translate' : 'calib'
    const paths = pathsFromDroppedFiles(files, shell?.filePathForDroppedFile)
    if (paths.length === 0) {
      pushLog(scope, '拖拽未取得本机路径：请确认应用由 Electron 壳启动，或改用「打开字幕」。', 'warn')
      return false
    }
    const first = paths[0]

    if (target === 'calib') {
      if (paths.length > 1) {
        pushLog('calib', `校准一次只接一个字幕文件，已取第一个：${first}`, 'warn')
      }
      const issue = subtitleDropIssue(first, 'calib')
      if (issue) {
        pushLog('calib', issue + '：' + first, 'warn')
        return false
      }
      setCalibSrc(first)
      pushLog('calib', `[拖入] ${first}`, 'info')
      return true
    }

    const isBatch = paths.length > 1 || !isTranslateSubtitleFile(first)
    if (!isBatch) {
      const issue = subtitleDropIssue(first, 'translate')
      if (issue) {
        pushLog('translate', issue + '：' + first, 'warn')
        return false
      }
      const result = await readSubtitlePath(api, first)
      if (!result.ok) {
        pushLog('translate', result.error || '字幕解析失败', 'err')
        return false
      }
      return applyTranslateFile(result)
    }

    const issue = subtitleDropIssue(first, 'translate')
    if (issue) {
      pushLog('translate', issue + '：' + first, 'warn')
      return false
    }
    if (!tlOptions.enabled) {
      pushLog('translate', '「翻译字幕」开关未开启', 'warn')
      return false
    }

    const confirmed = window.confirm(
      `将批量翻译 ${paths.length} 个路径（文件夹内 ${TRANSLATE_INPUT_LABEL} 会一并扫描）到「${tlOptions.target}」，继续？`
    )
    if (!confirmed) {
      pushLog('translate', '[批量] 已取消', 'dim')
      if (isTranslateSubtitleFile(first)) {
        const result = await readSubtitlePath(api, first)
        if (result.ok) return applyTranslateFile(result)
      }
      return false
    }

    const queuedBefore = translateWorkRef.current > 0
    beginTranslateWork()
    if (!queuedBefore) {
      setTlProgress({ pct: 0, label: '扫描字幕…' })
    } else {
      pushLog('translate', `[队列] 已接收新一批（${paths.length} 个路径），扫描中…`, 'info')
    }

    try {
      // 偏好保存不含 deeplKey；失败只记日志，不阻止本次批量。
      try {
        await saveTranslatePreferences(config, tlOptions)
      } catch (error) {
        pushLog('translate', '[偏好未保存] ' + (error as Error).message, 'warn')
      }

      const result = await runTranslateBatchRequest(api, paths, tlOptions)
      if (!result.batch) {
        setTlProgress({ pct: 0, label: '批量失败' })
        pushLog('translate', result.error || '当前宿主未启用批量翻译', 'err')
        return false
      }

      const batch = result.batch
      const allSkipped = batch.totalFiles > 0 && batch.skipped === batch.totalFiles
      const firstSkipReason = (batch.items || []).find((item) => item.skipped)?.reason || ''
      const allExisting = allSkipped && firstSkipReason.startsWith('已有译文')
      const allQueued = allSkipped && firstSkipReason.startsWith('已在队列')
      const label =
        batch.totalFiles === 0
          ? '批量失败'
          : allSkipped
            ? allExisting
              ? `全部已有译文（跳过 ${batch.skipped}）`
              : allQueued
                ? `已在队列中（跳过 ${batch.skipped}）`
                : `没有可翻译的字幕（跳过 ${batch.skipped}）`
            : batch.failed > 0
              ? `批量完成 ${batch.succeeded}/${batch.totalFiles}，失败 ${batch.failed}`
              : `批量完成 ${batch.succeeded}/${batch.totalFiles}`
      setTlProgress({ pct: 100, label })
      pushLog(
        'translate',
        result.error ||
          `批量完成：成功 ${batch.succeeded} / 失败 ${batch.failed} / 跳过 ${batch.skipped}`,
        allSkipped && !allExisting ? 'warn' : result.ok ? 'ok' : 'warn'
      )
      return result.ok
    } catch (error) {
      setTlProgress({ pct: 0, label: '批量失败' })
      pushLog('translate', '[批量错误] ' + (error as Error).message, 'err')
      return false
    } finally {
      endTranslateWork()
    }
  }

  /** 单元格回写：只改文案，序号 / 时间轴保持原样（保存时按 cue 原值序列化）。 */
  const updateCue = (no: number, patch: { text?: string; translated?: string }): void => {
    setTlCues((previous) =>
      previous.map((cue) => {
        if (cue.no !== no) return cue
        const next: CueDto = { ...cue }
        if (patch.text !== undefined) next.text = patch.text
        if (patch.translated !== undefined) {
          if (patch.translated.trim()) next.translated = patch.translated
          else delete next.translated
        }
        return next
      })
    )
  }

  /**
   * 保存▾：按指定格式导出。排布取 config.subtitle.layout（与 Python 保存菜单同一口径）；
   * VTT 与 SRT 共用布局/文本处理，仅时间戳分隔符与文件头不同。
   */
  const saveTranslateAs = async (format: SubtitleSaveFormat): Promise<void> => {
    if (tlCues.length === 0) {
      pushLog('translate', '还没有可保存的字幕', 'warn')
      return
    }
    const name = saveFileName(format, tlSrc?.name || 'subtitle')
    const target = siblingPath(tlSrc?.path, name)
    const result = await saveSubtitleFile(api, {
      title: `保存字幕（${format.toUpperCase()}）`,
      cues: tlCues,
      format,
      layout: tlLayout,
      suggestedName: name,
      sourcePath: tlSrc?.path,
      // 有源目录就直接写（不经系统保存框）：Windows 保存框会把长名字里的连续点
      // 当成上级目录，报「指定路径不存在」。没有源路径才退回对话框。
      path: target || undefined
    })
    if (result.ok && result.path) {
      // 只有 srt 能按 cue 读回；ass/txt/json 不做这项校验，避免误报。
      const back = format === 'srt' ? await readSubtitlePath(api, result.path) : null
      if (!back || back.ok) {
        const count = back?.cues?.length ?? tlCues.length
        setTlProgress({ pct: 100, label: format === 'srt' ? `已保存（读回 ${count} 条）` : '已保存' })
        pushLog(
          'translate',
          `[保存 ${format.toUpperCase()}] ${result.path}${format === 'srt' ? `（读回 ${count} 条）` : ''}`,
          'ok'
        )
      } else {
        pushLog(
          'translate',
          `[保存 ${format.toUpperCase()}] 已写入，但读回失败：${back.error || '未知原因'}`,
          'warn'
        )
      }
    } else if (result.ok && result.canceled) {
      pushLog('translate', '[保存] 已取消', 'dim')
    } else if (result.error) {
      pushLog('translate', result.error, 'err')
    }
  }

  const saveTranslate = async (): Promise<void> => {
    if (tlCues.length === 0) {
      pushLog('translate', '还没有可保存的字幕', 'warn')
      return
    }
    const bilingual = tlCues.some((cue) => (cue.translated || '').trim())
    const name = saveFileName('srt', tlSrc?.name || 'subtitle').replace(
      /\.srt$/i,
      bilingual ? '.bilingual.srt' : '.srt'
    )
    const target = siblingPath(tlSrc?.path, name)
    const result = await saveSubtitleFile(api, {
      title: bilingual ? '保存双语字幕' : '保存字幕',
      cues: tlCues,
      mode: bilingual ? 'bilingual' : 'source',
      suggestedName: name,
      sourcePath: tlSrc?.path,
      path: target || undefined
    })
    if (result.ok && result.path) {
      // 保存后读回，日志里直接给可读性结论（写盘成功但读不出时当场可见）。
      const back = name.toLowerCase().endsWith('.srt') ? await readSubtitlePath(api, result.path) : null
      const count = back?.cues?.length ?? tlCues.length
      setTlProgress({ pct: 100, label: back && !back.ok ? '已保存（读回失败）' : `已保存（${count} 条）` })
      pushLog(
        'translate',
        `[保存] ${result.path}${back && !back.ok ? `（读回失败：${back.error || '未知原因'}）` : `（读回 ${count} 条）`}`,
        back && !back.ok ? 'warn' : 'ok'
      )
    } else if (result.ok && result.canceled) {
      pushLog('translate', '[保存] 已取消', 'dim')
    } else if (result.error) {
      pushLog('translate', '[保存失败] ' + result.error, 'err')
    }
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

    if (translateWorkRef.current === 0) setTlProgress({ pct: 0, label: '准备中…' })
    beginTranslateWork()
    pushLog('translate', `===== 开始翻译：${tlSrc.name} =====`, 'info')
    try {
      // 偏好保存不含 deeplKey；失败只记日志，不阻止本次翻译。
      try {
        await saveTranslatePreferences(config, tlOptions)
      } catch (error) {
        pushLog('translate', '[偏好未保存] ' + (error as Error).message, 'warn')
      }
      const preview = await runTranslateRequest(api, tlSrc.path, tlOptions)
      // 引擎偶尔把双语正文整块塞回 source；有 translated 时这条是 no-op。
      setTlCues(splitBilingualCues(preview.cues, tlOptions.target).cues)
      if (preview.ok) {
        setTlProgress({
          pct: 100,
          label: `完成 ${preview.total} 条${preview.errors ? `，失败 ${preview.errors}` : ''}`
        })
        pushLog(
          'translate',
          preview.errors
            ? `完成，但有 ${preview.errors} 条未译出（保留原文，不写 ERROR）`
            : `翻译完成；文件已按「${tlLayout}」输出（排布取自当前设置）`,
          preview.errors ? 'warn' : 'ok'
        )
      } else {
        setTlProgress({ pct: 0, label: '失败' })
        pushLog('translate', preview.error || '翻译失败', 'err')
      }
    } catch (error) {
      pushLog('translate', '[错误] ' + (error as Error).message, 'err')
    } finally {
      endTranslateWork()
    }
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
    trMode,
    selectTranscribeMode,
    trFormat,
    selectOutputFormat,
    voiceprintAutoFilter,
    setVoiceprintAutoFilter,
    vpTemplates,
    vpSelection,
    vpDir,
    voiceprintBusy,
    voiceprintNote,
    refreshVoiceprints,
    selectVoiceprint,
    deleteVoiceprint,
    voiceSource,
    setVoiceSource,
    voiceAutoSegment,
    setVoiceAutoSegment,
    voiceStartAt,
    setVoiceStartAt,
    voiceDuration,
    setVoiceDuration,
    voiceSpeaker,
    setVoiceSpeaker,
    voiceAppend,
    setVoiceAppend,
    pickVoiceSource,
    enrollVoiceprint,
    commitTrLanguage,
    tlOptions,
    setTlOptions,
    trProgress,
    tlProgress,
    logs,
    busy,
    modes,
    calibSrc,
    setCalibSrc,
    calibOut,
    setCalibOut,
    calibMode,
    setCalibMode,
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
    dropTranscribeFiles,
    runTranscribe,
    exportTranscribe,
    pickTranslateSource,
    dropSubtitleFiles,
    updateCue,
    saveTranslate,
    saveTranslateAs,
    tlLayout,
    selectTlLayout,
    customPrompt,
    saveCustomPrompt,
    runTranslate,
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

