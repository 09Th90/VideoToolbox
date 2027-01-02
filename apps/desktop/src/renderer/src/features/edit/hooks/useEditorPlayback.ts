
/**
 * 编辑工作区 · 播放器子域 Hook。
 *
 * 负责播放器会话状态机（idle/loading/ready/failed/unavailable）、状态帧接入、
 * seek/step 时序窗口、首帧看门狗、预览字幕合并下发与卸载收口。
 * 编排层 useEditorWorkspace 只保留组合与其它子域（cues/拖拽/打开保存）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { PlayerStatePayload } from '../../../../../shared/player-contract'
import { getPlayerControls, resolvePlayerApi } from '../api'
import type { AssStyle, EditLogScope, EditorCue, PreviewTrack } from '../types'

type PlayerBridge = NonNullable<ReturnType<typeof resolvePlayerApi>>

/* ---------------- 播放器时序窗口（P6-3 口径） ---------------- */

/** seek 本地立即落地后，合并下发命令的防抖窗口。 */
export const SEEK_MERGE_MS = 33
/** seek 后的防回跳窗口：窗口内且未播放时，忽略迟到的 position 帧。 */
export const SEEK_GUARD_MS = 250
/** step 后的瞬变忽略窗口：步进瞬间 daemon 可能回推旧 pause 状态。 */
export const STEP_TRANSIENT_MS = 150
/** load 受理后等待首帧（loaded:true 且 positionMs>=0）的超时上限：超时落 failed，绝不伪造 ready。 */
export const PLAYER_READY_TIMEOUT_MS = 15000
/** 预览字幕挂载失败的相同文案上报节流窗口（防连续打字反复弹错）。 */
export const SUB_PUSH_ERROR_THROTTLE_MS = 10000
/** 预览字幕下推的合并窗口：cues/style 变更 260ms 合并一次。 */
export const SUB_PUSH_DELAY_MS = 260

/** 冻结倍速集合（0.5 / 1 / 1.5 / 2）；其余值归一到 1。 */
export const PLAYER_SPEEDS = [0.5, 1, 1.5, 2] as const

/** 播放器会话状态机；不伪造 ready：失败 / 桥缺失只能落到 failed / unavailable。 */
export type PlayerStatus = 'idle' | 'loading' | 'ready' | 'failed' | 'unavailable'

/** 倍速钳制到冻结集合；非法值归一到 1。 */
export function clampPlayerSpeed(rate: number): number {
  const candidate = Math.round(rate * 100) / 100
  return (PLAYER_SPEEDS as readonly number[]).includes(candidate) ? candidate : 1
}

