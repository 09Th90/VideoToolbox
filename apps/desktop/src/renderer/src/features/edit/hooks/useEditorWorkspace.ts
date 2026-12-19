// @version 4.24.0

/**
 * 编辑工作区状态机（ADR-0003 D4/D5/D6）。
 *
 * 纪律：
 *   - 不出现 window.* / Node / Electron；所有宿主调用经 ../api；
 *   - 权威 cue 变换与读写经 Python editor 服务；TS 只持交互态：
 *     cues / 选中 / 撤销快照栈（depth 100）/ 拖拽预览偏移；
 *   - 撤销/重做是本地快照 restore，不走服务（即时）；
 *   - 拖拽先存后压：mousedown 存快照 → 首次 move 压栈（label「拖动时间」）→
 *     本地预览 → mouseup 提交 edit:transform 权威结果替换；
 *   - 服务失败 / 桥缺失一律如实记录，不伪造成功。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type {
  PlayerCommandResult,
  PlayerRectPayload,
  PlayerStatePayload,
  SubtitleApi
} from '../../../../../shared/types'
import type { FeatureEventsApi, FeatureShellContext } from '../../../app/feature-types'
import type { LogEntry } from '../../../ui/primitives'
import {
  closeWindowNow,
  composeSupported as composeSupportedOf,
  editLoad,
  editSave,
  editTransform,
  editWaveform,
  getPlayerControls,
  pickMediaFile,
  resolveEditorApi,
  resolvePlayerApi,
  runCompose
} from '../api'
import type {
  AssStyle,
  ComposeInputs,
  ComposeStatus,
  DragCommit,
  EditLogScope,
  EditorAction,
  EditorCue,
  EditorMeta,
  EditorStats,
  EditorTransformResult,
  EditorUndoEntry,
  WaveformState
} from '../types'
import {
  DEFAULT_ASS_STYLE,
  POS_KEYS,
  buildEditorBurnAssPath,
  classifyDroppedPath,
  computeDisplayStats,
  copyCues,
  cuesEndMs,
  indexAtMs,
  normalizeCues,
  speakerCount
} from '../model'

const UNDO_DEPTH = 100
const LOG_LIMIT = 300
const DEFAULT_FRAME_MS = 1000 / 30

/* ---------------- 播放器时序窗口（P6-3 口径） ---------------- */

/** seek 本地立即落地后，合并下发命令的防抖窗口。 */
const SEEK_MERGE_MS = 33
/** seek 后的防回跳窗口：窗口内且未播放时，忽略迟到的 position 帧。 */
const SEEK_GUARD_MS = 250
/** step 后的瞬变忽略窗口：步进瞬间 daemon 可能回推旧 pause 状态。 */
const STEP_TRANSIENT_MS = 150
/** load 受理后首帧兜底：duration/position 均未到时按兜底放行，播放头不自行前进。 */
const FIRST_FRAME_FALLBACK_MS = 400
/**
 * 波形提取的延后窗口：波形要整轨解码，长片（数小时）会瞬间吃满 CPU 与磁盘，
 * 与 libmpv 的解码线程抢资源，首帧与播放会抖。先让播放通路稳定，再排波形。
 */
const WAVEFORM_DELAY_MS = 2500
/**
 * 预览字幕下推的合并窗口：cues / style 一变就整份重灌 ASS（daemon 侧
 * render_ass 全量重建，5805 条约 600 KB）。样式滑块是连续 onChange，
 * 260 ms 合并一次足够跟手，又不会把 IPC 与 mpv sub-reload 打爆。
 */
const SUB_PUSH_DELAY_MS = 260

/** 冻结倍速集合（0.5 / 1 / 1.5 / 2）；其余值归一到 1。 */
export const PLAYER_SPEEDS = [0.5, 1, 1.5, 2] as const

/** 播放器会话状态机；不伪造 ready：失败 / 桥缺失只能落到 failed / unavailable。 */
export type PlayerStatus = 'idle' | 'loading' | 'ready' | 'failed' | 'unavailable'

/** 倍速钳制到冻结集合；非法值归一到 1。 */
export function clampPlayerSpeed(rate: number): number {
  const candidate = Math.round(rate * 100) / 100
  return (PLAYER_SPEEDS as readonly number[]).includes(candidate) ? candidate : 1
}

/** 首帧判定：真实 duration（>0）或非负 position 到达才算首帧；清零帧不算。 */
export function firstFrameArrived(payload: PlayerStatePayload): boolean {
  return (
    (typeof payload.durationMs === 'number' && payload.durationMs > 0) ||
    (typeof payload.positionMs === 'number' && payload.positionMs >= 0)
  )
}

/** 防回跳：刚 seek 250ms 内且当前未播放，忽略迟到 position。 */
export function isLatePosition(opts: { sinceSeekMs: number; playing: boolean }): boolean {
  return !opts.playing && opts.sinceSeekMs >= 0 && opts.sinceSeekMs < SEEK_GUARD_MS
}

/** step 后 150ms 内的 pause 瞬变忽略。 */
export function isStepTransient(sinceStepMs: number): boolean {
  return sinceStepMs >= 0 && sinceStepMs < STEP_TRANSIENT_MS
}

