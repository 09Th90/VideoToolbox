
/**
 * 实时字幕工作区状态机（Round9 C-3）。
 *
 * 纪律：
 *   - 不出现 window.* / Node / Electron；所有宿主调用经 ./live-api；
 *   - 首拉 live.status 拿全量快照；live:state 差分按 seq 合并，乱序 / 过期帧丢弃；
 *   - live:cues 按 seq 幂等 upsert，终版不被 interim 覆盖，超出 300 条丢弃最旧；
 *   - 每次 op 响应带回的全量 status 覆盖合并态；
 *   - 页面卸载 / 切页不 quit（quit 收口归应用退出，不暴露页面按钮）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SubtitleApi } from '../../../../shared/contracts/ipc-api'
import type {
  LiveCommandAction,
  LiveConfigSnapshot,
  LiveCue,
  LiveCuesEvent,
  LiveDepsComponentKind,
  LiveDepsProgress,
  LiveDepsStatus,
  LiveErrorCode,
  LiveLogEvent,
  LiveOpResult,
  LiveSourceKind,
  LiveStateEvent,
  LiveStatus,
  OverlayState
} from '../../../../shared/contracts/live'
import type { FeatureConfigApi, FeatureEventsApi, FeatureShellContext } from '../../app/feature-types'
import type { LogTone } from '../../ui/primitives'
import { nowClock } from '../../lib/format'
import { createLiveApi } from './live-api'
import type { LiveApiBoundary } from './live-api'
import type {
  DeviceNote,
  LiveConnStatus,
  LiveDeviceEntry,
  LiveLogLine,
  LiveNotice
} from './live-types'
import { CUE_LIMIT, LOG_BUFFER_LIMIT, errorCopy, logTone } from './live-types'

interface WorkspaceDeps {
  api: SubtitleApi
  config: FeatureConfigApi
  events: FeatureEventsApi
  shell?: FeatureShellContext | null
}

/** 视为 daemon 不可用、需要落到失败态的错误码。 */
const FATAL_CODES: ReadonlySet<LiveErrorCode> = new Set([
  'backend-unavailable',
  'engine-error',
  'timeout',
  'internal'
])

function isStatus(value: unknown): value is LiveStatus {
  if (!value || typeof value !== 'object') return false
  const candidate = value as LiveStatus
  return typeof candidate.running === 'boolean' && candidate.stats !== undefined
}

/** 从 op 结果中取全量快照：status op 的 result 本身即快照，其余变体挂在 status 字段。 */
function extractStatus(result: LiveOpResult): LiveStatus | undefined {
  if (isStatus(result)) return result
  const nested = (result as { status?: LiveStatus }).status
  return isStatus(nested) ? nested : undefined
}

function extractConfig(result: LiveOpResult): LiveConfigSnapshot | undefined {
  const candidate = result as { config?: LiveConfigSnapshot }
  return candidate.config
}

function extractDeps(result: LiveOpResult): LiveDepsStatus | undefined {
  const candidate = result as { deps?: LiveDepsStatus }
  return candidate.deps
}

const OP_TITLE: Record<string, string> = {
  start: '开始',
  stop: '停止',
  status: '状态刷新',
  config: '配置回读',
  calib: '校准模式',
  voiceprint: '声纹设置',
  devices: '设备刷新',
  deps: '组件补装',
  mode: '后端模式',
  model: '本地模型'
}

