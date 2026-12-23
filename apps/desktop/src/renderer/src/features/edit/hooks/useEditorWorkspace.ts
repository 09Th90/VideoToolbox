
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
import type { PlayerCommandResult } from '../../../../../shared/contracts/editor'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  PlayerRectPayload,
  PlayerStatePayload
} from '../../../../../shared/player-contract'
import type { FeatureEventsApi, FeatureShellContext } from '../../../app/feature-types'
import { requestCloseGuard } from '../../../app/close-guard'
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
  PreviewTrack,
  SubtitleTrack,
  WaveformState
} from '../types'
import {
  DEFAULT_ASS_STYLE,
  POS_KEYS,
  baseName,
  buildEditorBurnAssPath,
  classifyDroppedPath,
  computeDisplayStats,
  copyCues,
  cuesEndMs,
  indexAtMs,
  normalizeCues,
  speakerCount
} from '../model'
import {
  clampPlayerSpeed,
  useEditorPlayback,
  type PlayerStatus
} from './useEditorPlayback'
import { useEditorHistory } from './useEditorHistory'

export {
  PLAYER_SPEEDS,
  clampPlayerSpeed,
  describePlayerStatus,
  firstFrameArrived,
  isLatePosition,
  isStepTransient
} from './useEditorPlayback'
export type { PlayerStatus } from './useEditorPlayback'

const UNDO_DEPTH = 100
const LOG_LIMIT = 300
const DEFAULT_FRAME_MS = 1000 / 30

const SEEK_MERGE_MS = 33
const WAVEFORM_DELAY_MS = 2500