/** 状态栏状态文案（展示口径，非错误码）。 */
export function describePlayerStatus(status: PlayerStatus): string {
  switch (status) {
    case 'idle':
      return '未打开视频'
    case 'loading':
      return '加载中…'
    case 'ready':
      return '就绪'
    case 'failed':
      return '播放失败'
    case 'unavailable':
      return '播放器桥不可用'
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface EditorWorkspace {
  editorReady: boolean
  composeReady: boolean
  cues: EditorCue[]
  meta: EditorMeta | null
  style: AssStyle | null
  stats: EditorStats
  speakers: number
  dirty: boolean
  styleDirty: boolean
  busy: { load: boolean; save: boolean; compose: boolean; wave: boolean }
  canUndo: boolean
  canRedo: boolean
  undoLabel: string | null
  redoLabel: string | null
  selection: number[]
  anchor: number | null
  setAnchor: Dispatch<SetStateAction<number | null>>
  positionMs: number
  durationMs: number
  fps: number | null
  playing: boolean
  playerStatus: PlayerStatus
  playerError: string | null
  aspect: number | null
  playerDurationMs: number | null
  speed: number
  reportVideoRect: (rect: PlayerRectPayload) => void
  setSpeed: (rate: number) => void
  follow: boolean
  setFollow: (value: boolean) => void
  pxPerSec: number
  offsetMs: number
  setView: (view: { pxPerSec?: number; offsetMs?: number }) => void
  viewportWidth: number
  setViewportWidth: (width: number) => void
  waveform: WaveformState | null
  waveProgress: { pct: number; label: string }
  videoPath: string | null
  logs: Record<EditLogScope, LogEntry[]>
  composeInputs: ComposeInputs
  setComposeInput: (patch: Partial<ComposeInputs>) => void
  composeStatus: ComposeStatus
  exportOpen: false | 'choice' | 'save' | 'export-srt' | 'export-ass'
  openExport: (mode: 'choice' | 'save' | 'export-srt' | 'export-ass') => void
  closeExport: () => void
  pushLog: (scope: EditLogScope, text: string, level?: 'dim' | 'info' | 'ok' | 'warn' | 'err') => void
  openVideo: () => Promise<void>
  closeVideo: () => void
  openSubtitle: () => Promise<void>
  /** 导入弹幕 JSON（YouTube live_chat / 标准化 jsonl）为可编辑字幕条。 */
  importDanmaku: () => Promise<void>
  newSubtitle: () => void
  handleDrop: (files: readonly File[]) => Promise<void>
  /** 直接按本机路径导入（mpv 子窗原生拖放 / DOM drop 解析后共用）。 */
  handleDropPaths: (paths: readonly string[]) => void
  discardOpen: boolean
  discardLabel: string
  confirmDiscard: () => void
  cancelDiscard: () => void
  save: () => Promise<void>
  saveTo: (
    file: string,
    mode: 'save' | 'export-srt' | 'export-ass',
    speakerMode?: 'merged' | 'split'
  ) => Promise<void>
  enqueueTransform: (
    action: EditorAction,
    opts?: { snapshotPushed?: boolean; okLog?: string }
  ) => Promise<EditorTransformResult | null>
  undo: () => void
  redo: () => void
  beginDrag: () => void
  commitDrag: () => void
  applyDragCommit: (commit: DragCommit) => Promise<void>
  selectOnly: (index: number) => void
  ctrlSelect: (index: number) => void
  rangeSelect: (index: number) => void
  bandSelect: (indices: number[]) => void
  selectAll: () => void
  clearSelection: () => void
  splitAt: (ms: number) => Promise<void>
  mergeSelected: () => Promise<void>
  deleteSelected: () => Promise<void>
  insertAtPlayhead: () => Promise<void>
  takeBoundary: (which: 'start' | 'end') => Promise<void>
  setCueBoundary: (index: number, which: 'start' | 'end', ms: number) => Promise<void>
  setCueText: (index: number, text: string) => void
  shiftSelected: (deltaMs: number) => Promise<void>
  playPause: () => void
  stepFrame: (n: number) => void
  nudgePosition: (deltaMs: number) => void
  seek: (ms: number) => void
  gotoCue: (index: number) => void
  updateStyle: (patch: Partial<AssStyle>) => void
  runCompose: () => Promise<void>
}

export function useEditorWorkspace({
  api,
  events,
  shell
}: {
  api: SubtitleApi
  events: FeatureEventsApi
  shell: FeatureShellContext | null
}): EditorWorkspace {
  const editor = useMemo(() => resolveEditorApi(api), [api])
  const composeReady = useMemo(() => composeSupportedOf(api), [api])
  const editorRef = useRef(editor)
  editorRef.current = editor
  const playerApi = useMemo(() => resolvePlayerApi(api), [api])
  const playerApiRef = useRef(playerApi)
  playerApiRef.current = playerApi

  const [cues, setCues] = useState<EditorCue[]>([])
  const cuesRef = useRef<EditorCue[]>([])
  const applyCues = useCallback((next: EditorCue[]) => {
    cuesRef.current = next
    setCues(next)
  }, [])

  const [meta, setMeta] = useState<EditorMeta | null>(null)
  const metaRef = useRef<EditorMeta | null>(null)
  const adoptMeta = useCallback((next: EditorMeta | null) => {
    metaRef.current = next
    setMeta(next)
  }, [])

  const [style, setStyle] = useState<AssStyle | null>(null)
  const styleRef = useRef<AssStyle | null>(null)
  const adoptStyle = useCallback((next: AssStyle | null) => {
    styleRef.current = next
    setStyle(next)
  }, [])
  const [styleDirty, setStyleDirty] = useState(false)
  const styleDirtyRef = useRef(false)
  styleDirtyRef.current = styleDirty

  const [dirty, setDirty] = useState(false)
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty

  /** 待确认的替换动作（脏退出 / 替换字幕共用确认对话框）。 */
  const [pendingDiscard, setPendingDiscard] = useState<{
    label: string
    run: () => void | Promise<void>
  } | null>(null)
  const pendingDiscardRef = useRef<typeof pendingDiscard>(null)
  pendingDiscardRef.current = pendingDiscard
  const [busy, setBusy] = useState({ load: false, save: false, compose: false, wave: false })
  const [videoPath, setVideoPath] = useState<string | null>(null)
  const [waveform, setWaveform] = useState<WaveformState | null>(null)
  const [waveProgress, setWaveProgress] = useState({ pct: 0, label: '' })

  const [selection, setSelection] = useState<number[]>([])
  const [anchor, setAnchor] = useState<number | null>(null)

  const [positionMs, setPositionMs] = useState(0)
  const positionRef = useRef(0)
  const seekInternal = useCallback((ms: number) => {
    const clamped = Math.max(0, Math.round(ms))
    positionRef.current = clamped
    setPositionMs(clamped)
  }, [])
  const [playing, setPlaying] = useState(false)
  const playingRef = useRef(false)

  /* ---------------- 播放器会话状态（P6-3） ---------------- */

  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>('idle')
  const [playerError, setPlayerError] = useState<string | null>(null)
  const [aspect, setAspect] = useState<number | null>(null)
  const [playerDurationMs, setPlayerDurationMs] = useState<number | null>(null)
  const [speed, setSpeedState] = useState(1)
  // container-fps 来自播放器 state 帧；不可用（0/缺省）时帧步进退回 30fps。
  const [fps, setFps] = useState<number | null>(null)

  const statusRef = useRef<PlayerStatus>('idle')
  const playerErrorRef = useRef<string | null>(null)
  const fpsRef = useRef<number | null>(null)
  const lastSeekAtRef = useRef(0)
  const lastStepAtRef = useRef(0)
  /** 加载会话代际：换源 / 关闭时作废在途 load 异步结果。 */
  const sessionRef = useRef(0)
  const seekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const setStatus = useCallback((next: PlayerStatus) => {
    statusRef.current = next
    setPlayerStatus(next)
  }, [])
  const setError = useCallback((message: string | null) => {
    playerErrorRef.current = message
    setPlayerError(message)
  }, [])
  const [follow, setFollow] = useState(true)
  const followRef = useRef(true)
  const setFollowState = useCallback((value: boolean) => {
    followRef.current = value
    setFollow(value)
  }, [])

  const [pxPerSec, setPxPerSec] = useState(100)
  const [offsetMs, setOffsetMs] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(960)

  const [logs, setLogs] = useState<Record<EditLogScope, LogEntry[]>>({ edit: [], compose: [] })
  const pushLog = useCallback(
    (scope: EditLogScope, text: string, level: 'dim' | 'info' | 'ok' | 'warn' | 'err' = 'dim') => {
      setLogs((previous) => ({
        ...previous,
        [scope]: [...previous[scope], { text, tone: level }].slice(-LOG_LIMIT)
      }))
    },
    []
  )

  /* ---------------- 播放器状态帧接入（P6-3） ---------------- */

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current)
      watchdogRef.current = null
    }
  }, [])

  /**
   * player:state 增量帧落地：fps / aspect / duration / pause / position 各自独立更新；
   * position 受 seek 防回跳窗口保护，pause 受 step 瞬变窗口保护。
   * 不伪造 ready：只有真实首帧（duration>0 或 position>=0）才把 loading 推进到 ready。
   */
  const applyPlayerState = useCallback(
    (payload: PlayerStatePayload) => {
      const now = Date.now()

      if (payload.fps !== undefined) {
        const value = payload.fps
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          fpsRef.current = value
          setFps(value)
        } else {
          fpsRef.current = null
          setFps(null)
        }
      }
      if (payload.aspect !== undefined) {
        const value = payload.aspect
        setAspect(typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)
      }
      if (payload.durationMs !== undefined) {
        const duration = payload.durationMs
        if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
          setPlayerDurationMs(duration)
        }
      }
      if (payload.pause !== undefined) {
        if (!isStepTransient(now - lastStepAtRef.current)) {
          const nextPlaying = !payload.pause
          playingRef.current = nextPlaying
          setPlaying(nextPlaying)
        }
      }
      if (payload.positionMs !== undefined) {
        const ms = payload.positionMs
        if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
          if (!isLatePosition({ sinceSeekMs: now - lastSeekAtRef.current, playing: playingRef.current })) {
            const clamped = Math.round(ms)
            positionRef.current = clamped
            setPositionMs(clamped)
          }
        }
      }
      if (statusRef.current === 'loading' && firstFrameArrived(payload)) {
        clearWatchdog()
        setStatus('ready')
        pushLog('edit', '[播放器] 首帧已到达。', 'dim')
      }
    },
    [clearWatchdog, pushLog, setStatus]
  )

  // 订阅独立平面状态帧；卸载时退订。桥缺失时为空操作（状态机落到 unavailable）。
  useEffect(() => {
    const controls = getPlayerControls()
    if (!controls) return
    const off = controls.onPlayerState((payload) => applyPlayerState(payload))
    return () => {
      off()
    }
  }, [applyPlayerState])

  const resetPlayerSession = useCallback(() => {
    setStatus('idle')
    setError(null)
    playingRef.current = false
    setPlaying(false)
    fpsRef.current = null
    setFps(null)
    setAspect(null)
    setPlayerDurationMs(null)
    setSpeedState(1)
    positionRef.current = 0
    setPositionMs(0)
    lastSeekAtRef.current = 0
    lastStepAtRef.current = 0
  }, [setError, setStatus])

  /**
   * videoPath 生命周期：open → 桥校验 → loading → load 命令受理 → 首帧 / 400ms 兜底 → ready；
   * 命令失败 / 异常 → failed（可读中文错误）；桥缺失 → unavailable。
   * 换源重走 load；在途异步结果由 session 代际作废。
   */
  useEffect(() => {
    if (!videoPath) {
      resetPlayerSession()
      return
    }
    const session = ++sessionRef.current
    const api = playerApiRef.current
    const controls = getPlayerControls()
    if (!api || !controls) {
      setStatus('unavailable')
      setError('当前宿主未暴露播放器桥（playerCommand / playerControls）；本地字幕编辑仍可用。')
      pushLog('edit', '[播放器] 桥不可用，不伪造 ready。', 'err')
      return
    }

    setStatus('loading')
    setError(null)
    playingRef.current = false
    setPlaying(false)
    fpsRef.current = null
    setFps(null)
    setAspect(null)
    setPlayerDurationMs(null)
    setSpeedState(1)
    positionRef.current = 0
    setPositionMs(0)
    lastSeekAtRef.current = 0
    lastStepAtRef.current = 0

    let cancelled = false
    void (async () => {
      let result: PlayerCommandResult
      try {
        result = await api.playerCommand({ action: 'load', file: videoPath })
      } catch (error) {
        if (cancelled || sessionRef.current !== session) return
        setStatus('failed')
        const message = '加载视频异常：' + errorText(error)
        setError(message)
        pushLog('edit', '[播放器] ' + message, 'err')
        return
      }
      if (cancelled || sessionRef.current !== session) return
      if (!result.ok) {
        const message = result.error?.message ?? '加载视频失败'
        setStatus('failed')
        setError(message)
        pushLog('edit', '[播放器] 加载失败：' + message, 'err')
        return
      }
      // 首帧兜底：load 已受理但属性帧延迟时，400ms 后放行；播放头不会自行前进。
      watchdogRef.current = setTimeout(() => {
        watchdogRef.current = null
        if (cancelled || sessionRef.current !== session) return
        if (statusRef.current === 'loading') {
          setStatus('ready')
          pushLog('edit', '[播放器] 首帧属性延迟，按 400ms 兜底放行；播放头不会自行前进。', 'dim')
        }
      }, FIRST_FRAME_FALLBACK_MS)
    })()

    return () => {
      cancelled = true
      clearWatchdog()
    }
  }, [videoPath, playerApiRef, pushLog, resetPlayerSession, setError, setStatus, clearWatchdog])

  // 卸载收口：清掉合并防抖与首帧看门狗，不留 ref 定时器。
  useEffect(() => {
    return () => {
      if (seekTimerRef.current) clearTimeout(seekTimerRef.current)
      if (watchdogRef.current) clearTimeout(watchdogRef.current)
    }
  }, [])

  /**
   * 预览字幕下发（v1.15.10）。
   *
   * 视频是 libmpv 的 WS_CHILD 原生子窗，和 Chromium 的合成平面同父同级，
   * **永远盖住视频区那块像素**——DOM 的 SubtitleOverlay 画得再对也看不见。
   * 所以预览字幕改由 mpv 的 libass 画：把 cues + style 交给 daemon，daemon
   * 调 render_ass（与导出/烧录同一份实现）落临时 ASS 再 sub-add。双语两行
   * 靠 `\N` 断行，中英各一行，和烧录出来的成片一致。
   *
   * 依赖里带 playerStatus：loadfile 会清空全部字幕轨，必须等本轮 load 的
   * status 帧（ready）到了再挂一次，否则会挂在已经被清掉的旧轨上。
   */
  useEffect(() => {
    if (!videoPath) return
    const api = playerApiRef.current
    if (!api) return
    const timer = setTimeout(() => {
      void api
        .playerCommand({ action: 'sub', cues: cuesRef.current, style: styleRef.current })
        .catch(() => {
          /* 预览字幕失败不影响剪辑；不刷错误条，避免播放中抖动 */
        })
    }, SUB_PUSH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [videoPath, cues, style, playerStatus, playerApiRef])

  /* ---------------- 脏退出 / 替换确认（P6-4） ---------------- */

  const requestDiscard = useCallback((label: string, run: () => void | Promise<void>) => {
    if (dirtyRef.current || styleDirtyRef.current) {
      setPendingDiscard({ label, run })
      return
    }
    void run()
  }, [])

  const confirmDiscard = useCallback(() => {
    const pending = pendingDiscardRef.current
    setPendingDiscard(null)
    if (pending) void pending.run()
  }, [])

  const cancelDiscard = useCallback(() => {
    setPendingDiscard(null)
  }, [])

  // 窗口关闭拦截：脏状态下 beforeunload 弹窗；closeWindowNow() 置旁路标记后放行。
  // 页面切换不拦（积木常驻、状态不丢）。
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (window.__playerCloseBypass) return
      if (dirtyRef.current || styleDirtyRef.current) {
        event.preventDefault()
        event.returnValue = ''
        // 自建确认对话框：确认后 closeWindowNow() 置旁路再关窗；取消则留在页面。
        setPendingDiscard({ label: '关闭窗口将丢弃未保存改动', run: () => closeWindowNow() })
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])

  /* ---------------- 撤销 / 重做（本地快照栈，depth 100） ---------------- */

  const undoStackRef = useRef<EditorUndoEntry[]>([])
  const redoStackRef = useRef<EditorUndoEntry[]>([])
  const [undoTop, setUndoTop] = useState<EditorUndoEntry | null>(null)
  const [redoTop, setRedoTop] = useState<EditorUndoEntry | null>(null)

  const syncUndoTops = useCallback(() => {
    setUndoTop(undoStackRef.current[undoStackRef.current.length - 1] ?? null)
    setRedoTop(redoStackRef.current[redoStackRef.current.length - 1] ?? null)
  }, [])

  const pushUndo = useCallback(
    (label: string, base: EditorCue[]) => {
      undoStackRef.current.push({ label, cues: copyCues(base) })
      if (undoStackRef.current.length > UNDO_DEPTH) undoStackRef.current.shift()
      redoStackRef.current = []
      syncUndoTops()
    },
    [syncUndoTops]
  )

  const undo = useCallback(() => {
    const entry = undoStackRef.current.pop()
    if (!entry) {
      pushLog('edit', '没有可撤销的操作', 'warn')
      return
    }
    redoStackRef.current.push({ label: entry.label, cues: copyCues(cuesRef.current) })
    applyCues(copyCues(entry.cues))
    setDirty(true)
    syncUndoTops()
    pushLog('edit', `已撤销：${entry.label}`, 'dim')
  }, [applyCues, pushLog, syncUndoTops])

  const redo = useCallback(() => {
    const entry = redoStackRef.current.pop()
    if (!entry) {
      pushLog('edit', '没有可重做的操作', 'warn')
      return
    }
    undoStackRef.current.push({ label: entry.label, cues: copyCues(cuesRef.current) })
    applyCues(copyCues(entry.cues))
    setDirty(true)
    syncUndoTops()
    pushLog('edit', `已重做：${entry.label}`, 'dim')
  }, [applyCues, pushLog, syncUndoTops])

  /* ---------------- 权威变换（串行队列 + 信封透传） ---------------- */

  const transformChainRef = useRef<Promise<unknown>>(Promise.resolve())

  const applyTransform = useCallback(
    async (
      action: EditorAction,
      opts?: { snapshotPushed?: boolean; okLog?: string }
    ): Promise<EditorTransformResult | null> => {
      const current = editorRef.current
      if (!current) {
        pushLog('edit', '[等待] 宿主未提供 edit:transform；本次未执行。', 'warn')
        return null
      }
      const previous = cuesRef.current
      try {
        const result = await editTransform(current, { cues: previous, action })
        if (!result.ok) {
          pushLog('edit', '[失败] ' + (result.error?.message || '变换失败'), 'err')
          return null
        }
        if (result.changed) {
          if (!opts?.snapshotPushed) pushUndo(result.label, previous)
          applyCues(normalizeCues(result.cues))
          setDirty(true)
        }
        if (opts?.okLog) pushLog('edit', opts.okLog, 'ok')
        else pushLog('edit', result.label, result.changed ? 'dim' : 'warn')
        return result
      } catch (error) {
        pushLog('edit', '[错误] ' + (error instanceof Error ? error.message : String(error)), 'err')
        return null
      }
    },
    [applyCues, pushLog, pushUndo]
  )

  const enqueueTransform = useCallback(
    (
      action: EditorAction,
      opts?: { snapshotPushed?: boolean; okLog?: string }
    ): Promise<EditorTransformResult | null> => {
      const run = transformChainRef.current.then(() => applyTransform(action, opts))
      transformChainRef.current = run.catch(() => undefined)
      return run
    },
    [applyTransform]
  )

  /* ---------------- 拖拽先存后压（D6） ---------------- */

  const dragSnapshotRef = useRef<EditorCue[] | null>(null)
  const dragPushedRef = useRef(false)

  const beginDrag = useCallback(() => {
    dragSnapshotRef.current = copyCues(cuesRef.current)
    dragPushedRef.current = false
  }, [])

  const commitDrag = useCallback(() => {
    if (dragPushedRef.current || !dragSnapshotRef.current) return
    pushUndo('拖动时间', dragSnapshotRef.current)
    dragPushedRef.current = true
  }, [pushUndo])

  const applyDragCommit = useCallback(
    async (commit: DragCommit): Promise<void> => {
      if (commit.deltaMs === 0 || commit.indices.length === 0) {
        dragSnapshotRef.current = null
        dragPushedRef.current = false
        return
      }
      const pushed = dragPushedRef.current
      dragSnapshotRef.current = null
      dragPushedRef.current = false
      if (commit.kind === 'move') {
        await enqueueTransform(
          { type: 'shift', indices: commit.indices, deltaMs: commit.deltaMs },
          { snapshotPushed: pushed }
        )
        return
      }
      // 批量改起点/终点：逐条 set-boundary（一次手势 = 一条撤销记录）。
      // 工作区 cues 在预览期间保持权威未动状态，即按下时刻基准。
      const base = cuesRef.current
      let snapshotConsumed = pushed
      for (const index of commit.indices) {
        const cue = base[index]
        if (!cue) continue
        const ms =
          commit.kind === 'start'
            ? Math.max(0, cue.startMs + commit.deltaMs)
            : Math.max(0, cue.endMs + commit.deltaMs)
        const result = await enqueueTransform(
          { type: 'set-boundary', index, which: commit.kind, ms },
          { snapshotPushed: snapshotConsumed }
        )
        snapshotConsumed = true
        if (!result) break
      }
    },
    [enqueueTransform]
  )

  /* ---------------- 选中态 ---------------- */

  const selectOnly = useCallback((index: number) => {
    setSelection([index])
    setAnchor(index)
  }, [])

  const ctrlSelect = useCallback((index: number) => {
    setSelection((previous) => {
      if (previous.includes(index)) return previous.filter((item) => item !== index)
      return [...previous, index].sort((a, b) => a - b)
    })
    setAnchor(index)
  }, [])

  const rangeSelect = useCallback(
    (index: number) => {
      const from = anchor ?? index
      const low = Math.min(from, index)
      const high = Math.max(from, index)
      const range: number[] = []
      for (let i = low; i <= high; i += 1) range.push(i)
      setSelection(range)
    },
    [anchor]
  )

  const bandSelect = useCallback((indices: number[]) => {
    setSelection([...indices].sort((a, b) => a - b))
  }, [])

  const selectAll = useCallback(() => {
    const all = cuesRef.current.map((_, index) => index)
    setSelection(all)
  }, [])

  const clearSelection = useCallback(() => {
    setSelection([])
    setAnchor(null)
  }, [])

  /* ---------------- 播放头 / 视图 ---------------- */

  const durationMs = useMemo(() => {
    const fromPlayer = playerDurationMs ?? 0
    const fromMedia = waveform && waveform.durationSec > 0 ? waveform.durationSec * 1000 : 0
    const fromCues = cuesEndMs(cues) + 5000
    // 有真实媒体时长时以 player duration 为准；无视频退回波形 / SRT 时长。
    if (fromPlayer > 0) return Math.max(fromPlayer, positionMs)
    return Math.max(fromMedia, fromCues, positionMs)
  }, [playerDurationMs, waveform, cues, positionMs])

  const seek = useCallback(
    (ms: number) => {
      const clamped = Math.min(Math.max(0, ms), Math.max(durationMs, 0))
      seekInternal(clamped)
      lastSeekAtRef.current = Date.now()
      // 33ms 合并下发 exact seek；未 ready / 桥缺失时只保留本地播放头，不伪造命令成功。
      if (seekTimerRef.current) clearTimeout(seekTimerRef.current)
      seekTimerRef.current = setTimeout(() => {
        seekTimerRef.current = null
        const api = playerApiRef.current
        if (!api || statusRef.current !== 'ready') return
        void api
          .playerCommand({ action: 'seek', ms: clamped, exact: true })
          .then((result) => {
            if (!result.ok) {
              pushLog('edit', '[播放器] 定位失败：' + (result.error?.message ?? '未知错误'), 'err')
            }
          })
          .catch((error) => pushLog('edit', '[播放器] 定位异常：' + errorText(error), 'err'))
      }, SEEK_MERGE_MS)
    },
    [durationMs, playerApiRef, pushLog, seekInternal]
  )

  const nudgePosition = useCallback(
    (deltaMs: number) => {
      seekInternal(Math.max(0, positionRef.current + deltaMs))
    },
    [seekInternal]
  )

  const localStep = useCallback(
    (n: number) => {
      const frameMs = fpsRef.current ? 1000 / fpsRef.current : DEFAULT_FRAME_MS
      seekInternal(Math.max(0, positionRef.current + n * frameMs))
    },
    [seekInternal]
  )

  const stepFrame = useCallback(
    (n: number) => {
      const api = playerApiRef.current
      if (statusRef.current === 'ready' && api) {
        lastStepAtRef.current = Date.now()
        void api
          .playerCommand({ action: 'step', n })
          .then((result) => {
            if (!result.ok) {
              pushLog('edit', '[播放器] 步进失败，改本地帧步进：' + (result.error?.message ?? ''), 'warn')
              localStep(n)
            }
          })
          .catch((error) => {
            pushLog('edit', '[播放器] 步进异常，改本地帧步进：' + errorText(error), 'warn')
            localStep(n)
          })
        return
      }
      // 非 ready：退回本地帧步进（fps 未知按 30fps 缺省）。
      localStep(n)
    },
    [localStep, playerApiRef, pushLog]
  )

  const playPause = useCallback(() => {
    if (!videoPath) {
      pushLog('edit', '先打开一段视频（Ctrl+O，或把文件拖进窗口），空格才是播放/暂停', 'warn')
      return
    }
    if (statusRef.current === 'unavailable') {
      pushLog('edit', '播放器桥不可用，无法播放 / 暂停。', 'warn')
      return
    }
    if (statusRef.current === 'failed') {
      pushLog('edit', '播放器加载失败：' + (playerErrorRef.current ?? '未知错误'), 'warn')
      return
    }
    if (statusRef.current !== 'ready') {
      pushLog('edit', '视频仍在加载，暂不能播放 / 暂停。', 'warn')
      return
    }
    const api = playerApiRef.current
    if (!api) return
    // 命令成功才翻 UI；失败保持原状态，不做乐观翻转。
    const targetPlay = !playingRef.current
    void api
      .playerCommand({ action: targetPlay ? 'play' : 'pause' })
      .then((result) => {
        if (result.ok) {
          playingRef.current = targetPlay
          setPlaying(targetPlay)
        } else {
          pushLog(
            'edit',
            `[播放器] ${targetPlay ? '播放' : '暂停'}失败：` + (result.error?.message ?? '未知错误'),
            'err'
          )
        }
      })
      .catch((error) => pushLog('edit', '[播放器] 命令异常：' + errorText(error), 'err'))
  }, [playerApiRef, pushLog, videoPath])

  const setSpeed = useCallback(
    (rate: number) => {
      const clamped = clampPlayerSpeed(rate)
      if (statusRef.current !== 'ready') {
        pushLog('edit', '播放器尚未就绪，倍速暂不可用。', 'warn')
        return
      }
      const api = playerApiRef.current
      if (!api) return
      void api
        .playerCommand({ action: 'speed', rate: clamped })
        .then((result) => {
          if (result.ok) setSpeedState(clamped)
          else pushLog('edit', '[播放器] 倍速失败：' + (result.error?.message ?? '未知错误'), 'err')
        })
        .catch((error) => pushLog('edit', '[播放器] 倍速异常：' + errorText(error), 'err'))
    },
    [playerApiRef, pushLog]
  )

  /** 视频区几何上报（P6-4 的 rAF 巡检 hook 调用；桥缺失时静默丢弃）。 */
  const reportVideoRect = useCallback((rect: PlayerRectPayload) => {
    const controls = getPlayerControls()
    controls?.playerRect(rect)
  }, [])

  const gotoCue = useCallback(
    (index: number) => {
      const cue = cuesRef.current[index]
      if (!cue) return
      selectOnly(index)
      seekInternal(cue.startMs)
    },
    [seekInternal, selectOnly]
  )

  const setView = useCallback((view: { pxPerSec?: number; offsetMs?: number }) => {
    if (view.pxPerSec !== undefined) {
      setPxPerSec(Math.min(20000, Math.max(4, view.pxPerSec)))
    }
    if (view.offsetMs !== undefined) {
      setOffsetMs(Math.max(0, view.offsetMs))
    }
  }, [])

  /* ---------------- 打开 / 关闭 / 拖拽 ---------------- */

  const loadSubtitleFrom = useCallback(
    async (path: string) => {
      const current = editorRef.current
      if (!current) {
        pushLog('edit', '[等待] 宿主未提供 edit:load；无法读取字幕。', 'warn')
        return
      }
      setBusy((previous) => ({ ...previous, load: true }))
      try {
        const result = await editLoad(current, path)
        if (!result.ok) {
          pushLog('edit', '[失败] ' + (result.error?.message || '读取字幕失败'), 'err')
          return
        }
        applyCues(normalizeCues(result.cues))
        adoptMeta(result.meta)
        adoptStyle(result.style || { ...DEFAULT_ASS_STYLE })
        setStyleDirty(false)
        setDirty(false)
        setSelection([])
        setAnchor(null)
        const newlineLabel = result.meta.newline === '\r\n' ? 'CRLF' : 'LF'
        pushLog(
          'edit',
          `已载入 ${result.stats.nCues} 条（编码 ${result.meta.encoding}，换行 ${newlineLabel}）` +
            (result.meta.skippedLines > 0 ? `；跳过 ${result.meta.skippedLines} 行无法识别的内容` : ''),
          'ok'
        )
      } finally {
        setBusy((previous) => ({ ...previous, load: false }))
      }
    },
    [adoptMeta, adoptStyle, applyCues, pushLog]
  )

  const openVideo = useCallback(async () => {
    const result = await pickMediaFile(api, '选择视频文件')
    if (result.canceled) return
    if (!result.ok || !result.path) {
      pushLog('edit', result.error || '选择视频失败', 'err')
      return
    }
    if (result.kind && result.kind !== 'video') {
      pushLog('edit', '所选文件不是视频：' + result.path, 'warn')
      return
    }
    setVideoPath(result.path)
    pushLog('edit', '[视频] ' + result.path, 'dim')
  }, [api, pushLog])

  const loadWaveform = useCallback(async () => {
    const current = editorRef.current
    if (!current || !videoPath) return
    setBusy((previous) => ({ ...previous, wave: true }))
    setWaveProgress({ pct: 0, label: '波形提取中…' })
    try {
      const result = await editWaveform(current, { file: videoPath })
      if (!result.ok) {
        pushLog('edit', '波形生成失败：' + (result.error?.message || '未知错误'), 'err')
        return
      }
      setWaveform({
        peaks: result.peaks,
        durationSec: result.durationSec,
        hasAudio: result.hasAudio,
        sampleCount: result.sampleCount
      })
      if (!result.hasAudio) pushLog('edit', '该媒体没有音频轨', 'warn')
      else pushLog('edit', `波形就绪（${result.sampleCount} 个采样点）`, 'ok')
    } finally {
      setBusy((previous) => ({ ...previous, wave: false }))
    }
  }, [pushLog, videoPath])

  // 打开视频后自动取波形（失败不阻塞编辑）。
  useEffect(() => {
    if (!videoPath) {
      setWaveform(null)
      return
    }
    const timer = window.setTimeout(() => {
      void loadWaveform()
    }, WAVEFORM_DELAY_MS)
    return () => window.clearTimeout(timer)
    // eslint 不在工程内；依赖 videoPath 即可。
  }, [videoPath, loadWaveform])

  const closeVideo = useCallback(() => {
    const api = playerApiRef.current
    if (api) {
      void api.playerCommand({ action: 'close' }).catch(() => {})
    }
    setVideoPath(null)
    setWaveform(null)
    pushLog('edit', '已关闭视频', 'dim')
  }, [playerApiRef, pushLog])

  const openSubtitle = useCallback(async () => {
    const result = await pickMediaFile(api, '选择字幕文件')
    if (result.canceled) return
    if (!result.ok || !result.path) {
      pushLog('edit', result.error || '选择字幕失败', 'err')
      return
    }
    const target = result.path
    requestDiscard('替换当前字幕将丢弃未保存改动', () => void loadSubtitleFrom(target))
  }, [api, loadSubtitleFrom, pushLog, requestDiscard])

  /**
   * 导入弹幕 JSON（YouTube live_chat / 标准化 jsonl）。
   * 解析与「每条弹幕 → 字幕条（start=t_ms，显示 4 秒）」在 Python editor-service
   * 的 editor.load 里完成；这里只换原文的载入日志，便于和普通字幕区分。
   */
  const loadDanmakuFrom = useCallback(
    async (path: string) => {
      const current = editorRef.current
      if (!current) {
        pushLog('edit', '[等待] 宿主未提供 edit:load；无法导入弹幕。', 'warn')
        return
      }
      setBusy((previous) => ({ ...previous, load: true }))
      try {
        const result = await editLoad(current, path)
        if (!result.ok) {
          pushLog('edit', '[失败] ' + (result.error?.message || '导入弹幕失败'), 'err')
          return
        }
        applyCues(normalizeCues(result.cues))
        adoptMeta(result.meta)
        adoptStyle(result.style || { ...DEFAULT_ASS_STYLE })
        setStyleDirty(false)
        setDirty(false)
        setSelection([])
        setAnchor(null)
        pushLog(
          'edit',
          `已导入弹幕 ${result.stats.nCues} 条（每条显示 4 秒，可像字幕一样编辑 / 导出）` +
            (result.meta.skippedLines > 0 ? `；跳过 ${result.meta.skippedLines} 条非聊天内容` : ''),
          'ok'
        )
      } finally {
        setBusy((previous) => ({ ...previous, load: false }))
      }
    },
    [adoptMeta, adoptStyle, applyCues, pushLog]
  )

  const importDanmaku = useCallback(async () => {
    const result = await pickMediaFile(api, '选择弹幕 JSON（YouTube live_chat / 标准化 jsonl）', 'danmaku')
    if (result.canceled) return
    if (!result.ok || !result.path) {
      pushLog('edit', result.error || '选择弹幕 JSON 失败', 'err')
      return
    }
    const target = result.path
    if (!/\.(json|jsonl)$/i.test(target)) {
      pushLog('edit', '请选择 .live_chat.json 或 .jsonl 弹幕文件：' + target, 'warn')
      return
    }
    requestDiscard('导入弹幕将替换当前字幕（丢弃未保存改动）', () => void loadDanmakuFrom(target))
  }, [api, loadDanmakuFrom, pushLog, requestDiscard])

  const newSubtitle = useCallback(() => {
    requestDiscard('新建空字幕将丢弃当前改动', () => {
      applyCues([])
      adoptMeta(null)
      adoptStyle({ ...DEFAULT_ASS_STYLE })
      setStyleDirty(false)
      setDirty(false)
      setSelection([])
      setAnchor(null)
      pushLog('edit', '已新建空字幕', 'dim')
    })
  }, [adoptMeta, adoptStyle, applyCues, pushLog, requestDiscard])

  /**
   * 拖入本机路径（DOM drop 解析出的路径，或 mpv 子窗 WM_DROPFILES 报上来的路径）：
   * 按扩展名分发——视频 / 字幕（srt·ass·txt）/ 弹幕 JSON（.json·.jsonl）。
   * 每一条成功或失败都写 edit 日志，拖入无反应时能直接从日志判断事件有没有到。
   */
  const handleDropPaths = useCallback(
    (paths: readonly string[]) => {
      const clean = paths.map((item) => String(item || '').trim()).filter(Boolean)
      if (!clean.length) {
        pushLog('edit', '拖入未取得任何本机文件路径。', 'warn')
        return
      }
      pushLog('edit', `收到拖入 ${clean.length} 个文件：${clean.join('；')}`, 'dim')
      for (const path of clean) {
        const kind = classifyDroppedPath(path)
        if (kind === 'subtitle') {
          requestDiscard('载入字幕将丢弃未保存改动', () => void loadSubtitleFrom(path))
          return
        }
        if (kind === 'danmaku') {
          requestDiscard('载入弹幕将丢弃未保存改动', () => void loadDanmakuFrom(path))
          return
        }
        if (kind === 'video') {
          setVideoPath(path)
          pushLog('edit', '[视频] ' + path, 'dim')
          return
        }
      }
      pushLog('edit', '拖入的文件不是可识别的视频、字幕或弹幕 JSON：' + clean.join('；'), 'warn')
    },
    [loadDanmakuFrom, loadSubtitleFrom, pushLog, requestDiscard]
  )

  const handleDrop = useCallback(
    async (files: readonly File[]) => {
      const resolve = shell?.filePathForDroppedFile
      if (!resolve) {
        pushLog('edit', '拖拽未取得本机路径：请确认应用由 Electron 壳启动。', 'warn')
        return
      }
      const names = files.map((file) => file.name).join('；')
      const paths: string[] = []
      for (const file of files) {
        const path = resolve(file).trim()
        if (path) paths.push(path)
      }
      if (!paths.length) {
        pushLog(
          'edit',
          `拖入文件未取到本机路径（${names || '未知文件'}）：请从资源管理器中直接拖入，或改用工具栏「导入弹幕 JSON」按钮。`,
          'warn'
        )
        return
      }
      handleDropPaths(paths)
    },
    [handleDropPaths, pushLog, shell]
  )

  /* ---------------- 保存 / 导出 ---------------- */

  const [exportOpen, setExportOpen] = useState<false | 'choice' | 'save' | 'export-srt' | 'export-ass'>(false)
  const openExport = useCallback((mode: 'choice' | 'save' | 'export-srt' | 'export-ass') => {
    setExportOpen(mode)
  }, [])
  const closeExport = useCallback(() => setExportOpen(false), [])

  const saveTo = useCallback(
    async (
      file: string,
      mode: 'save' | 'export-srt' | 'export-ass',
      speakerMode: 'merged' | 'split' = 'merged'
    ): Promise<void> => {
      const current = editorRef.current
      const trimmed = file.trim()
      if (!current) {
        pushLog('edit', '[等待] 宿主未提供 edit:save；本次未写出。', 'warn')
        return
      }
      if (!/^[A-Za-z]:[\\/]/.test(trimmed) && !trimmed.startsWith('\\\\') && !trimmed.startsWith('/')) {
        pushLog('edit', '目标必须使用绝对路径', 'warn')
        return
      }
      if (mode !== 'export-ass' && !/\.srt$/i.test(trimmed)) {
        pushLog('edit', 'SRT 目标必须使用 .srt 扩展名', 'warn')
        return
      }
      if (mode === 'export-ass' && !/\.ass$/i.test(trimmed)) {
        pushLog('edit', 'ASS 目标必须使用 .ass 扩展名', 'warn')
        return
      }
      if (!cuesRef.current.length) {
        pushLog('edit', '当前没有可保存的字幕', 'warn')
        return
      }
      const sourceMeta = metaRef.current
      const persist = styleDirty && Boolean(styleRef.current)
      setBusy((previous) => ({ ...previous, save: true }))
      try {
        const result = await editSave(current, {
          file: trimmed,
          cues: cuesRef.current,
          meta: {
            newline: sourceMeta?.newline ?? '\r\n',
            hasBom: sourceMeta?.hasBom ?? false
          },
          mode,
          speakerMode,
          ...(styleRef.current ? { style: styleRef.current } : {}),
          persistStyle: persist
        })
        if (!result.ok) {
          pushLog('edit', '[失败] ' + (result.error?.message || '写出字幕失败'), 'err')
          return
        }
        for (const entry of result.files) {
          pushLog(
            'edit',
            `${mode === 'save' ? '[已保存]' : '[已导出]'} ${entry.path}（${entry.nCues} 条，${entry.bytes} 字节）`,
            'ok'
          )
        }
        if (result.bakCreated) pushLog('edit', '首次覆盖，已留 .bak 备份', 'dim')
        if (mode === 'save') {
          adoptMeta({
            encoding: sourceMeta?.encoding ?? 'utf-8',
            newline: sourceMeta?.newline ?? '\r\n',
            hasBom: sourceMeta?.hasBom ?? false,
            path: trimmed,
            skippedLines: sourceMeta?.skippedLines ?? 0
          })
          setDirty(false)
        }
        if (persist) setStyleDirty(false)
      } finally {
        setBusy((previous) => ({ ...previous, save: false }))
      }
    },
    [adoptMeta, pushLog, styleDirty]
  )
  const saveToRef = useRef(saveTo)
  saveToRef.current = saveTo

  const save = useCallback(async () => {
    if (!cuesRef.current.length) {
      pushLog('edit', '当前没有可保存的字幕', 'warn')
      return
    }
    const path = metaRef.current?.path
    // 弹幕 JSON 导入等非 SRT 来源没有可原地覆盖的 .srt：直接进另存为，
    // 避免 Ctrl+S 撞「SRT 目标必须使用 .srt 扩展名」的校验。
    if (!path || !/\.srt$/i.test(path)) {
      setExportOpen('save')
      return
    }
    await saveToRef.current(path, 'save')
  }, [pushLog])

  /* ---------------- 编辑操作（落库 + 文案照行为清单） ---------------- */

  const splitAt = useCallback(
    async (ms: number) => {
      const selectionNow = selection
      // 优先切「选中且播放头落在里面」的条；没有选区就切播放头所在的那条——
      // Ctrl+K 在打轴时绝大多数情况都没有选区，要求先选中等于让快捷键失灵。
      let index = selectionNow.find((i) => {
        const cue = cuesRef.current[i]
        return cue && ms > cue.startMs && ms < cue.endMs
      })
      if (index === undefined) {
        const hit = indexAtMs(cuesRef.current, ms)
        if (hit < 0) {
          pushLog('edit', '播放头不在任何字幕内，无法切分', 'warn')
          return
        }
        index = hit
      }
      const result = await enqueueTransform({ type: 'split', index, atMs: Math.round(ms) })
      if (result?.ok && result.changed) selectOnly(index)
    },
    [enqueueTransform, pushLog, selectOnly, selection]
  )

  const mergeSelected = useCallback(async () => {
    if (selection.length < 2) {
      pushLog('edit', '合并需要选中至少两条', 'warn')
      return
    }
    const first = Math.min(...selection)
    await enqueueTransform({ type: 'merge', indices: [...selection].sort((a, b) => a - b) })
    selectOnly(first)
  }, [enqueueTransform, pushLog, selectOnly, selection])

  const deleteSelected = useCallback(async () => {
    if (!selection.length) {
      pushLog('edit', '没有选中的条目', 'warn')
      return
    }
    const count = selection.length
    await enqueueTransform(
      { type: 'delete', indices: [...selection].sort((a, b) => a - b) },
      { okLog: `已删除 ${count} 条（Ctrl+Z 可撤销）` }
    )
    clearSelection()
  }, [clearSelection, enqueueTransform, pushLog, selection])

  const insertAtPlayhead = useCallback(async () => {
    const result = await enqueueTransform({
      type: 'insert',
      atMs: Math.round(positionRef.current)
    })
    if (result?.ok && result.changed && result.extra && typeof result.extra.index === 'number') {
      selectOnly(result.extra.index)
    }
  }, [enqueueTransform, selectOnly])

  const takeBoundary = useCallback(
    async (which: 'start' | 'end') => {
      if (!selection.length) {
        pushLog('edit', '先选中一条字幕', 'warn')
        return
      }
      const index = selection[0]
      await enqueueTransform({
        type: 'set-boundary',
        index,
        which,
        ms: Math.round(positionRef.current)
      })
    },
    [enqueueTransform, pushLog, selection]
  )

  // 表格单元格提交：按 index 改起点/终点（服务标签「改起点」「改终点」）。
  const setCueBoundary = useCallback(
    async (index: number, which: 'start' | 'end', ms: number) => {
      await enqueueTransform({ type: 'set-boundary', index, which, ms })
    },
    [enqueueTransform]
  )

  // 表格文本提交：transform 联合无 set-text 原语（契约裁剪）——文本属交互态，
  // 本地快照压栈（label「改文本」）+ dirty，随 save 落盘。
  const setCueText = useCallback(
    (index: number, text: string) => {
      const previous = cuesRef.current
      const cue = previous[index]
      if (!cue || cue.text === text) return
      pushUndo('改文本', previous)
      const next = previous.map((item, i) => (i === index ? { ...item, text } : item))
      applyCues(next)
      setDirty(true)
      pushLog('edit', '改文本', 'dim')
    },
    [applyCues, pushLog, pushUndo]
  )

  const shiftSelected = useCallback(
    async (deltaMs: number) => {
      if (!selection.length) {
        pushLog('edit', '先选中要平移的条目', 'warn')
        return
      }
      await enqueueTransform({
        type: 'shift',
        indices: [...selection].sort((a, b) => a - b),
        deltaMs
      })
    },
    [enqueueTransform, pushLog, selection]
  )

  /* ---------------- 样式（POS_KEYS 语义） ---------------- */

  const updateStyle = useCallback((patch: Partial<AssStyle>) => {
    setStyle((previous) => {
      const base = previous ?? { ...DEFAULT_ASS_STYLE }
      const next: AssStyle = { ...base, ...patch }
      const touchesPosKeys = POS_KEYS.some((key) => key in patch)
      if (touchesPosKeys && patch.pos_x === undefined && patch.pos_y === undefined) {
        next.pos_x = null
        next.pos_y = null
      }
      styleRef.current = next
      return next
    })
    setStyleDirty(true)
  }, [])

  /* ---------------- 内嵌字幕 ---------------- */

  const [composeInputs, setComposeInputs] = useState<ComposeInputs>({
    video: '',
    sub: '',
    audio: '',
    mode: 'soft',
    outDir: '',
    outName: ''
  })
  const [composeStatus, setComposeStatus] = useState<ComposeStatus>({
    phase: 'idle',
    pct: 0,
    label: '等待输入'
  })

  useEffect(() => {
    // 换视频后文件名回到自动值（<新视频名>.composed.<mp4|mkv>），避免沿用上一个视频的手填名。
    setComposeInputs((previous) => ({ ...previous, video: videoPath ?? '', outName: '' }))
  }, [videoPath])

  useEffect(() => {
    setComposeInputs((previous) => ({ ...previous, sub: metaRef.current?.path ?? '' }))
  }, [meta])

  const setComposeInput = useCallback((patch: Partial<ComposeInputs>) => {
    setComposeInputs((previous) => ({ ...previous, ...patch }))
  }, [])

  const runComposeAction = useCallback(async () => {
    const inputs = composeInputs
    const fail = (message: string): void => {
      setComposeStatus({ phase: 'failed', pct: 0, label: '合成失败', message })
      pushLog('compose', '[失败] ' + message, 'err')
    }
    setBusy((previous) => ({ ...previous, compose: true }))
    setComposeStatus({ phase: 'running', pct: 0, label: '正在合成…' })
    try {
      let effective: ComposeInputs = inputs
      if (inputs.mode === 'burn') {
        // 硬字幕：compose 对 .srt 只会套 compose-core 里写死的默认白字小号样式，
        // 所以先用编辑服务（与预览同一份 render_ass）把「当前 cues + 当前样式」
        // 渲染成一份临时 ASS，再交给 compose:run 烧录（.ass → subtitles=sub.ass）。
        const currentEditor = editorRef.current
        const cuesNow = cuesRef.current
        if (!currentEditor) {
          fail('宿主未提供 edit:save，无法生成硬字幕 ASS')
          return
        }
        if (!cuesNow.length) {
          fail('当前没有可烧录的字幕')
          return
        }
        const base = metaRef.current?.path || videoPath || inputs.video
        const tempAss = buildEditorBurnAssPath(base, Date.now())
        if (!tempAss) {
          fail('无法确定临时 ASS 的位置：请先打开字幕或视频')
          return
        }
        const sourceMeta = metaRef.current
        pushLog('compose', '[硬字幕] 按当前编辑内容 + 当前样式渲染临时 ASS：' + tempAss, 'dim')
        const saved = await editSave(currentEditor, {
          file: tempAss,
          cues: cuesNow,
          meta: {
            newline: sourceMeta?.newline ?? '\r\n',
            hasBom: sourceMeta?.hasBom ?? false
          },
          mode: 'export-ass',
          speakerMode: 'merged',
          ...(styleRef.current ? { style: styleRef.current } : {}),
          // 临时 ASS 只为烧录，不回写 subtitle_style.json
          persistStyle: false
        })
        if (!saved.ok) {
          fail('硬字幕 ASS 生成失败：' + (saved.error?.message || '写出字幕失败'))
          return
        }
        effective = { ...inputs, sub: tempAss, removeSubAfter: true }
      }
      const status = await runCompose(api, effective)
      setComposeStatus(status)
      if (status.phase === 'success') pushLog('compose', '[完成] ' + (status.result?.out || ''), 'ok')
      else pushLog('compose', '[失败] ' + (status.message || '合成失败'), 'err')
    } finally {
      setBusy((previous) => ({ ...previous, compose: false }))
    }
  }, [api, composeInputs, pushLog, videoPath])

  /* ---------------- 服务事件（scope=edit 复用 subtitle:log/progress） ---------------- */

  useEffect(() => {
    const offLog = events.onLog((payload) => {
      if (payload.scope === 'edit' || payload.scope === 'compose') {
        pushLog(payload.scope, payload.text, payload.level)
      }
    })
    const offProgress = events.onProgress((payload) => {
      if (payload.scope === 'edit') {
        setWaveProgress({ pct: payload.pct, label: payload.label })
      }
    })
    return () => {
      offLog()
      offProgress()
    }
  }, [events, pushLog])

  const stats = useMemo(() => computeDisplayStats(cues), [cues])
  const speakers = useMemo(() => speakerCount(cues), [cues])

  return {
    editorReady: Boolean(editor),
    composeReady,
    cues,
    meta,
    style,
    stats,
    speakers,
    dirty,
    styleDirty,
    busy,
    canUndo: undoTop !== null,
    canRedo: redoTop !== null,
    undoLabel: undoTop?.label ?? null,
    redoLabel: redoTop?.label ?? null,
    selection,
    anchor,
    setAnchor,
    positionMs,
    durationMs,
    fps,
    playing,
    playerStatus,
    playerError,
    aspect,
    playerDurationMs,
    speed,
    reportVideoRect,
    setSpeed,
    follow,
    setFollow: setFollowState,
    pxPerSec,
    offsetMs,
    setView,
    viewportWidth,
    setViewportWidth,
    waveform,
    waveProgress,
    videoPath,
    logs,
    composeInputs,
    setComposeInput,
    composeStatus,
    exportOpen,
    openExport,
    closeExport,
    pushLog,
    openVideo,
    closeVideo,
    openSubtitle,
    importDanmaku,
    newSubtitle,
    handleDrop,
    handleDropPaths,
    discardOpen: pendingDiscard !== null,
    discardLabel: pendingDiscard?.label ?? '',
    confirmDiscard,
    cancelDiscard,
    save,
    saveTo,
    enqueueTransform,
    undo,
    redo,
    beginDrag,
    commitDrag,
    applyDragCommit,
    selectOnly,
    ctrlSelect,
    rangeSelect,
    bandSelect,
    selectAll,
    clearSelection,
    splitAt,
    mergeSelected,
    deleteSelected,
    insertAtPlayhead,
    takeBoundary,
    setCueBoundary,
    setCueText,
    shiftSelected,
    playPause,
    stepFrame,
    nudgePosition,
    seek,
    gotoCue,
    updateStyle,
    runCompose: runComposeAction
  }
}