/** 首帧判定：仅当明确归属当前媒体（loaded === true）且 positionMs >= 0 时算首帧；清零/过渡帧不算。 */
export function firstFrameArrived(payload: PlayerStatePayload): boolean {
  return payload.loaded === true && typeof payload.positionMs === 'number' && payload.positionMs >= 0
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

export interface UseEditorPlaybackOptions {
  playerApiRef: { current: PlayerBridge | null }
  videoPath: string | null
  cues: EditorCue[]
  /** 多轨合并后的可见字幕（缺省回退 cues）。 */
  previewCues?: EditorCue[]
  /** 每个可见轨道各自的 cues + 独立样式（多轨预览：弹幕 / 字幕 / 多字幕轨互不串样式）。 */
  previewTracks?: PreviewTrack[]
  style: AssStyle | null
  cuesRef: { current: EditorCue[] }
  previewCuesRef?: { current: EditorCue[] }
  previewTracksRef?: { current: PreviewTrack[] }
  styleRef: { current: AssStyle | null }
  positionRef: { current: number }
  setPositionMs: Dispatch<SetStateAction<number>>
  playingRef: { current: boolean }
  setPlaying: Dispatch<SetStateAction<boolean>>
  pushLog: (scope: EditLogScope, text: string, level?: 'dim' | 'info' | 'ok' | 'warn' | 'err') => void
}

export function useEditorPlayback(options: UseEditorPlaybackOptions) {
  const {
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
  } = options

  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>('idle')
  const [playerError, setPlayerError] = useState<string | null>(null)
  const [aspect, setAspect] = useState<number | null>(null)
  const [playerDurationMs, setPlayerDurationMs] = useState<number | null>(null)
  const [danmakuDelayedInfo, setDanmakuDelayedInfo] = useState<{ count: number } | null>(null)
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
  /** 当前已受理 load 的 daemon 媒体代际：非 null 时丢弃 gen 不一致的迟到帧。 */
  const activeGenRef = useRef<number | null>(null)
  const lastSubErrRef = useRef<{ text: string; at: number }>({ text: '', at: 0 })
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
      if (statusRef.current === 'idle' || statusRef.current === 'unavailable') return
      if (
        activeGenRef.current !== null &&
        typeof payload.gen === 'number' &&
        payload.gen !== activeGenRef.current
      ) {
        return
      }
      const now = Date.now()
      const isLoaded = payload.loaded !== false

      if (payload.fps !== undefined && isLoaded) {
        const value = payload.fps
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          fpsRef.current = value
          setFps(value)
        } else {
          fpsRef.current = null
          setFps(null)
        }
      }
      if (payload.aspect !== undefined && isLoaded) {
        const value = payload.aspect
        setAspect(typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)
      }
      if (payload.durationMs !== undefined && isLoaded) {
        const duration = payload.durationMs
        if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
          setPlayerDurationMs(duration)
        }
      }
      if (payload.pause !== undefined && isLoaded) {
        if (!isStepTransient(now - lastStepAtRef.current)) {
          const nextPlaying = !payload.pause
          playingRef.current = nextPlaying
          setPlaying(nextPlaying)
        }
      }
      if (payload.positionMs !== undefined && isLoaded) {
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
    [clearWatchdog, pushLog, setStatus, playingRef, positionRef, setPlaying, setPositionMs]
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
    activeGenRef.current = null
    setDanmakuDelayedInfo(null)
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
  }, [setError, setStatus, playingRef, setPlaying, positionRef, setPositionMs])

  /**
   * videoPath 生命周期：open → 桥校验 → loading → load 命令受理 → 首帧 / 400ms 兜底 → ready；
   * 命令失败 / 异常 → failed（可读中文错误）；桥缺失 → unavailable。
   * 换源重走 load；在途异步结果由 session 代际作废。
   */
  useEffect(() => {
    if (!videoPath) {
      sessionRef.current += 1
      clearWatchdog()
      resetPlayerSession()
      return
    }
    const session = ++sessionRef.current
    const api = playerApiRef.current
    const controls = getPlayerControls()
    activeGenRef.current = null
    setDanmakuDelayedInfo(null)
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
    lastSubErrRef.current = { text: '', at: 0 }

    let cancelled = false
    clearWatchdog()
    watchdogRef.current = setTimeout(() => {
      watchdogRef.current = null
      if (cancelled || sessionRef.current !== session) return
      if (statusRef.current === 'loading') {
        clearWatchdog()
        setStatus('failed')
        const message = '视频加载超时，未收到首帧，请检查文件或解码器'
        setError(message)
        pushLog('edit', '[播放器] ' + message, 'err')
      }
    }, PLAYER_READY_TIMEOUT_MS)

    void (async () => {
      let result
      try {
        result = await api.playerCommand({ action: 'load', file: videoPath })
      } catch (error) {
        if (cancelled || sessionRef.current !== session) return
        clearWatchdog()
        setStatus('failed')
        const message = '加载视频异常：' + (error instanceof Error ? error.message : String(error))
        setError(message)
        pushLog('edit', '[播放器] ' + message, 'err')
        return
      }
      if (cancelled || sessionRef.current !== session) return
      if (!result.ok) {
        clearWatchdog()
        const message = result.error?.message ?? '加载视频失败'
        setStatus('failed')
        setError(message)
        pushLog('edit', '[播放器] 加载失败：' + message, 'err')
        return
      }
      if (typeof result.gen === 'number' && Number.isInteger(result.gen) && result.gen >= 0) {
        activeGenRef.current = result.gen
      }
    })()

    return () => {
      cancelled = true
      clearWatchdog()
    }
  }, [
    videoPath,
    playerApiRef,
    pushLog,
    resetPlayerSession,
    setError,
    setStatus,
    clearWatchdog,
    playingRef,
    setPlaying,
    positionRef,
    setPositionMs
  ])

  // 卸载收口：清掉合并防抖与首帧看门狗，不留 ref 定时器。
  useEffect(() => {
    return () => {
      if (seekTimerRef.current) clearTimeout(seekTimerRef.current)
      if (watchdogRef.current) clearTimeout(watchdogRef.current)
    }
  }, [])

  /**
   * 预览字幕下发（v1.15.10；v4.29 多轨独立样式）。
   * 视频是 libmpv 的 WS_CHILD 原生子窗，预览字幕改由 mpv 的 libass 画：
   * 把每条可见轨道各自的 cues + style 交给 daemon，daemon 调 render_ass_tracks
   * 逐轨生成独立 ASS Style 再 sub-add——弹幕轨、字幕轨、多条字幕轨互不串样式。
   * 同时附带合并后的 cues + 当前样式，兼容旧版主进程 / daemon 的单轨载荷。
   * 依赖里带 playerStatus：loadfile 会清空全部字幕轨，必须等本轮 load 的
   * status 帧（ready）到了再挂一次。
   */
  useEffect(() => {
    if (!videoPath || playerStatus !== 'ready') return
    const api = playerApiRef.current
    if (!api) return
    const reportError = (raw: string): void => {
      const text = raw || '未知错误'
      const now = Date.now()
      if (text === lastSubErrRef.current.text && now - lastSubErrRef.current.at < SUB_PUSH_ERROR_THROTTLE_MS) return
      lastSubErrRef.current = { text, at: now }
      pushLog('edit', '预览字幕挂载失败：' + text, 'warn')
    }
    const timer = setTimeout(() => {
      const merged = previewCuesRef ? previewCuesRef.current : cuesRef.current
      const trackList = previewTracksRef ? previewTracksRef.current : []
      const tracks = trackList.map((track) => ({
        id: track.id,
        kind: track.kind,
        cues: track.cues,
        style: track.style
      }))
      const command = tracks.length
        ? { action: 'sub' as const, cues: merged, style: styleRef.current, tracks }
        : { action: 'sub' as const, cues: merged, style: styleRef.current }
      void api.playerCommand(command).then(
        (res) => {
          if (!res.ok) {
            reportError(res.error?.message ?? '下发失败')
            return
          }
          if (res.attached === false) {
            reportError(res.err || '字幕轨未挂载到当前视频')
            return
          }
          lastSubErrRef.current = { text: '', at: 0 }
          const delayed = typeof res.delayedCount === 'number' ? res.delayedCount : 0
          setDanmakuDelayedInfo((prev) => {
            const prevCount = prev?.count ?? 0
            return prevCount === delayed ? prev : delayed > 0 ? { count: delayed } : null
          })
        },
        (error: unknown) => {
          reportError(error instanceof Error ? error.message : String(error))
        }
      )
    }, SUB_PUSH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [
    videoPath,
    playerStatus,
    cues,
    previewCues,
    previewTracks,
    style,
    playerApiRef,
    cuesRef,
    previewCuesRef,
    previewTracksRef,
    styleRef,
    pushLog
  ])

  return {
    playerStatus,
    playerError,
    aspect,
    playerDurationMs,
    danmakuDelayedInfo,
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
    seekTimerRef,
    clearWatchdog
  }
}