const TRACK_COLORS = ['#45c877', '#38bdf8', '#f59e0b', '#a78bfa', '#fb7185', '#2dd4bf']

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface EditorWorkspace {
  editorReady: boolean
  composeReady: boolean
  tracks: SubtitleTrack[]
  activeTrackId: string | null
  previewCues: EditorCue[]
  previewTracks: PreviewTrack[]
  selectTrack: (trackId: string) => void
  toggleTrackVisible: (trackId: string) => void
  removeTrack: (trackId: string) => void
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

  /* ---------------- 多轨字幕分层状态 ---------------- */
  const [tracks, setTracks] = useState<SubtitleTrack[]>([])
  const tracksRef = useRef<SubtitleTrack[]>([])
  const [activeTrackId, setActiveTrackId] = useState<string | null>(null)
  const activeTrackIdRef = useRef<string | null>(null)

  const setTracksSynced = useCallback((next: SubtitleTrack[]) => {
    tracksRef.current = next
    setTracks(next)
  }, [])

  const flushActiveTrack = useCallback((): SubtitleTrack[] => {
    const id = activeTrackIdRef.current
    const current = tracksRef.current
    if (!id) return current
    const idx = current.findIndex((t) => t.id === id)
    if (idx < 0) return current
    const nextMeta = metaRef.current
    const updated: SubtitleTrack = {
      ...current[idx],
      cues: cuesRef.current,
      meta: nextMeta,
      style: styleRef.current ?? { ...DEFAULT_ASS_STYLE },
      dirty: dirtyRef.current,
      styleDirty: styleDirtyRef.current,
      name: nextMeta?.path ? baseName(nextMeta.path) : current[idx].name
    }
    const nextList = current.slice()
    nextList[idx] = updated
    tracksRef.current = nextList
    return nextList
  }, [])

  // 把激活轨的实时编辑态同步回 tracks，保证时间轴与 previewCues 实时一致。
  useEffect(() => {
    const id = activeTrackIdRef.current
    if (!id) return
    setTracks((prev) => {
      const idx = prev.findIndex((t) => t.id === id)
      if (idx < 0) return prev
      const target = prev[idx]
      const nextStyle = style ?? target.style
      const nextName = meta?.path ? baseName(meta.path) : target.name
      if (
        target.cues === cues &&
        target.meta === meta &&
        target.style === nextStyle &&
        target.dirty === dirty &&
        target.styleDirty === styleDirty &&
        target.name === nextName
      ) {
        return prev
      }
      const nextList = prev.slice()
      nextList[idx] = {
        ...target,
        cues,
        meta,
        style: nextStyle,
        dirty,
        styleDirty,
        name: nextName
      }
      tracksRef.current = nextList
      return nextList
    })
  }, [cues, meta, style, dirty, styleDirty, activeTrackId])

  // 所有可见轨道合并为画面预览字幕（按 startMs 排序；单轨时零拷贝）。
  const previewCues = useMemo(() => {
    const visible = tracks.filter((t) => t.visible && t.cues.length > 0)
    if (visible.length === 0) return []
    if (visible.length === 1) return visible[0].cues
    const merged: EditorCue[] = []
    for (const track of visible) {
      for (const cue of track.cues) merged.push(cue)
    }
    merged.sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.endMs - b.endMs))
    return merged
  }, [tracks])
  const previewCuesRef = useRef<EditorCue[]>([])
  previewCuesRef.current = previewCues

  // 多轨预览：每个可见轨道各自携带 cues + 自己的样式（弹幕 / 字幕 / 多字幕轨互不串样式）。
  // 激活轨取实时编辑态，避免等同步 effect 跑完预览才更新。
  const previewTracks = useMemo<PreviewTrack[]>(() => {
    const out: PreviewTrack[] = []
    for (const track of tracks) {
      if (!track.visible) continue
      const isActive = track.id === activeTrackId
      const trackCues = isActive ? cues : track.cues
      if (!trackCues.length) continue
      const trackStyle = (isActive ? style : null) ?? track.style
      out.push({ id: track.id, kind: track.kind, cues: trackCues, style: trackStyle })
    }
    return out
  }, [tracks, activeTrackId, cues, style])
  const previewTracksRef = useRef<PreviewTrack[]>([])
  previewTracksRef.current = previewTracks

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

  /* ---------------- 播放器会话子域（useEditorPlayback） ---------------- */
  const {
    playerStatus,
    playerError,
    aspect,
    playerDurationMs,
    speed,
    setSpeedState,
    fps,
    fpsRef,
    follow,
    followRef,
    setFollowState,
    statusRef,
    playerErrorRef,
    lastSeekAtRef,
    lastStepAtRef,
    seekTimerRef
  } = useEditorPlayback({
    playerApiRef,
    videoPath,
    cues,
    previewCues,
    previewTracks,
    style,
    cuesRef,
    previewCuesRef,
    previewTracksRef,
    styleRef,
    positionRef,
    setPositionMs,
    playingRef,
    setPlaying,
    pushLog
  })
  /* ---------------- 脏退出 / 替换确认（P6-4） ---------------- */

  /** 只有确实存在可保存的字幕内容（任一轨道有条目或已打开文件）且有真实未保存改动时，才需要拦截丢弃确认。 */
  const hasUnsavedWork = useCallback(() => {
    const activeHasDoc = cuesRef.current.length > 0 || Boolean(metaRef.current?.path)
    if (activeHasDoc && (dirtyRef.current || styleDirtyRef.current)) return true
    return tracksRef.current.some(
      (t) =>
        t.id !== activeTrackIdRef.current &&
        (t.cues.length > 0 || Boolean(t.meta?.path)) &&
        (t.dirty || t.styleDirty)
    )
  }, [])

  const requestDiscard = useCallback((label: string, run: () => void | Promise<void>) => {
    if (hasUnsavedWork()) {
      setPendingDiscard({ label, run })
      return
    }
    void run()
  }, [hasUnsavedWork])

  const confirmDiscard = useCallback(() => {
    const pending = pendingDiscardRef.current
    setPendingDiscard(null)
    if (pending) void pending.run()
  }, [])

  const cancelDiscard = useCallback(() => {
    setPendingDiscard(null)
  }, [])

  // 窗口关闭拦截：脏状态下 beforeunload 拦下关闭，确认框交给壳层（任意页面都可见）。
  // 确认后 closeWindowNow() 置旁路标记再关窗；取消则留在页面。
  // 页面切换不拦（积木常驻、状态不丢）。
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (window.__playerCloseBypass) return
      if (hasUnsavedWork()) {
        event.preventDefault()
        event.returnValue = ''
        // 不能弹在本页内部的 pendingDiscard 里：切到别的页面后本页 display:none，
        // 对话框会跟着消失，而 beforeunload 仍拦着关窗——表现就是「点 × 没反应」。
        requestCloseGuard({ label: '关闭窗口将丢弃未保存改动', confirm: () => closeWindowNow() })
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [hasUnsavedWork])