export interface LiveWorkspace {
  conn: LiveConnStatus
  connReason: string | null
  status: LiveStatus | null
  cues: LiveCue[]
  logs: LiveLogLine[]
  overlay: OverlayState | null
  devices: LiveDeviceEntry[]
  deviceNote: DeviceNote
  sourceKind: LiveSourceKind
  device: string
  wavPath: string
  calibMode: string
  srtEnabled: boolean
  /** 已有声纹模板（只读列表；目标由本页选择）。 */
  voiceprintTemplates: string[]
  voiceprintEnabled: boolean
  voiceprintName: string
  voiceprintBusy: boolean
  backendMode: 'local' | 'cloud'
  localModel: string
  localModelOptions: string[]
  localModelHint: string
  deps: LiveDepsStatus | null
  depsProgress: LiveDepsProgress | null
  installing: LiveDepsComponentKind | null
  busyOp: string | null
  notice: LiveNotice | null
  streamAvailable: boolean
  overlayAvailable: boolean
  running: boolean
  srtPath: string
  textDir: string
  dismissNotice: () => void
  refresh: () => Promise<void>
  start: () => Promise<void>
  stop: () => Promise<void>
  refreshDevices: () => Promise<void>
  selectSource: (kind: LiveSourceKind) => void
  selectDevice: (name: string) => void
  browseWav: () => Promise<void>
  setWavPath: (path: string) => void
  selectCalib: (mode: string) => void
  /** 写声纹开关/目标；运行中由页面禁用，停止态写入下次启动生效。 */
  selectVoiceprint: (enabled: boolean, name: string) => Promise<void>
  /** 重新读已有声纹模板（录入新声纹后手动刷新）。 */
  refreshVoiceprints: () => Promise<void>
  selectBackendMode: (mode: 'local' | 'cloud') => Promise<void>
  selectLocalModel: (model: string) => Promise<void>
  installDeps: (component: LiveDepsComponentKind) => Promise<boolean>
  toggleOverlay: () => void
  /** 悬浮窗字号 ±2。 */
  overlayFontStep: (delta: number) => void
  /** 悬浮窗宽度 ±80px（居中扩缩）。 */
  overlayWidthStep: (delta: number) => void
  /** 关闭鼠标穿透（穿透态下悬浮窗点不到，页面是唯一出口）。 */
  overlayDisableClickThrough: () => void
  clearCues: () => void
  clearLogs: () => void
  openOutDir: () => Promise<void>
}

