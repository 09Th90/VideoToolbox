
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
  CalibAgentEvent,
  CalibJobState,
  CalibLineageView,
  CalibSummaryView
} from '../../../../../shared/contracts/calib'
import type {
  LogLevel,
  LogScope
} from '../../../../../shared/contracts/common'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  CalibMode,
  CalibModeInfo,
  CueDto,
  FileMeta,
  PickSrtResult,
  SubtitleSummaryView,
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
  loadCalibModes,
  runCalib as runCalibRequest,
  runSubtitleSummary as runSummaryRequest,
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
  calibJobId: string
  calibJobState: CalibJobState | 'idle'
  calibProgress: number
  canResumeCalib: boolean
  hasCalibOutput: boolean
  /** 机械校准开关组：fixEn / 报告 / 仅统计 / AI Agent 模式。 */
  calibFixEn: boolean
  setCalibFixEn: Dispatch<SetStateAction<boolean>>
  calibReport: boolean
  setCalibReport: Dispatch<SetStateAction<boolean>>
  calibStatsOnly: boolean
  setCalibStatsOnly: Dispatch<SetStateAction<boolean>>
  calibAgentMode: boolean
  setCalibAgentMode: Dispatch<SetStateAction<boolean>>
  /** 在资源管理器中定位校准输出目录（复用既有 shell:open 通道）。 */
  openCalibOutputDir: () => Promise<void>
  /** v3 W7：谱系徽章 / 轮次动作 / 内联总结卡（flag 关或 Host 不可达时为 null，v2 UI 不变）。 */
  calibLineage: CalibLineageView | null
  calibSummary: CalibSummaryView | null
  calibV3Error: string
  startCalibLineage: (opts?: { forced?: boolean; round?: 'R1' | 'R2' | 'SUMMARY'; resume?: boolean }) => Promise<void>
  resumeCalibLineage: () => Promise<void>
  cancelCalibLineage: () => Promise<void>
  forceRerunCalib: (round: 'R1' | 'R2' | 'SUMMARY') => Promise<void>
  copyCalibSummary: () => Promise<void>
  openCalibSummaryFile: () => Promise<void>
  /** 发布总结（时间轴 / 标签 / 标题）：不依赖校准谱系，直接对源字幕生成。 */
  summary: SubtitleSummaryView | null
  summaryBusy: boolean
  summaryError: string
  runSummary: () => Promise<void>
  copySummary: () => Promise<void>
  openSummaryFile: () => Promise<void>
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
  calibPickIn: () => Promise<void>
  calibPickOut: () => Promise<void>
  runCalib: (overrides?: { src?: string; out?: string }) => Promise<void>
  calibAgain: () => Promise<void>
  calibCancel: () => Promise<void>
  calibResume: () => Promise<void>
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
  const [calibPrefs] = useState(() => {
    try {
      const raw = window.localStorage.getItem('vt.calib.options.v1')
      if (!raw) return null
      const parsed = JSON.parse(raw) as Record<string, unknown>
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  })
  const [calibMode, setCalibMode] = useState(() => (typeof calibPrefs?.mode === 'string' && calibPrefs.mode ? calibPrefs.mode : 'bi'))
  const [calibFixEn, setCalibFixEn] = useState(() => typeof calibPrefs?.fixEn === 'boolean' ? calibPrefs.fixEn : false)
  const [calibReport, setCalibReport] = useState(() => typeof calibPrefs?.report === 'boolean' ? calibPrefs.report : true)
  const [calibStatsOnly, setCalibStatsOnly] = useState(() => typeof calibPrefs?.statsOnly === 'boolean' ? calibPrefs.statsOnly : false)
  const [calibAgentMode, setCalibAgentMode] = useState(() => typeof calibPrefs?.agentMode === 'boolean' ? calibPrefs.agentMode : false)
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'vt.calib.options.v1',
        JSON.stringify({
          mode: calibMode,
          fixEn: calibFixEn,
          report: calibReport,
          statsOnly: calibStatsOnly,
          agentMode: calibAgentMode
        })
      )
    } catch {
      /* 忽略 storage 不可用 */
    }
  }, [calibMode, calibFixEn, calibReport, calibStatsOnly, calibAgentMode])
  const [calibJobId, setCalibJobId] = useState('')
  const [calibJobState, setCalibJobState] = useState<CalibJobState | 'idle'>('idle')
  const [calibProgress, setCalibProgress] = useState(0)
  const [lastCalib, setLastCalib] = useState<{ src: string; out: string } | null>(null)
  const calibJobRef = useRef<string | null>(null)
  const calibInputRef = useRef<{ src: string; out: string; roundNo?: number } | null>(null)

  // ---------- v3 W7：谱系徽章 / 轮次动作 / 内联总结 ----------
  const [calibLineage, setCalibLineage] = useState<CalibLineageView | null>(null)
  const [calibSummary, setCalibSummary] = useState<CalibSummaryView | null>(null)
  const [calibV3Error, setCalibV3Error] = useState('')
  const calibLineageIdRef = useRef<string | null>(null)

  const loadCalibSummary = useCallback(async (lineageId: string) => {
    const client = window.vt?.calibAgent
    if (!client) return
    const result = await client.summary(lineageId)
    if (result.ok && result.summary) setCalibSummary(result.summary)
  }, [])

  const refreshCalibLineage = useCallback(async () => {
    const client = window.vt?.calibAgent
    if (!client || !calibSrc) {
      setCalibLineage(null)
      setCalibSummary(null)
      return
    }
    const result = await client.resolve(calibSrc, calibMode)
    if (!result.ok || !result.lineage) {
      // flag 刚补丁生效时 Main 侧 TTL 自刷新可能尚未完成：重试一次再判定回退。
      await new Promise((resolve) => setTimeout(resolve, 700))
      const retry = await client.resolve(calibSrc, calibMode)
      if (!retry.ok || !retry.lineage) {
        setCalibLineage(null)
        setCalibSummary(null)
        setCalibV3Error(retry.error ?? '')
        return
      }
      setCalibV3Error('')
      setCalibLineage(retry.lineage)
      calibLineageIdRef.current = retry.lineage.lineageId
      return
    }
    setCalibV3Error('')
    setCalibLineage(result.lineage)
    calibLineageIdRef.current = result.lineage.lineageId
    if (result.lineage.rounds.some((round) => round.round === 'SUMMARY' && round.status === 'done')) {
      await loadCalibSummary(result.lineage.lineageId)
    }
  }, [calibSrc, calibMode, loadCalibSummary])

  useEffect(() => {
    void refreshCalibLineage()
  }, [refreshCalibLineage])

  useEffect(() => {
    if (!calibLineage?.driving) return
    const lineageId = calibLineage.lineageId
    const timer = setInterval(() => {
      void (async () => {
        const client = window.vt?.calibAgent
        if (!client) return
        const result = await client.lineageStatus(lineageId)
        if (!result.ok || !result.lineage) return
        setCalibLineage(result.lineage)
        if (!result.lineage.driving && result.lineage.rounds.some((round) => round.round === 'SUMMARY' && round.status === 'done')) {
          await loadCalibSummary(lineageId)
        }
      })()
    }, 1500)
    return () => clearInterval(timer)
  }, [calibLineage?.driving, calibLineage?.lineageId, loadCalibSummary])

  // v3 W8.4：空闲期 5s 复核谱系——灰度 flag 热切换（设置补丁 / env 撤除）后无需重启，
  // 面板即回退 v2 或恢复 v3；resolve 失败时 refreshCalibLineage 内部清空 v3 状态。
  useEffect(() => {
    if (!calibSrc || calibLineage?.driving) return
    const timer = setInterval(() => {
      void refreshCalibLineage()
    }, 5000)
    return () => clearInterval(timer)
  }, [calibSrc, calibLineage?.driving, refreshCalibLineage])

  const startCalibLineage = useCallback(
    async (opts?: { forced?: boolean; round?: 'R1' | 'R2' | 'SUMMARY'; resume?: boolean }) => {
      const client = window.vt?.calibAgent
      if (!client || !calibSrc) return
      const result = await client.lineage({ sourcePath: calibSrc, mode: calibMode, ...opts })
      if (result.ok && result.lineage) {
        setCalibV3Error('')
        setCalibLineage(result.lineage)
        calibLineageIdRef.current = result.lineage.lineageId
      } else {
        setCalibV3Error(result.error ?? '谱系启动失败')
      }
    },
    [calibSrc, calibMode]
  )

  const resumeCalibLineage = useCallback(async () => {
    const client = window.vt?.calibAgent
    const lineageId = calibLineageIdRef.current
    if (!client || !lineageId) return
    const result = await client.lineageResume(lineageId)
    if (result.ok && result.lineage) setCalibLineage(result.lineage)
    else setCalibV3Error(result.error ?? '续跑失败')
  }, [])

  const cancelCalibLineage = useCallback(async () => {
    const client = window.vt?.calibAgent
    const lineageId = calibLineageIdRef.current
    if (!client || !lineageId) return
    const result = await client.lineageCancel(lineageId)
    if (result.ok && result.lineage) setCalibLineage(result.lineage)
  }, [])

  const forceRerunCalib = useCallback(
    async (round: 'R1' | 'R2' | 'SUMMARY') => {
      if (!window.confirm(`强制重校 ${round} 将开新版本 run（旧产物保留）。继续？`)) return
      await startCalibLineage({ forced: true, round })
    },
    [startCalibLineage]
  )

  const copyCalibSummary = useCallback(async () => {
    if (!calibSummary) return
    const text = [
      calibSummary.title,
      `标签：${calibSummary.tags.join(' / ')}`,
      `简介：${calibSummary.synopsis}`,
      '章节：',
      ...calibSummary.chapters.map((chapter) => `- ${chapter.chapter_title}：${chapter.chapter_digest}`),
      '分段：',
      ...calibSummary.segments10.map((segment) => `- ${segment.label}（cue ${segment.startCue + 1}–${segment.endCue}）`)
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      setCalibV3Error('复制失败：窗口未聚焦或剪贴板不可用')
    }
  }, [calibSummary])

  const openCalibSummaryFile = useCallback(async () => {
    if (!calibSummary) return
    const shellClient = (window as unknown as { api?: { shellOpen?: (request: { path: string; reveal: boolean }) => Promise<unknown> } }).api
    await shellClient?.shellOpen?.({ path: calibSummary.path, reveal: true })
  }, [calibSummary])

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

  // ---------- 发布总结：10 段时间轴 / 10 个标签 / 中文标题 ----------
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

  const [summary, setSummary] = useState<SubtitleSummaryView | null>(null)
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [summaryError, setSummaryError] = useState('')

  const runSummary = useCallback(async () => {
    const src = calibSrc.trim()
    if (!src) {
      setSummaryError('请先选择 .srt 字幕文件')
      pushLog('calib', '总结：请先选择 .srt 字幕文件', 'warn')
      return
    }
    setSummaryBusy(true)
    setSummaryError('')
    const name = src.split(/[\\/]/).pop() || src
    pushLog('calib', `===== 开始生成发布总结：${name} =====`, 'info')
    const result = await runSummaryRequest(api, src)
    setSummaryBusy(false)
    if (!result.ok || !result.summary) {
      const message = result.error ?? '生成总结失败'
      setSummaryError(message)
      pushLog('calib', '[总结失败] ' + message, 'err')
      return
    }
    setSummary(result.summary)
    pushLog('calib', `[总结] 已生成：${result.summary.path}`, 'ok')
    if (result.summary.warnings.length) {
      pushLog('calib', '[总结提示] ' + result.summary.warnings.join('；'), 'warn')
    }
  }, [api, calibSrc, pushLog])

  const copySummary = useCallback(async () => {
    if (!summary) return
    const text = [
      `标题：${summary.title}`,
      `标签：${summary.tags.join(' / ')}`,
      '时间轴：',
      ...summary.chapters.map((chapter) => `${chapter.start}  ${chapter.label}`)
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      pushLog('calib', '[总结] 已复制到剪贴板', 'ok')
    } catch {
      pushLog('calib', '[总结] 复制失败：窗口未聚焦或剪贴板不可用', 'warn')
    }
  }, [pushLog, summary])

  const openSummaryFile = useCallback(async () => {
    if (!summary) return
    try {
      // 与校准总结卡同口径：shell:open 归 library 平面，SubtitleApi 类型里没有，走壳层注入。
      const shellClient = (window as unknown as { api?: { shellOpen?: (request: { path: string; reveal: boolean }) => Promise<unknown> } }).api
      await shellClient?.shellOpen?.({ path: summary.path, reveal: true })
    } catch (error) {
      pushLog('calib', '[总结] 打开文件失败：' + (error as Error).message, 'err')
    }
  }, [pushLog, summary])

  // 换源字幕即作废旧总结：旧时间轴贴到新片子上就是错物料。
  useEffect(() => {
    setSummary(null)
    setSummaryError('')
  }, [calibSrc])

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
      } else {
        setCalibStage(payload.label)
      }
    })
    return () => {
      offLog()
      offProgress()
    }
  }, [events, pushLog])

  // CalibAgent 事件：只接受当前作业，完成/失败/取消时收口 busy。
  // 渲染进程崩溃重载后，先向主进程查询进行中的校准作业并恢复界面状态。
  useEffect(() => {
    const client = window.vt?.calibAgent
    if (!client) return
    let alive = true
    const nonTerminalEvents = new Set([
      'job.started',
      'stage',
      'step',
      'propose',
      'reasoning',
      'commit',
      'validation',
      'consistency',
      'resumed'
    ])
    void client
      .status()
      .then((result) => {
        if (!alive || !result.ok || !Array.isArray(result.jobs)) return
        if (calibJobRef.current) return
        const active = result.jobs
          .filter((job) => job.state === 'queued' || job.state === 'running' || job.state === 'cancelling')
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
        // 失败作业也接管：保留 jobId，面板才能显示“从检查点继续”并从同一作业续跑。
        const failed = active
          ? undefined
          : result.jobs
              .filter((job) => job.state === 'failed')
              .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
        const picked = active ?? failed
        if (!picked) return
        calibJobRef.current = picked.jobId
        calibInputRef.current = {
          src: picked.sourcePath || '',
          out: picked.outputPath || '',
          roundNo: picked.roundNo
        }
        setCalibAgentMode(true)
        setCalibJobId(picked.jobId)
        setCalibJobState(picked.state)
        setCalibStage(picked.stage || (active ? '后台校准进行中' : '上次校准失败，可从检查点继续'))
        const pct =
          picked.chunks > 0
            ? Math.min(95, Math.max(10, Math.round((picked.commits / picked.chunks) * 95)))
            : 10
        setCalibProgress(pct)
        if (picked.sourcePath) setCalibSrc((current) => current || picked.sourcePath)
        if (picked.outputPath) setCalibOut((current) => current || picked.outputPath || '')
        if (picked.mode) setCalibMode((current) => current || picked.mode)
        setBusy((previous) => ({ ...previous, calib: Boolean(active) }))
        pushLog(
          'calib',
          active
            ? `[恢复] 已接管后台进行中的校准任务：${active.jobId}`
            : `[恢复] 已接管上次失败的校准任务：${picked.jobId}（可从检查点继续）`,
          'info'
        )
      })
      .catch(() => {
        // 静默忽略恢复查询失败，不影响手动发起新任务。
      })
    const offEvent = client.onEvent((event: CalibAgentEvent) => {
      if (!calibJobRef.current && event.jobId && nonTerminalEvents.has(event.type)) {
        calibJobRef.current = event.jobId
        setCalibAgentMode(true)
        setCalibJobId(event.jobId)
        setCalibJobState('running')
        setBusy((previous) => ({ ...previous, calib: true }))
        pushLog('calib', `[恢复] 已从事件流接管后台校准任务：${event.jobId}`, 'info')
      }
      if (event.jobId !== calibJobRef.current) return
      if (event.type === 'stage') {
        const stage = event.state || '处理中'
        const data = (event.data ?? {}) as { phase?: string; ok?: boolean; added?: number; skipped?: number; conflicts?: number; error?: string }
        if (stage === 'SCRIPT_SYNC' && data.phase === 'scriptSyncDone') {
          pushLog(
            'calib',
            data.ok
              ? `[脚本回灌] 新增 ${data.added ?? 0} 条 · 跳过 ${data.skipped ?? 0} 条 · 冲突 ${data.conflicts ?? 0} 条`
              : `[脚本回灌] 失败：${data.error ?? '未知错误'}`,
            data.ok ? 'info' : 'warn'
          )
          return
        }
        setCalibStage(stage)
        pushLog('calib', `[阶段] ${stage}`, 'dim')
        return
      }
      if (event.type === 'reasoning') {
        const data = (event.data ?? {}) as { text?: string; thinking?: boolean; fallback?: boolean }
        if (data.fallback) {
          pushLog('calib', '[思考] 端点不接受思考参数（enable_thinking），本次已退回普通调用', 'warn')
          return
        }
        const text = String(data.text || '').trim()
        if (!text) return
        // 思考链可能很长：日志按行压缩，最多 6 行 / 600 字，避免刷掉阶段日志。
        const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
        const preview = lines.slice(0, 6).join(' / ').slice(0, 600)
        const more = lines.length > 6 || text.length > 600 ? ' …' : ''
        pushLog('calib', `[思考] ${preview}${more}`, 'dim')
        return
      }
      if (event.type === 'step') {
        const step = event.state || ''
        if (step === 'plan.cache') {
          const data = (event.data ?? {}) as {
            action?: string
            prefixTokens?: number
            dynamicReserve?: number
            cues?: number
            chunks?: number
          }
          const tokens = typeof data.prefixTokens === 'number' ? `前缀 ${data.prefixTokens} tokens` : ''
          const reserve = typeof data.dynamicReserve === 'number' ? ` · 预留 ${data.dynamicReserve}` : ''
          const scope =
            typeof data.cues === 'number' || typeof data.chunks === 'number'
              ? ` · ${data.cues ?? 0} 条 / ${data.chunks ?? 0} 块`
              : ''
          const detail = [tokens, reserve, scope].join('')
          pushLog('calib', `[缓存] ${data.action || 'init'}${detail ? ` · ${detail.replace(/^ · /, '')}` : ''}`, 'dim')
          return
        }
        if (step === 'chunk.propose.started') {
          const data = (event.data ?? {}) as { window?: { start?: number; size?: number }; worker?: number }
          const worker = typeof data.worker === 'number' ? `worker ${data.worker}` : ''
          const win =
            data.window && typeof data.window.start === 'number' && typeof data.window.size === 'number'
              ? `窗口 ${data.window.start + 1}–${data.window.start + data.window.size}`
              : ''
          const meta = [worker, win].filter(Boolean).join('，')
          pushLog('calib', `[提议] ${event.chunkId || ''} 开始${meta ? `（${meta}）` : ''}`, 'dim')
          return
        }
        if (step === 'chunk.propose.finished') {
          const data = (event.data ?? {}) as {
            ok?: boolean
            changes?: number
            error?: string
            cacheHit?: boolean
            fastPath?: boolean
            budgetSkipped?: boolean
          }
          if (data.fastPath) {
            pushLog('calib', `[提议] ${event.chunkId || ''} 快路径跳过（0 改动）`, 'dim')
            return
          }
          if (data.budgetSkipped) {
            pushLog('calib', `[提议] ${event.chunkId || ''} 预算耗尽跳过`, 'warn')
            return
          }
          if (data.ok) {
            const hit = data.cacheHit ? ' · 命中缓存' : ''
            pushLog('calib', `[提议] ${event.chunkId || ''} 完成（改动 ${data.changes ?? 0} 条${hit}）`, 'info')
            return
          }
          pushLog('calib', `[提议] ${event.chunkId || ''} 失败：${data.error ?? '未知错误'}`, 'warn')
          return
        }
        return
      }
      if (event.type === 'propose') {
        const data = (event.data ?? {}) as {
          proposed?: number
          model?: string
          termHits?: number
          evidence?: { candidates?: number; kbHits?: number; webHits?: number; unresolved?: number } | null
        }
        const model = data.model ? `模型 ${data.model}` : '模型调用'
        const kb = data.termHits ? `术语库命中 ${data.termHits} 条` : '术语库 0 命中'
        const ev = data.evidence
          ? ` · 证据 ${data.evidence.candidates ?? 0} 词（库 ${data.evidence.kbHits ?? 0}/网 ${data.evidence.webHits ?? 0}/悬空 ${data.evidence.unresolved ?? 0}）`
          : ''
        pushLog('calib', `[提议] ${event.chunkId || ''} · ${model} · ${kb}${ev} · 改动 ${data.proposed ?? 0} 条`, 'info')
        return
      }
      if (event.type === 'commit') {
        setCalibProgress((previous) => Math.min(95, Math.max(previous + 5, 10)))
        pushLog('calib', `[提交] ${event.chunkId || '已完成一块'}`, 'info')
        return
      }
      if (event.type === 'validation') {
        pushLog('calib', `[校验] ${event.chunkId || '通过'}`, 'dim')
        return
      }
      if (event.type === 'consistency') {
        const data = (event.data ?? {}) as {
          phase?: string
          findings?: number
          repairedChunks?: number
          repairedCues?: number
          unresolved?: number
          skipped?: string
        }
        if (data.skipped) {
          pushLog('calib', `[一致性] 跳过：${data.skipped}`, 'dim')
          return
        }
        if (data.phase === 'commit') {
          pushLog('calib', `[一致性] 修补提交 ${event.chunkId || ''}`, 'info')
          return
        }
        if (data.phase === 'validate') return
        if (data.phase === 'propose') return
        const unresolved = data.unresolved ? ` · 仍存 ${data.unresolved} 处` : ''
        if (data.phase === 'audit') {
          const terms = (data as { termsFindings?: number }).termsFindings ?? 0
          const omission = (data as { omissionFindings?: number }).omissionFindings ?? 0
          pushLog(
            'calib',
            `[审计] 名词残留 ${terms} 处 · 疑似漏译 ${omission} 处 · 修补 ${data.repairedChunks ?? 0} 块 / ${data.repairedCues ?? 0} 条${unresolved}`,
            data.unresolved ? 'warn' : 'info'
          )
          return
        }
        pushLog('calib', `[一致性] 发现问题 ${data.findings ?? 0} 处 · 修补 ${data.repairedChunks ?? 0} 块 / ${data.repairedCues ?? 0} 条${unresolved}`, data.unresolved ? 'warn' : 'info')
        return
      }
      if (event.type === 'job.done') {
        const report = (event.data?.report ?? {}) as {
          outputPath?: string
          changedCues?: number
          cueCount?: number
          coverage?: { checkedChunks?: number; totalChunks?: number; checkedCues?: number; totalCues?: number }
          audit?: { termsFindings?: number; omissionFindings?: number; unresolved?: number }
        }
        if (report.coverage) {
          const coverage = report.coverage
          // 轮次以作业自证为准：输入是原始源就是一校，[二校] 不能写死。
          const roundLabel = (calibInputRef.current?.roundNo ?? 1) >= 2 ? '二校' : '一校'
          pushLog(
            'calib',
            `[${roundLabel}] 全片 ${coverage.checkedChunks ?? 0}/${coverage.totalChunks ?? 0} 块 · ${coverage.checkedCues ?? 0}/${coverage.totalCues ?? 0} cue 已逐句核查`
          )
        }
        if (report.audit && ((report.audit.termsFindings ?? 0) > 0 || (report.audit.omissionFindings ?? 0) > 0)) {
          pushLog(
            'calib',
            `[审计] 名词残留 ${report.audit.termsFindings ?? 0} · 疑似漏译 ${report.audit.omissionFindings ?? 0} · 未决 ${report.audit.unresolved ?? 0}`,
            report.audit.unresolved ? 'warn' : 'info'
          )
        }
        const input = calibInputRef.current
        const out = typeof report.outputPath === 'string' ? report.outputPath : input?.out || ''
        if (input?.src) setLastCalib({ src: input.src, out })
        setCalibJobState('done')
        setCalibProgress(100)
        setCalibStage(`校准完成：改动 ${report.changedCues ?? 0} 处 / ${report.cueCount ?? 0} 条`)
        setBusy((previous) => ({ ...previous, calib: false }))
        pushLog('calib', `[完成] ${out || '输出已生成'}`, 'ok')
        // 校准完直接把产物载入字幕表：否则界面仍显示源字幕，看起来像「什么都没变」。
        if (out) {
          void readSubtitlePath(api, out)
            .then((result) => {
              if (!result?.ok) {
                pushLog('calib', `[载入失败] ${result?.error || out}`, 'warn')
                return
              }
              applyTranslateFile(result)
              pushLog('calib', `[载入] 已载入校准产物：${out}`, 'ok')
            })
            .catch((error: unknown) => {
              pushLog('calib', `[载入失败] ${error instanceof Error ? error.message : String(error)}`, 'warn')
            })
        }
        return
      }
      if (event.type === 'job.failed') {
        const message = String(event.data?.error || '作业失败')
        setCalibJobState('failed')
        setCalibProgress(0)
        setCalibStage('失败：' + message)
        setBusy((previous) => ({ ...previous, calib: false }))
        pushLog('calib', '[错误] ' + message, 'err')
        return
      }
      if (event.type === 'job.cancelled') {
        setCalibJobState('cancelled')
        setCalibStage('已取消')
        setBusy((previous) => ({ ...previous, calib: false }))
        pushLog('calib', '[取消] 作业已停止；可从检查点恢复。', 'warn')
      }
    })
    return () => {
      alive = false
      offEvent()
    }
  }, [pushLog])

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
      setCalibStage('已选择：' + (first.split(/[\\/]/).pop() || first))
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

  const runCalib = async (overrides?: { src?: string; out?: string }): Promise<void> => {
    const src = overrides?.src ?? calibSrc.trim()
    const out = overrides?.out ?? calibOut.trim()
    if (!src) {
      pushLog('calib', '请先选择 .srt 字幕文件', 'warn')
      return
    }

    // AI Agent 模式：走 CalibAgent 托管工作流；否则走机械校准 calibRun 通道。
    if (!calibAgentMode) {
      setBusy((previous) => ({ ...previous, calib: true }))
      setCalibJobState('queued')
      setCalibProgress(5)
      setCalibStage('机械校准中…')
      pushLog('calib', `===== 开始机械校准（模式 ${calibMode}）=====`, 'info')
      try {
        const result = await runCalibRequest(api, {
          src,
          ...(out ? { out } : {}),
          mode: calibMode as CalibMode,
          fixEn: calibFixEn,
          report: calibReport,
          statsOnly: calibStatsOnly,
          ai: false
        })
        if (!result.ok) {
          throw new Error(result.error || '校准失败')
        }
        const produced = result.out || out
        if (produced) setLastCalib({ src, out: produced })
        setCalibJobState('done')
        setCalibProgress(100)
        setCalibStage(
          result.statsOnly
            ? `仅统计完成：命中 ${Object.values(result.hits || {}).reduce((a, b) => a + b, 0)} 处`
            : `校准完成：改动 ${result.changes ?? 0} 处`
        )
        pushLog('calib', `[完成] ${produced || '输出已生成'}`, 'ok')
      } catch (error) {
        setCalibJobState('failed')
        setCalibProgress(0)
        setCalibStage('失败')
        pushLog('calib', '[错误] ' + (error as Error).message, 'err')
      } finally {
        setBusy((previous) => ({ ...previous, calib: false }))
      }
      return
    }

    const client = window.vt?.calibAgent
    if (!client) {
      setCalibStage('失败：宿主未提供 CalibAgent')
      pushLog('calib', '[错误] 宿主未提供 window.vt.calibAgent；本次未执行。', 'err')
      return
    }

    setBusy((previous) => ({ ...previous, calib: true }))
    setCalibJobState('queued')
    setCalibProgress(5)
    setCalibStage('提交作业…')
    pushLog('calib', `===== 开始校准（CalibAgent / 模式 ${calibMode}）=====`, 'info')

    try {
      const result = await client.start({
        sourcePath: src,
        mode: calibMode,
        ...(out ? { outPath: out } : {})
      })
      if (!result.ok || !result.job) {
        throw new Error(result.error || 'CalibAgent 未返回作业')
      }
      calibJobRef.current = result.job.jobId
      calibInputRef.current = {
        src,
        out: result.job.outputPath || out,
        roundNo: result.job.roundNo ?? 1
      }
      setCalibJobId(result.job.jobId)
      setCalibJobState(result.job.state)
      setCalibStage(result.job.stage || '已提交')
      setCalibProgress(result.job.state === 'done' ? 100 : 10)
      pushLog('calib', `[作业] ${result.job.jobId}`, 'dim')
      if ((result.job.roundNo ?? 1) > 1) {
        pushLog(
          'calib',
          `[轮次] 第 ${result.job.roundNo} 轮（二校）：输入已是校准产物，从它起步复查残留，不重跑一校`,
          'info'
        )
      }
      if (result.job.outputPath) pushLog('calib', `[输出] ${result.job.outputPath}`, 'dim')
    } catch (error) {
      setCalibJobState('failed')
      setCalibProgress(0)
      setCalibStage('失败')
      setBusy((previous) => ({ ...previous, calib: false }))
      pushLog('calib', '[错误] ' + (error as Error).message, 'err')
    }
  }

  /** 打开输出所在目录：优先成品路径，其次输出框 / 输入框；复用 shell:open 定位。 */
  const openCalibOutputDir = async (): Promise<void> => {
    const target = (lastCalib?.out || calibOut.trim() || calibSrc.trim()).replace(/[\\/]\s*$/, '')
    if (!target) {
      pushLog('calib', '还没有可打开的输出目录', 'warn')
      return
    }
    const dir = target.replace(/[\\/][^\\/]*$/, '')
    const shellClient = window.vt as unknown as { shellOpen?: (request: { path: string; reveal: boolean }) => Promise<unknown> }
    if (typeof shellClient?.shellOpen !== 'function') {
      pushLog('calib', '宿主未提供 shell:open 通道；无法打开目录。', 'err')
      return
    }
    try {
      // reveal=false 才是「打开这个目录」；reveal=true 会在上一级里选中它。
      await shellClient.shellOpen({ path: dir, reveal: false })
      pushLog('calib', `[目录] ${dir}`, 'dim')
    } catch (error) {
      pushLog('calib', '[错误] 打开目录失败：' + (error as Error).message, 'err')
    }
  }

  const calibCancel = async (): Promise<void> => {
    const client = window.vt?.calibAgent
    const jobId = calibJobRef.current
    if (!client || !jobId) {
      pushLog('calib', '当前没有可取消的校准作业', 'warn')
      return
    }
    try {
      const result = await client.cancel(jobId)
      if (!result.ok) throw new Error(result.error || '取消失败')
      if (result.job) setCalibJobState(result.job.state)
      setCalibStage('取消中…')
      pushLog('calib', '[取消] 已请求停止，等待工作流在下一个状态边界退出。', 'warn')
    } catch (error) {
      pushLog('calib', '[错误] ' + (error as Error).message, 'err')
    }
  }

  const calibResume = async (): Promise<void> => {
    const client = window.vt?.calibAgent
    const jobId = calibJobRef.current
    if (!client || !jobId) {
      pushLog('calib', '当前没有可恢复的校准作业', 'warn')
      return
    }
    setBusy((previous) => ({ ...previous, calib: true }))
    setCalibProgress(5)
    setCalibStage('恢复作业…')
    try {
      const result = await client.resume(jobId)
      if (!result.ok) throw new Error(result.error || '恢复失败')
      if (result.job) {
        setCalibJobState(result.job.state)
        setCalibStage(result.job.stage || '恢复中')
      }
      pushLog('calib', '[恢复] 从最近检查点继续。', 'info')
    } catch (error) {
      setBusy((previous) => ({ ...previous, calib: false }))
      pushLog('calib', '[错误] ' + (error as Error).message, 'err')
    }
  }

  const calibAgain = async (): Promise<void> => {
    if (!lastCalib) {
      pushLog('calib', '请先完成一次校准，再进行二次校准。', 'warn')
      return
    }
    // 二校 = 从一校产物起步：不回到原始源重跑一校（那会把已采纳的改动整段重做），
    // 也不覆盖一校稿本身；主进程按产物后缀判定轮次并落到 <根名>.calib2.srt。
    pushLog('calib', `[二校] 起点：${lastCalib.out}`, 'info')
    await runCalib({ src: lastCalib.out })
  }

  const refreshCalib = (): void => {
    const client = window.vt?.calibAgent
    const jobId = calibJobRef.current
    if (!client || !jobId) {
      setCalibStage('已就绪')
      pushLog('calib', '已刷新校准面板', 'dim')
      return
    }
    void client
      .status(jobId)
      .then((result) => {
        if (!result.ok || !result.job) return
        setCalibJobState(result.job.state)
        setCalibStage(result.job.stage || '已就绪')
        if (result.job.state === 'done') {
          setCalibProgress(100)
          if (result.job.outputPath) {
            setLastCalib({ src: result.job.sourcePath, out: result.job.outputPath })
          }
        }
      })
      .catch((error: unknown) => {
        pushLog('calib', '[错误] ' + (error as Error).message, 'err')
      })
    pushLog('calib', '已查询校准作业状态', 'dim')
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
    calibJobId,
    calibJobState,
    calibProgress,
    canResumeCalib: calibJobState === 'cancelled' || calibJobState === 'failed',
    hasCalibOutput: Boolean(lastCalib),
    calibFixEn,
    setCalibFixEn,
    calibReport,
    setCalibReport,
    calibStatsOnly,
    setCalibStatsOnly,
    calibAgentMode,
    setCalibAgentMode,
    openCalibOutputDir,
    calibLineage,
    calibSummary,
    calibV3Error,
    startCalibLineage,
    resumeCalibLineage,
    cancelCalibLineage,
    forceRerunCalib,
    copyCalibSummary,
    openCalibSummaryFile,
    summary,
    summaryBusy,
    summaryError,
    runSummary,
    copySummary,
    openSummaryFile,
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
    calibPickIn,
    calibPickOut,
    runCalib,
    calibAgain,
    calibCancel,
    calibResume,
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