/* ---------------- 撤销 / 重做子域（useEditorHistory） ---------------- */
  const { undoTop, redoTop, pushUndo, undo, redo } = useEditorHistory({
    cuesRef,
    applyCues,
    setDirty,
    pushLog
  })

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
    const fromCues = cuesEndMs(previewCues.length ? previewCues : cues) + 5000
    // 有真实媒体时长时以 player duration 为准；无视频退回波形 / SRT 时长。
    if (fromPlayer > 0) return Math.max(fromPlayer, positionMs)
    return Math.max(fromMedia, fromCues, positionMs)
  }, [playerDurationMs, waveform, previewCues, cues, positionMs])

  const seek = useCallback(
    (ms: number) => {
      const clamped = Math.min(Math.max(0, ms), Math.max(durationMs, 0))
      seekInternal(clamped)
      const now = Date.now()
      const isScrubbing = now - lastSeekAtRef.current < 180
      lastSeekAtRef.current = now
      // 连续拖动大文件时先走关键帧快速寻址（exact: false）降低解码负载，
      // 停顿后再补一次 exact: true 精确定位，兼顾拖拽流畅度与打轴帧精度。
      if (seekTimerRef.current) clearTimeout(seekTimerRef.current)
      if (isScrubbing) {
        const apiNow = playerApiRef.current
        if (apiNow && statusRef.current === 'ready') {
          void apiNow.playerCommand({ action: 'seek', ms: clamped, exact: false }).catch(() => {})
        }
      }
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
      }, isScrubbing ? 120 : SEEK_MERGE_MS)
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

  /* ---------------- 多轨管理与打开 / 关闭 / 拖拽 ---------------- */

  const activateTrack = useCallback(
    (track: SubtitleTrack) => {
      activeTrackIdRef.current = track.id
      setActiveTrackId(track.id)
      applyCues(track.cues)
      adoptMeta(track.meta)
      adoptStyle(track.style)
      dirtyRef.current = track.dirty
      setDirty(track.dirty)
      styleDirtyRef.current = track.styleDirty
      setStyleDirty(track.styleDirty)
      setSelection([])
      setAnchor(null)
    },
    [adoptMeta, adoptStyle, applyCues]
  )

  const selectTrack = useCallback(
    (trackId: string) => {
      if (trackId === activeTrackIdRef.current) return
      const flushed = flushActiveTrack()
      setTracksSynced(flushed)
      const target = flushed.find((t) => t.id === trackId)
      if (!target) return
      activateTrack(target)
      pushLog('edit', `已切换轨道：${target.name}（${target.cues.length} 条）`, 'dim')
    },
    [activateTrack, flushActiveTrack, pushLog, setTracksSynced]
  )

  const toggleTrackVisible = useCallback(
    (trackId: string) => {
      const flushed = flushActiveTrack()
      const nextList = flushed.map((t) => (t.id === trackId ? { ...t, visible: !t.visible } : t))
      setTracksSynced(nextList)
    },
    [flushActiveTrack, setTracksSynced]
  )

  const removeTrackNow = useCallback(
    (trackId: string) => {
      const flushed = flushActiveTrack()
      const nextList = flushed.filter((t) => t.id !== trackId)
      setTracksSynced(nextList)
      if (activeTrackIdRef.current === trackId) {
        if (nextList.length > 0) {
          activateTrack(nextList[nextList.length - 1])
        } else {
          activeTrackIdRef.current = null
          setActiveTrackId(null)
          applyCues([])
          adoptMeta(null)
          adoptStyle({ ...DEFAULT_ASS_STYLE })
          dirtyRef.current = false
          setDirty(false)
          styleDirtyRef.current = false
          setStyleDirty(false)
          setSelection([])
          setAnchor(null)
        }
      }
      pushLog('edit', `已移除轨道（剩余 ${nextList.length} 轨）`, 'dim')
    },
    [activateTrack, adoptMeta, adoptStyle, applyCues, flushActiveTrack, pushLog, setTracksSynced]
  )

  const removeTrack = useCallback(
    (trackId: string) => {
      const flushed = flushActiveTrack()
      const target = flushed.find((t) => t.id === trackId)
      if (!target) return
      if ((target.dirty || target.styleDirty) && (target.cues.length > 0 || target.meta?.path)) {
        requestDiscard(`移除轨道「${target.name}」将丢弃未保存改动`, () => removeTrackNow(trackId))
        return
      }
      removeTrackNow(trackId)
    },
    [flushActiveTrack, removeTrackNow, requestDiscard]
  )

  const addLoadedTrack = useCallback(
    (kind: 'subtitle' | 'danmaku', path: string, normalized: EditorCue[], loadedMeta: EditorMeta, loadedStyle: AssStyle) => {
      const flushed = flushActiveTrack()
      const existing = flushed.find((t) => t.meta?.path && t.meta.path.toLowerCase() === path.toLowerCase())
      if (existing) {
        setTracksSynced(flushed)
        activateTrack(existing)
        pushLog('edit', `该文件已在轨道中，已切换至：${existing.name}`, 'info')
        return existing
      }
      const newTrack: SubtitleTrack = {
        id: `trk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: baseName(path),
        kind,
        cues: normalized,
        meta: loadedMeta,
        style: loadedStyle,
        dirty: false,
        styleDirty: false,
        visible: true,
        color: TRACK_COLORS[flushed.length % TRACK_COLORS.length]
      }
      const nextList = [...flushed, newTrack]
      setTracksSynced(nextList)
      activateTrack(newTrack)
      return newTrack
    },
    [activateTrack, flushActiveTrack, pushLog, setTracksSynced]
  )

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
        const track = addLoadedTrack(
          'subtitle',
          path,
          normalizeCues(result.cues),
          result.meta,
          result.style || { ...DEFAULT_ASS_STYLE }
        )
        const newlineLabel = result.meta.newline === '\r\n' ? 'CRLF' : 'LF'
        pushLog(
          'edit',
          `[新轨道] 已载入 ${track.name}（${result.stats.nCues} 条，编码 ${result.meta.encoding}，换行 ${newlineLabel}，当前共 ${tracksRef.current.length} 轨）` +
            (result.meta.skippedLines > 0 ? `；跳过 ${result.meta.skippedLines} 行无法识别的内容` : ''),
          'ok'
        )
      } finally {
        setBusy((previous) => ({ ...previous, load: false }))
      }
    },
    [addLoadedTrack, pushLog]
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
    void loadSubtitleFrom(result.path)
  }, [api, loadSubtitleFrom, pushLog])

  /**
   * 导入弹幕 JSON（YouTube live_chat / 标准化 jsonl）。
   * 每个文件自动新建一条独立轨道，不覆盖已有字幕，也不弹放弃改动确认。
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
        const track = addLoadedTrack(
          'danmaku',
          path,
          normalizeCues(result.cues),
          result.meta,
          result.style || { ...DEFAULT_ASS_STYLE }
        )
        pushLog(
          'edit',
          `[新轨道] 已导入弹幕 ${track.name}（${result.stats.nCues} 条，当前共 ${tracksRef.current.length} 轨）` +
            (result.meta.skippedLines > 0 ? `；跳过 ${result.meta.skippedLines} 条非聊天内容` : ''),
          'ok'
        )
      } finally {
        setBusy((previous) => ({ ...previous, load: false }))
      }
    },
    [addLoadedTrack, pushLog]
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
    void loadDanmakuFrom(target)
  }, [api, loadDanmakuFrom, pushLog])

  const newSubtitle = useCallback(() => {
    const flushed = flushActiveTrack()
    const emptyTrack: SubtitleTrack = {
      id: `trk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: `新建字幕 ${flushed.length + 1}`,
      kind: 'subtitle',
      cues: [],
      meta: null,
      style: { ...DEFAULT_ASS_STYLE },
      dirty: false,
      styleDirty: false,
      visible: true,
      color: TRACK_COLORS[flushed.length % TRACK_COLORS.length]
    }
    setTracksSynced([...flushed, emptyTrack])
    activateTrack(emptyTrack)
    pushLog('edit', `已新建独立轨道：${emptyTrack.name}`, 'dim')
  }, [activateTrack, flushActiveTrack, pushLog, setTracksSynced])

  /**
   * 拖入本机路径（DOM drop 解析出的路径，或 mpv 子窗 WM_DROPFILES 报上来的路径）：
   * 按扩展名分发——视频 / 字幕（srt·ass·txt）/ 弹幕 JSON（.json·.jsonl）。
   * 支持一次拖入多个字幕/弹幕文件，每个文件自动新建独立轨道，不再弹放弃改动弹窗。
   */
  const handleDropPaths = useCallback(
    (paths: readonly string[]) => {
      const clean = paths.map((item) => String(item || '').trim()).filter(Boolean)
      if (!clean.length) {
        pushLog('edit', '拖入未取得任何本机文件路径。', 'warn')
        return
      }
      pushLog('edit', `收到拖入 ${clean.length} 个文件：${clean.join('；')}`, 'dim')
      const subPaths: string[] = []
      const dmPaths: string[] = []
      let videoToLoad: string | null = null
      for (const path of clean) {
        const kind = classifyDroppedPath(path)
        if (kind === 'subtitle') subPaths.push(path)
        else if (kind === 'danmaku') dmPaths.push(path)
        else if (kind === 'video' && !videoToLoad) videoToLoad = path
      }
      if (videoToLoad) {
        setVideoPath(videoToLoad)
        pushLog('edit', '[视频] ' + videoToLoad, 'dim')
      }
      if (subPaths.length || dmPaths.length) {
        void (async () => {
          for (const path of subPaths) await loadSubtitleFrom(path)
          for (const path of dmPaths) await loadDanmakuFrom(path)
        })()
        return
      }
      if (!videoToLoad) {
        pushLog('edit', '拖入的文件不是可识别的视频、字幕或弹幕 JSON：' + clean.join('；'), 'warn')
      }
    },
    [loadDanmakuFrom, loadSubtitleFrom, pushLog]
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
      const exportTracks =
        mode === 'export-ass'
          ? previewTracksRef.current
              .map((track) => ({ cues: track.cues, style: track.style, kind: track.kind }))
              .filter((track) => track.cues.some((cue) => cue.text.trim().length > 0))
          : []
      if (mode === 'export-ass' ? !exportTracks.length && !cuesRef.current.length : !cuesRef.current.length) {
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
          ...(exportTracks.length ? { tracks: exportTracks } : {}),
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
    const base = styleRef.current ?? { ...DEFAULT_ASS_STYLE }
    const next: AssStyle = { ...base, ...patch }
    const touchesPosKeys = POS_KEYS.some((key) => key in patch)
    if (touchesPosKeys && patch.pos_x === undefined && patch.pos_y === undefined) {
      next.pos_x = null
      next.pos_y = null
    }
    const keys = Object.keys(next) as Array<keyof AssStyle>
    const changed = keys.some((key) => {
      const a = base[key]
      const b = next[key]
      if (typeof a === 'string' && typeof b === 'string' && (key === 'color' || key === 'outline_color' || key === 'back_color')) {
        return a.trim().toUpperCase() !== b.trim().toUpperCase()
      }
      return a !== b
    })
    if (!changed) return
    styleRef.current = next
    setStyle(next)
    setStyleDirty(true)
  }, [])

  /* ---------------- 内嵌字幕 ---------------- */

  const COMPOSE_OUT_DIR_KEY = 'vt.edit.compose.outDir.v1'
  const [composeInputs, setComposeInputs] = useState<ComposeInputs>(() => {
    let savedOutDir = ''
    try {
      savedOutDir = window.localStorage.getItem(COMPOSE_OUT_DIR_KEY) ?? ''
    } catch {
      savedOutDir = ''
    }
    return {
      video: '',
      sub: '',
      audio: '',
      mode: 'soft',
      outDir: savedOutDir,
      outName: ''
    }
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
    if ('outDir' in patch) {
      const nextDir = (patch.outDir ?? '').trim()
      try {
        if (nextDir) window.localStorage.setItem(COMPOSE_OUT_DIR_KEY, nextDir)
        else window.localStorage.removeItem(COMPOSE_OUT_DIR_KEY)
      } catch {
        // localStorage 不可用时不阻断编辑
      }
    }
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
        // 所有可见轨道按各自独立样式一起烧录（弹幕轨 / 字幕轨 / 多字幕轨互不串样式）
        const burnTracks = previewTracksRef.current
          .map((track) => ({ cues: track.cues, style: track.style, kind: track.kind }))
          .filter((track) => track.cues.some((cue) => cue.text.trim().length > 0))
        if (!burnTracks.length) {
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
        pushLog('compose', '[硬字幕] 按当前编辑内容 + 每条轨道的独立样式渲染临时 ASS：' + tempAss, 'dim')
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
          tracks: burnTracks,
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
      } else if (payload.scope === 'compose') {
        setComposeStatus((previous) =>
          previous.phase === 'running'
            ? {
                ...previous,
                pct: payload.pct,
                label: payload.label ? `${payload.label} ${payload.pct}%` : `正在合成… ${payload.pct}%`
              }
            : previous
        )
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
    tracks,
    activeTrackId,
    previewCues,
    previewTracks,
    selectTrack,
    toggleTrackVisible,
    removeTrack,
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