export function useLiveWorkspace({ api, events }: WorkspaceDeps): LiveWorkspace {
  const liveApi = useMemo<LiveApiBoundary>(() => createLiveApi(api), [api])

  const [conn, setConn] = useState<LiveConnStatus>('idle')
  const [connReason, setConnReason] = useState<string | null>(null)
  const [status, setStatus] = useState<LiveStatus | null>(null)
  const [cues, setCues] = useState<LiveCue[]>([])
  const [logs, setLogs] = useState<LiveLogLine[]>([])
  const [overlay, setOverlay] = useState<OverlayState | null>(null)
  const [devices, setDevices] = useState<LiveDeviceEntry[]>([])
  const [deviceNote, setDeviceNote] = useState<DeviceNote>('empty')
  const [sourceKind, setSourceKind] = useState<LiveSourceKind>('loopback')
  const [device, setDevice] = useState('')
  const [wavPath, setWavPath] = useState('')
  const [calibMode, setCalibMode] = useState('bi')
  const [srtEnabled, setSrtEnabled] = useState(true)
  const [voiceprintTemplates, setVoiceprintTemplates] = useState<string[]>([])
  const [voiceprintEnabled, setVoiceprintEnabled] = useState(false)
  const [voiceprintName, setVoiceprintName] = useState('')
  const [voiceprintBusy, setVoiceprintBusy] = useState(false)
  const [backendMode, setBackendModeState] = useState<'local' | 'cloud'>('local')
  const [localModel, setLocalModel] = useState('')
  const [deps, setDeps] = useState<LiveDepsStatus | null>(null)
  const [depsProgress, setDepsProgress] = useState<LiveDepsProgress | null>(null)
  const [installing, setInstalling] = useState<LiveDepsComponentKind | null>(null)
  const [textDir, setTextDir] = useState('')
  const [busyOp, setBusyOp] = useState<string | null>(null)
  const [notice, setNotice] = useState<LiveNotice | null>(null)

  const connRef = useRef<LiveConnStatus>('idle')
  const statusRef = useRef<LiveStatus | null>(null)
  const lastStateSeqRef = useRef(0)
  const lastCuesSeqRef = useRef(0)
  const configLoadedRef = useRef(false)
  connRef.current = conn

  const applyStatus = useCallback((full: LiveStatus) => {
    statusRef.current = full
    setStatus(full)
    if (full.deps) setDeps(full.deps)
    const mode = full.stats.router.mode
    if (mode === 'local' || mode === 'cloud') setBackendModeState(mode)
  }, [])

  const pushLog = useCallback((tone: LogTone, text: string) => {
    if (!text || !text.trim()) return
    setLogs((previous) => {
      const next = [...previous, { time: nowClock(), text, tone }]
      return next.length > LOG_BUFFER_LIMIT ? next.slice(next.length - LOG_BUFFER_LIMIT) : next
    })
  }, [])

  const showNotice = useCallback(
    (next: LiveNotice) => {
      setNotice(next)
      events.emit('live:notice', next)
    },
    [events]
  )

  const dismissNotice = useCallback(() => setNotice(null), [])

  // 页内提示 4.2 秒后自动消失；新提示会重置计时。
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4200)
    return () => window.clearTimeout(timer)
  }, [notice])

  /** 读已有声纹库；只回填模板列表，不自动启用、不改任何当前字幕。 */
  const refreshVoiceprints = useCallback(async () => {
    const result = await liveApi.voiceprintStatus()
    if (!result.ok || !result.status) {
      if (result.error) pushLog('warn', `声纹库不可用：${result.error}`)
      return
    }
    const names = result.status.templates ?? []
    setVoiceprintTemplates(names)
  }, [liveApi, pushLog])

  /** 回读配置快照，回填音源 / 设备 / WAV / 校准模式 / SRT 开关（只读回填，不写回）。 */
  const backfillConfig = useCallback(async () => {
    if (configLoadedRef.current) return
    const result = await liveApi.command({ op: 'live.config.get' })
    if (!result.ok) return
    const snapshot = extractConfig(result.result)
    if (!snapshot) return
    configLoadedRef.current = true
    setSourceKind(snapshot.source.type)
    setDevice(snapshot.source.device)
    setWavPath(snapshot.source.wav)
    setCalibMode(snapshot.calib.mode)
    setSrtEnabled(snapshot.srt.enabled)
    const vp = snapshot.voiceprint
    if (vp) {
      setVoiceprintEnabled(Boolean(vp.enabled))
      setVoiceprintName(String(vp.name || ''))
    }
    setBackendModeState(snapshot.backend.mode === 'cloud' ? 'cloud' : 'local')
    if (snapshot.backend.local_model) setLocalModel(snapshot.backend.local_model)
    setTextDir(snapshot.sinks.text_dir)
  }, [liveApi])

  const refresh = useCallback(async () => {
    setConn('starting')
    setConnReason(null)
    const result = await liveApi.command({ op: 'live.status' })
    if (!result.ok) {
      const copy = errorCopy(result.error.code, result.error.message)
      setConn('failed')
      setConnReason(copy)
      pushLog('err', `状态拉取失败：${copy}`)
      return
    }
    const full = extractStatus(result.result)
    if (full) {
      applyStatus(full)
      lastStateSeqRef.current = 0
    }
    setConn('ready')
    void backfillConfig()
    void refreshVoiceprints()
  }, [liveApi, applyStatus, pushLog, backfillConfig, refreshVoiceprints])

  // 订阅三平面 + 悬浮窗平面；首拉全量。卸载只退订，不 quit。
  useEffect(() => {
    const offState = liveApi.onState((event: LiveStateEvent) => {
      if (event.seq <= lastStateSeqRef.current) return // 乱序 / 过期帧丢弃
      lastStateSeqRef.current = event.seq
      applyStatus(event.status)
    })
    const offCues = liveApi.onCues((event: LiveCuesEvent) => {
      if (event.seq <= lastCuesSeqRef.current) return // 乱序 / 过期帧丢弃
      lastCuesSeqRef.current = event.seq
      setCues((previous) => {
        const bySeq = new Map(previous.map((cue) => [cue.seq, cue]))
        for (const cue of event.cues) {
          const existing = bySeq.get(cue.seq)
          // 终版不被同 seq 的 interim 临时稿覆盖。
          if (existing && !existing.interim && cue.interim) continue
          bySeq.set(cue.seq, cue)
        }
        const sorted = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
        return sorted.length > CUE_LIMIT ? sorted.slice(sorted.length - CUE_LIMIT) : sorted
      })
    })
    const offLog = liveApi.onLog((event: LiveLogEvent) => {
      if (event.progress) setDepsProgress(event.progress)
      pushLog(logTone(event.level), event.message)
    })
    const offOverlay = liveApi.overlayOnState((state: OverlayState) => setOverlay(state))
    const initialOverlay = liveApi.overlayGetState()
    if (initialOverlay) setOverlay(initialOverlay)
    void refresh()
    return () => {
      offState()
      offCues()
      offLog()
      offOverlay()
    }
  }, [liveApi, refresh, applyStatus, pushLog])

  /** 统一 op 封装：失败如实落提示 / 失败态；成功后以响应全量快照覆盖合并态。 */
  const run = useCallback(
    async (op: string, action: LiveCommandAction): Promise<boolean> => {
      setBusyOp(op)
      try {
        const result = await liveApi.command(action)
        if (!result.ok) {
          const copy = errorCopy(result.error.code, result.error.message)
          pushLog('err', `[${OP_TITLE[op] ?? op}] ${copy}`)
          showNotice({
            title: `${OP_TITLE[op] ?? op}失败`,
            message: copy,
            kind: 'error'
          })
          if (FATAL_CODES.has(result.error.code)) {
            setConn('failed')
            setConnReason(copy)
          }
          return false
        }
        const full = extractStatus(result.result)
        if (full) {
          applyStatus(full)
          lastStateSeqRef.current = 0
        }
        return true
      } finally {
        setBusyOp(null)
      }
    },
    [liveApi, applyStatus, pushLog, showNotice]
  )

  const start = useCallback(async () => {
    if (voiceprintEnabled && !voiceprintName.trim()) {
      pushLog('warn', '声纹过滤已开启，但未选择目标声纹。')
      showNotice({
        title: '未选择目标声纹',
        message: '请选择已有声纹模板，或先到「语音转录 → 主播声纹」录入。',
        kind: 'warning'
      })
      return
    }
    if (voiceprintEnabled && status && !status.stats.voiceprint) {
      pushLog('warn', '当前实时字幕 daemon 不支持声纹过滤。')
      showNotice({
        title: '声纹不可用',
        message: '当前运行的是旧版实时字幕 daemon；请更新/重启后再开始。',
        kind: 'warning'
      })
      return
    }
    if (sourceKind === 'wav') {
      const path = wavPath.trim()
      if (!path) {
        pushLog('warn', '未选择 WAV 文件。')
        showNotice({ title: '未选择 WAV 文件', message: '请先浏览选择 16 kHz / 单声道 / 16-bit WAV。', kind: 'warning' })
        return
      }
      if (!/\.wav$/i.test(path)) {
        pushLog('warn', `所选文件不是 .wav：${path}`)
        showNotice({ title: '文件格式不符', message: '回归音源必须是 .wav 文件。', kind: 'warning' })
        return
      }
    }
    const ok = await run('start', {
      op: 'live.start',
      params: { source: sourceKind, device: device.trim(), wav: wavPath.trim() }
    })
    if (ok) showNotice({ title: '实时字幕已开始', message: '字幕流与日志将通过事件平面实时推送。', kind: 'success' })
  }, [run, sourceKind, device, wavPath, pushLog, showNotice, voiceprintEnabled, voiceprintName, status])

  const stop = useCallback(async () => {
    await run('stop', { op: 'live.stop' })
  }, [run])

  /**
   * 设备枚举：冻结协议暂无独立枚举 op，从 status.stats.source.name 回显当前设备；
   * 拉取失败 / 为空时如实标注占位，不假装有设备。
   */
  const refreshDevices = useCallback(async () => {
    if (sourceKind === 'wav') {
      setDeviceNote('na')
      setDevices([])
      return
    }
    const result = await liveApi.command({ op: 'live.status' })
    if (!result.ok) {
      setDeviceNote('failed')
      pushLog('err', `设备枚举失败：${errorCopy(result.error.code, result.error.message)}`)
      return
    }
    const full = extractStatus(result.result)
    if (full) {
      applyStatus(full)
      lastStateSeqRef.current = 0
      if (connRef.current === 'failed') {
        setConn('ready')
        setConnReason(null)
        void backfillConfig()
        void refreshVoiceprints()
      }
    }
    const name = full?.stats.source.name?.trim() ?? ''
    if (name) {
      setDevices([{ name, default: true }])
      setDevice(name)
      setDeviceNote('ok')
    } else {
      setDevices([])
      setDeviceNote('empty')
    }
  }, [liveApi, sourceKind, pushLog, applyStatus, backfillConfig, refreshVoiceprints])

  const selectSource = useCallback(
    (kind: LiveSourceKind) => {
      setSourceKind(kind)
      if (kind === 'wav') {
        setDeviceNote('na')
        setDevices([])
      } else {
        void refreshDevices()
      }
    },
    [refreshDevices]
  )

  const selectDevice = useCallback((name: string) => setDevice(name), [])

  const browseWav = useCallback(async () => {
    const result = await liveApi.browseWav()
    if (result.canceled) return
    if (!result.ok || !result.path) {
      showNotice({ title: 'WAV 选择失败', message: result.error || '服务未返回路径。', kind: 'warning' })
      return
    }
    setWavPath(result.path)
    if (!/\.wav$/i.test(result.path)) {
      showNotice({ title: '文件格式不符', message: '回归音源建议选择 .wav 文件。', kind: 'warning' })
    }
  }, [liveApi, showNotice])

  const setWavPathHandler = useCallback((path: string) => setWavPath(path), [])

  const selectCalib = useCallback(
    (mode: string) => {
      if (mode === calibMode) return
      const previous = calibMode
      setCalibMode(mode)
      void run('calib', { op: 'live.config.set', params: { patch: { 'calib.mode': mode } } }).then((ok) => {
        if (!ok) setCalibMode(previous)
      })
    },
    [calibMode, run]
  )

  const selectVoiceprint = useCallback(
    async (enabled: boolean, name: string) => {
      if (statusRef.current?.running) {
        showNotice({
          title: '运行中不可切换声纹',
          message: '请先停止实时字幕，再选择目标声纹；新设置从下次开始生效。',
          kind: 'warning'
        })
        return
      }
      if (statusRef.current && !statusRef.current.stats.voiceprint) {
        showNotice({
          title: '声纹不可用',
          message: '当前实时字幕 daemon 不支持声纹过滤；请更新/重启后再设置。',
          kind: 'warning'
        })
        return
      }
      if (enabled && !name.trim()) {
        showNotice({
          title: '未选择目标声纹',
          message: '请先选择已有声纹模板；没有模板时到「语音转录 → 主播声纹」录入。',
          kind: 'warning'
        })
        return
      }
      const previous = { enabled: voiceprintEnabled, name: voiceprintName }
      setVoiceprintEnabled(enabled)
      setVoiceprintName(name)
      setVoiceprintBusy(true)
      try {
        const ok = await run('voiceprint', {
          op: 'live.config.set',
          params: {
            patch: {
              'voiceprint.enabled': enabled,
              'voiceprint.name': name
            }
          }
        })
        if (!ok) {
          setVoiceprintEnabled(previous.enabled)
          setVoiceprintName(previous.name)
        }
      } finally {
        setVoiceprintBusy(false)
      }
    },
    [run, showNotice, voiceprintEnabled, voiceprintName]
  )

  const selectBackendMode = useCallback(
    async (mode: 'local' | 'cloud') => {
      if (mode === backendMode) return
      const previous = backendMode
      setBackendModeState(mode)
      const ok = await run('mode', {
        op: 'live.config.set',
        params: { patch: { 'backend.mode': mode } }
      })
      if (!ok) {
        setBackendModeState(previous)
        return
      }
      const cloudReady = statusRef.current?.stats.router.cloud_configured === true
      if (mode === 'cloud' && !cloudReady) {
        showNotice({
          title: '云端尚未配置',
          message: '未检测到百炼 Key，路由仍走本地。请先在「设置 → ASR 语音识别」填入 Key，云端仅作可选增强。',
          kind: 'warning'
        })
      } else {
        showNotice({
          title: mode === 'cloud' ? '已切到云端增强' : '已切到本地优先',
          message: mode === 'cloud' ? '云端失败会自动回退本地并标注降级。' : '完全离线可转写；译文仍走 Edge，需要网络。',
          kind: 'success'
        })
      }
    },
    [backendMode, run, showNotice]
  )

  const selectLocalModel = useCallback(
    async (model: string) => {
      const next = model.trim()
      if (!next || next === localModel) return
      if (statusRef.current?.running) {
        showNotice({
          title: '运行中不可切换模型',
          message: '请先停止实时字幕，再切换本地模型。',
          kind: 'warning'
        })
        return
      }
      const previous = localModel
      setLocalModel(next)
      const ok = await run('model', {
        op: 'live.config.set',
        params: { patch: { 'backend.local_model': next } }
      })
      if (!ok) {
        setLocalModel(previous)
        return
      }
      showNotice({
        title: '已切换本地模型',
        message: `下次开始将使用 ${next}。`,
        kind: 'success'
      })
    },
    [localModel, run, showNotice]
  )

  const installDeps = useCallback(
    async (component: LiveDepsComponentKind): Promise<boolean> => {
      if (installing) return false
      setInstalling(component)
      setDepsProgress(null)
      pushLog('info', `开始补装 ${component === 'capture' ? '系统内录组件' : component === 'local_asr' ? '本地 ASR 引擎' : '全部缺失组件'}…`)
      try {
        const result = await liveApi.command({
          op: 'live.deps.install',
          params: { component }
        })
        if (!result.ok) {
          const message = result.error.message || errorCopy(result.error.code, result.error.message)
          await refresh()
          pushLog('err', `[组件补装] ${message}`)
          showNotice({ title: '补装未完成', message, kind: 'error' })
          return false
        }
        const next = extractDeps(result.result)
        if (next) setDeps(next)
        await refresh()
        const local = next?.local_asr
        const backend = local?.backend
        showNotice({
          title: '补装完成',
          message:
            component === 'capture'
              ? '系统内录组件已就绪。'
              : backend === 'local-index-echo'
                ? 'CrispASR + Index-Echo 已就绪，本地后端已热切换，下一段字幕即生效。'
                : backend === 'local-faster-whisper'
                  ? 'Index-Echo 未就绪，已使用 faster-whisper 离线兜底；可稍后重试补装。'
                  : '补装完成，但本地 ASR 仍不可用，请查看日志。',
          kind: 'success'
        })
        return true
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        pushLog('err', `[组件补装] ${message}`)
        showNotice({ title: '补装未完成', message, kind: 'error' })
        return false
      } finally {
        setInstalling(null)
        setDepsProgress(null)
      }
    },
    [installing, liveApi, pushLog, showNotice, refresh]
  )

  const toggleOverlay = useCallback(() => {
    if (overlay?.visible) {
      liveApi.hideOverlay()
    } else {
      liveApi.showOverlay()
    }
  }, [liveApi, overlay])

  /** 悬浮窗字号 ±2（页面按钮入口，与滚轮 / 右键菜单同源）。 */
  const overlayFontStep = useCallback(
    (delta: number) => {
      liveApi.overlaySetFontSize(delta)
    },
    [liveApi]
  )

  /** 悬浮窗宽度 ±80px（页面按钮入口，居中扩缩；拖左右边缘仍可自由调宽）。 */
  const overlayWidthStep = useCallback(
    (delta: number) => {
      liveApi.overlayResizeWidth(delta)
    },
    [liveApi]
  )

  /** 穿透态下悬浮窗收不到鼠标，页面按钮是唯一恢复入口。 */
  const overlayDisableClickThrough = useCallback(() => {
    liveApi.overlaySetClickThrough(false)
  }, [liveApi])

  const openOutDir = useCallback(async () => {
    const srt = statusRef.current?.srt_path?.trim() ?? ''
    const sep = Math.max(srt.lastIndexOf('/'), srt.lastIndexOf('\\'))
    const dir = srt ? (sep > 0 ? srt.slice(0, sep) : srt) : textDir.trim()
    if (!dir) {
      showNotice({ title: '尚未产出 SRT', message: '字幕开始产出后，这里才能打开 SRT 所在目录。', kind: 'warning' })
      return
    }
    const result = await liveApi.openPath(dir, true)
    if (!result.ok) {
      showNotice({ title: '打开目录失败', message: result.error.message, kind: 'warning' })
    }
  }, [liveApi, showNotice, textDir])

  const clearCues = useCallback(() => {
    setCues([])
  }, [])

  const clearLogs = useCallback(() => {
    setLogs([])
  }, [])

  const running = status?.running ?? false
  const srtPath = status?.srt_path ?? ''

  const localModelOptions = useMemo(() => {
    const raw = deps?.local_asr.faster_whisper?.available ?? []
    const set = new Set(raw.map((item) => item.trim()).filter(Boolean))
    const fallback = localModel || (deps?.local_asr.faster_whisper?.model ?? '')
    if (fallback.trim()) set.add(fallback.trim())
    return [...set]
  }, [deps, localModel])

  const effectiveLocalModel = localModel || (deps?.local_asr.faster_whisper?.model ?? '')
  const localModelHint = useMemo(() => {
    if (deps?.local_asr.backend === 'local-index-echo') {
      return '当前主引擎为 Index-Echo；此项用于 faster-whisper 兜底模型'
    }
    if (running) return '运行中不可切换模型，停止后生效'
    if (!localModelOptions.length) return '未在 tools/asr_model/faster-whisper 检测到完整模型'
    return '停止态切换后立即重建本地后端'
  }, [deps, running, localModelOptions.length])

  return {
    conn,
    connReason,
    status,
    cues,
    logs,
    overlay,
    devices,
    deviceNote,
    sourceKind,
    device,
    wavPath,
    calibMode,
    srtEnabled,
    voiceprintTemplates,
    voiceprintEnabled,
    voiceprintName,
    voiceprintBusy,
    backendMode,
    localModel: effectiveLocalModel,
    localModelOptions,
    localModelHint,
    deps,
    depsProgress,
    installing,
    busyOp,
    notice,
    streamAvailable: liveApi.streamAvailable,
    overlayAvailable: liveApi.overlayAvailable,
    running,
    srtPath,
    textDir,
    dismissNotice,
    refresh,
    start,
    stop,
    refreshDevices,
    selectSource,
    selectDevice,
    browseWav,
    setWavPath: setWavPathHandler,
    selectCalib,
    selectVoiceprint,
    refreshVoiceprints,
    selectBackendMode,
    selectLocalModel,
    installDeps,
    toggleOverlay,
    overlayFontStep,
    overlayWidthStep,
    overlayDisableClickThrough,
    clearCues,
    clearLogs,
    openOutDir
  }
}
