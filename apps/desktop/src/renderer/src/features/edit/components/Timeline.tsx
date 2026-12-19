// @version 4.24.0

/**
 * Canvas 虚拟化时间轴（标尺 + 波形 + cue 轨 + 播放头）。
 *
 * 手势全集（行为清单 §3）：播放头拖（标尺区任意位置 / 波形橙线 ±6px）、
 * 点击定位（<4px 恢复跟随）、拖空白平移（自动关跟随）、块中部拖平移、
 * 边缘 5px 改边界、多选批量拖（按下基准同位移）、中键平移、滚轮锚缩放
 * 1.15×、Shift/Ctrl+滚轮横滚、cue 轨空白框选、双击切分。无 snap。
 *
 * 性能：2000 cue 只绘可见区（firstVisibleIndex 二分）；单 canvas +
 * requestAnimationFrame 脏标记重绘；拖拽预览只动本地副本，松手才提交
 * edit:transform 权威结果（先存后压，D6）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import type { EditorCue, DragCommit, WaveformState } from '../types'
import {
  MIN_DURATION_MS,
  clampDragDelta,
  firstLine,
  firstVisibleIndex,
  msToShortClock,
  previewShift
} from '../model'

const RULER_H = 22
const PLAYHEAD_GRAB_PX = 6
const EDGE_GRAB_PX = 5
const CLICK_THRESHOLD_PX = 4
const ZOOM_FACTOR = 1.15
const ZOOM_MIN = 4
const ZOOM_MAX = 20000
const FOLLOW_MARGIN = 0.25

interface TimelineProps {
  cues: EditorCue[]
  selection: number[]
  anchor: number | null
  /** 播放头所在 cue 下标（与表格 / overlay / PropsPanel 同源）；-1 表示空档。 */
  currentIndex: number
  positionMs: number
  durationMs: number
  pxPerSec: number
  offsetMs: number
  waveform: WaveformState | null
  hasVideo: boolean
  fps: number | null
  follow: boolean
  onSeek: (ms: number) => void
  onView: (view: { pxPerSec?: number; offsetMs?: number }) => void
  onFollowChange: (follow: boolean) => void
  onSelectOnly: (index: number) => void
  onCtrlSelect: (index: number) => void
  onRangeSelect: (index: number) => void
  onBandSelect: (indices: number[]) => void
  onBeginDrag: () => void
  onCommitDrag: () => void
  onDragCommit: (commit: DragCommit) => void
  onSplitRequest: (ms: number) => void
  onWidthChange: (width: number) => void
}

type DragKind = 'move' | 'start' | 'end'

interface DragState {
  mode: 'playhead' | 'pan' | 'cue' | 'band' | null
  button: number
  startX: number
  startY: number
  lastX: number
  moved: boolean
  startOffsetMs: number
  baseCues: EditorCue[] | null
  indices: number[]
  kind: DragKind
  deltaMs: number
}

const TIME_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800]

function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function Timeline(props: TimelineProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [size, setSize] = useState({ width: 960, height: 150 })
  const dirtyRef = useRef(true)
  const dragRef = useRef<DragState | null>(null)
  const previewRef = useRef<EditorCue[] | null>(null)

  // 每次渲染把最新 props 镜像进 refs；绘制只读 refs（回调稳定，无闭包过期）。
  const stateRef = useRef(props)
  stateRef.current = props

  const markDirty = useCallback(() => {
    dirtyRef.current = true
  }, [])

  useEffect(() => {
    dirtyRef.current = true
  })

  /* ---------------- 画布尺寸（ResizeObserver + dpr） ---------------- */

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas) return
    const apply = (): void => {
      const rect = container.getBoundingClientRect()
      const width = Math.max(80, Math.floor(rect.width))
      const height = Math.max(60, Math.floor(rect.height))
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      setSize({ width, height })
      props.onWidthChange(width)
      dirtyRef.current = true
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(container)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------------- 绘制 ---------------- */

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return
    const state = stateRef.current
    const { width, height } = size
    const dpr = window.devicePixelRatio || 1
    const pps = state.pxPerSec
    const offsetMs = state.offsetMs
    const visibleMs = (width / pps) * 1000
    const fromMs = offsetMs
    const toMs = offsetMs + visibleMs

    const colorCard = cssVar('--card', '#1b1d21')
    const colorPressed = cssVar('--card-pressed', '#23262b')
    const colorBorder = cssVar('--border', '#2c2f34')
    const colorDim = cssVar('--text-dim', '#9aa1a8')
    const colorFaint = cssVar('--text-faint', '#82898f')
    const colorAccent = cssVar('--accent', '#45c877')
    const colorErr = cssVar('--state-err', '#d64545')
    const colorText = cssVar('--text', '#e8eaec')

    const xOf = (ms: number): number => ((ms - offsetMs) / 1000) * pps

    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    context.clearRect(0, 0, width, height)
    context.fillStyle = colorCard
    context.fillRect(0, 0, width, height)

    /* 标尺 */
    context.fillStyle = colorPressed
    context.fillRect(0, 0, width, RULER_H)
    context.strokeStyle = colorBorder
    context.beginPath()
    context.moveTo(0, RULER_H + 0.5)
    context.lineTo(width, RULER_H + 0.5)
    context.stroke()

    const stepSec = TIME_STEPS.find((step) => step * pps >= 72) ?? TIME_STEPS[TIME_STEPS.length - 1]
    const stepMs = stepSec * 1000
    context.font = '10px ' + cssVar('--font-mono', 'Consolas, monospace')
    context.fillStyle = colorDim
    context.textBaseline = 'bottom'
    const firstTick = Math.floor(fromMs / stepMs) * stepMs
    for (let ms = firstTick; ms <= toMs; ms += stepMs) {
      if (ms < 0) continue
      const x = Math.round(xOf(ms)) + 0.5
      context.strokeStyle = colorBorder
      context.beginPath()
      context.moveTo(x, RULER_H - 6)
      context.lineTo(x, RULER_H)
      context.stroke()
      const totalSec = Math.round(ms / 1000)
      const label =
        totalSec >= 3600
          ? `${Math.floor(totalSec / 3600)}:${String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}`
          : `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`
      context.fillText(label, x + 3, RULER_H - 2)
    }

    // 帧刻度（≥5px 画线、≥56px 标帧号）。
    const fps = state.fps
    if (fps && (1000 / fps) * pps >= 5) {
      const frameMs = 1000 / fps
      const firstFrame = Math.floor(fromMs / frameMs) * frameMs
      context.strokeStyle = colorFaint
      context.beginPath()
      for (let ms = firstFrame; ms <= toMs; ms += frameMs) {
        const x = Math.round(xOf(ms)) + 0.5
        context.moveTo(x, RULER_H - 4)
        context.lineTo(x, RULER_H)
      }
      context.stroke()
      if ((1000 / fps) * pps >= 56) {
        context.fillStyle = colorFaint
        for (let ms = firstFrame; ms <= toMs; ms += frameMs) {
          const frameNo = Math.round(ms / frameMs)
          context.fillText(`f${frameNo}`, xOf(ms) + 2, RULER_H - 8)
        }
      }
    }

    /* 波形区 */
    const waveTop = RULER_H
    const waveBottom = Math.round(RULER_H + (height - RULER_H) * 0.55)
    const waveMid = (waveTop + waveBottom) / 2
    const waveform = state.waveform
    context.fillStyle = 'rgba(128,128,128,0.16)'
    context.fillRect(0, waveTop, width, waveBottom - waveTop)
    if (waveform && waveform.hasAudio && waveform.peaks.length > 0) {
      const pps200 = waveform.peaks.length / Math.max(0.001, waveform.durationSec)
      const startIdx = Math.max(0, Math.floor((fromMs / 1000) * pps200))
      const endIdx = Math.min(waveform.peaks.length, Math.ceil((toMs / 1000) * pps200))
      const span = endIdx - startIdx
      const barWidth = Math.max(1, (span > 0 ? width / span : 1))
      context.fillStyle = colorFaint
      const samplesPerBar = Math.max(1, span / width)
      for (let px = 0; px < width; px += 1) {
        const idx0 = startIdx + Math.floor(px * samplesPerBar)
        const idx1 = Math.min(endIdx, startIdx + Math.floor((px + 1) * samplesPerBar) + 1)
        let peak = 0
        for (let i = idx0; i < idx1; i += 1) {
          const value = waveform.peaks[i]
          if (value > peak) peak = value
        }
        if (peak <= 0) continue
        const h = Math.max(1, peak * (waveBottom - waveTop) * 0.92)
        context.fillRect(px, waveMid - h / 2, Math.max(1, barWidth - 0.5), h)
      }
    } else {
      context.strokeStyle = colorBorder
      context.beginPath()
      context.moveTo(0, waveMid + 0.5)
      context.lineTo(width, waveMid + 0.5)
      context.stroke()
      if (!state.hasVideo) {
        context.fillStyle = colorDim
        context.font = '12px sans-serif'
        context.textBaseline = 'middle'
        context.fillText('尚未打开视频 —— 打开视频后显示波形（字幕仍可独立编辑）', 12, waveMid)
        context.font = '10px ' + cssVar('--font-mono', 'Consolas, monospace')
      }
    }

    /* cue 轨（虚拟化：只绘可见区） */
    const trackTop = waveBottom + 1
    const trackBottom = height
    context.fillStyle = colorCard
    context.fillRect(0, trackTop, width, trackBottom - trackTop)

    const cues = previewRef.current ?? state.cues
    const selection = new Set(state.selection)
    // 颜色只在绘制开头读一次：getComputedStyle 是同步样式计算，放进逐条循环
    // 会在整片适配（6704 条全在视口内）× 播放期每帧重绘时把渲染进程拖死。
    const colorAccentSelected = colorAccent + '66'
    const colorAccentSoft2 = cssVar('--accent-soft-2', 'rgba(69,200,119,0.3)')
    const colorAccentRing = cssVar('--accent-ring', 'rgba(69,200,119,0.45)')
    let drawn = 0
    if (cues.length > 0) {
      let i = firstVisibleIndex(cues, fromMs)
      for (; i < cues.length; i += 1) {
        const cue = cues[i]
        if (cue.startMs > toMs) break
        const x0 = xOf(cue.startMs)
        const x1 = xOf(Math.max(cue.endMs, cue.startMs + MIN_DURATION_MS))
        const left = Math.max(-2, x0)
        const right = Math.min(width + 2, x1)
        if (right <= left) continue
        drawn += 1
        const selected = selection.has(i)
        const isCurrent = state.currentIndex === i
        const blockWidth = right - left
        // 缩得很小时整屏几千条：不圆角、不描边、不写字，直接 1px 细条。
        if (blockWidth < 3 && !selected) {
          context.fillStyle = isCurrent ? colorAccent : colorAccentSoft2
          context.fillRect(left, trackTop + 6, Math.max(1, blockWidth), trackBottom - trackTop - 12)
          continue
        }
        context.fillStyle = selected ? colorAccentSelected : colorAccentSoft2
        context.strokeStyle = selected ? colorAccent : colorAccentRing
        // 当前 cue：accent 虚线描边；选中态优先（实线 + 实心）。
        if (isCurrent && !selected) context.setLineDash([4, 3])
        roundRect(context, left, trackTop + 5, blockWidth, trackBottom - trackTop - 10, 4)
        context.fill()
        context.stroke()
        context.setLineDash([])
        if (blockWidth > 20) {
          context.fillStyle = colorText
          context.textBaseline = 'top'
          context.font = '10px sans-serif'
          context.fillText(
            `${i + 1} ${firstLine(cue.text).slice(0, Math.max(4, Math.floor((right - left) / 7)))}`,
            left + 4,
            trackTop + 7
          )
        }
      }
    }
    if (cues.length === 0) {
      context.fillStyle = colorDim
      context.font = '12px sans-serif'
      context.textBaseline = 'middle'
      context.fillText('没有字幕 —— 打开字幕（Ctrl+Shift+O）或用「插入」新建一条', 12, (trackTop + trackBottom) / 2)
    } else if (drawn === 0) {
      // 有字幕但一条都没落进视口：不提示的话很容易被当成「字幕丢了」。
      // 超长片源（几小时）默认 100 px/s 只能看 10 秒，一打开就是空白区间很常见。
      context.fillStyle = colorDim
      context.font = '12px sans-serif'
      context.textBaseline = 'middle'
      context.fillText('当前视图内没有字幕 —— Ctrl+0 适配全部，或拖动下方滚动', 12, (trackTop + trackBottom) / 2)
    }

    /* 框选高亮 */
    const drag = dragRef.current
    if (drag && drag.mode === 'band' && drag.moved) {
      const x0 = Math.min(drag.startX, drag.lastX)
      const x1 = Math.max(drag.startX, drag.lastX)
      context.fillStyle = colorAccent + '22'
      context.strokeStyle = colorAccent + '88'
      context.fillRect(x0, trackTop, x1 - x0, trackBottom - trackTop)
      context.strokeRect(x0 + 0.5, trackTop + 0.5, x1 - x0 - 1, trackBottom - trackTop - 1)
    }

    /* 播放头 */
    const px = xOf(state.positionMs)
    if (px >= -8 && px <= width + 8) {
      context.strokeStyle = colorErr
      context.fillStyle = colorErr
      context.lineWidth = 1.5
      context.beginPath()
      context.moveTo(px, 0)
      context.lineTo(px, height)
      context.stroke()
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(px - 4, 0)
      context.lineTo(px + 4, 0)
      context.lineTo(px, 6)
      context.closePath()
      context.fill()
      if (pps >= 800 && fps) {
        const label = `${msToShortClock(state.positionMs)} f${Math.round(state.positionMs / (1000 / fps))}`
        context.font = '10px ' + cssVar('--font-mono', 'Consolas, monospace')
        context.textBaseline = 'top'
        const textWidth = context.measureText(label).width
        const labelX = px + 6 + textWidth > width ? px - 6 - textWidth : px + 6
        context.fillStyle = colorDim
        context.fillText(label, labelX, 2)
      }
    }

    void drawn
  }, [size])

  /* rAF 脏标记循环：只有 dirty 才真正重绘（拖拽/播放期逐帧）。 */
  useEffect(() => {
    let raf = 0
    const tick = (): void => {
      if (dirtyRef.current) {
        dirtyRef.current = false
        draw()
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [draw])

  /* 跟随播放头：25% 边距（平移后由工作区关跟随）。 */
  const viewRef = useRef(props)
  viewRef.current = props
  useEffect(() => {
    const current = viewRef.current
    if (!current.follow || dragRef.current) return
    const span = (size.width / current.pxPerSec) * 1000
    const low = current.offsetMs + span * FOLLOW_MARGIN
    const high = current.offsetMs + span * (1 - FOLLOW_MARGIN)
    if (current.positionMs < low || current.positionMs > high) {
      current.onView({ offsetMs: Math.max(0, current.positionMs - span * FOLLOW_MARGIN) })
    }
  }, [props.follow, props.positionMs, props.pxPerSec, props.offsetMs, size.width])

  /* ---------------- 坐标换算与命中 ---------------- */

  const msAtX = useCallback((x: number): number => {
    return stateRef.current.offsetMs + (x / stateRef.current.pxPerSec) * 1000
  }, [])

  const localPoint = useCallback((event: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current?.getBoundingClientRect()
    return {
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0)
    }
  }, [])

  const hitCue = useCallback((x: number, y: number): { index: number; edge: DragKind | null } => {
    const state = stateRef.current
    const cues = previewRef.current ?? state.cues
    if (cues.length === 0) return { index: -1, edge: null }
    const trackTop = RULER_H + Math.round((size.height - RULER_H) * 0.55) + 1
    if (y < trackTop) return { index: -1, edge: null }
    const ms = msAtX(x)
    let i = firstVisibleIndex(cues, ms - 1)
    for (; i < cues.length; i += 1) {
      const cue = cues[i]
      if (cue.startMs > ms) break
      if (ms <= Math.max(cue.endMs, cue.startMs)) {
        const x0 = (cue.startMs - state.offsetMs) / 1000 * state.pxPerSec
        const x1 = (Math.max(cue.endMs, cue.startMs + MIN_DURATION_MS) - state.offsetMs) / 1000 * state.pxPerSec
        let edge: DragKind | null = null
        if (x - x0 <= EDGE_GRAB_PX && x1 - x0 > EDGE_GRAB_PX * 3) edge = 'start'
        else if (x1 - x <= EDGE_GRAB_PX && x1 - x0 > EDGE_GRAB_PX * 3) edge = 'end'
        return { index: i, edge }
      }
    }
    return { index: -1, edge: null }
  }, [msAtX, size.height])

  /* ---------------- 指针手势 ---------------- */

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus({ preventScroll: true })
    const point = localPoint(event)
    const state = stateRef.current
    if (event.button === 1) {
      dragRef.current = {
        mode: 'pan', button: 1, startX: point.x, startY: point.y, lastX: point.x,
        moved: false, startOffsetMs: state.offsetMs, baseCues: null, indices: [], kind: 'move', deltaMs: 0
      }
      markDirty()
      return
    }
    if (event.button !== 0) return

    if (point.y <= RULER_H + PLAYHEAD_GRAB_PX) {
      // 标尺区任意位置按下即抓播放头。
      dragRef.current = {
        mode: 'playhead', button: 0, startX: point.x, startY: point.y, lastX: point.x,
        moved: false, startOffsetMs: state.offsetMs, baseCues: null, indices: [], kind: 'move', deltaMs: 0
      }
      props.onSeek(Math.max(0, msAtX(point.x)))
      markDirty()
      return
    }

    const hit = hitCue(point.x, point.y)
    if (hit.index >= 0) {
      const selected = state.selection.includes(hit.index)
      let indices: number[]
      if (event.shiftKey) {
        const from = state.anchor ?? hit.index
        const low = Math.min(from, hit.index)
        const high = Math.max(from, hit.index)
        indices = []
        for (let i = low; i <= high; i += 1) indices.push(i)
        props.onRangeSelect(hit.index)
      } else if (event.ctrlKey || event.metaKey) {
        indices = selected
          ? state.selection.filter((item) => item !== hit.index)
          : [...state.selection, hit.index]
        props.onCtrlSelect(hit.index)
      } else {
        indices = selected ? state.selection : [hit.index]
        if (!selected) props.onSelectOnly(hit.index)
      }
      dragRef.current = {
        mode: 'cue', button: 0, startX: point.x, startY: point.y, lastX: point.x,
        moved: false, startOffsetMs: state.offsetMs,
        baseCues: state.cues.map((cue) => ({ ...cue })),
        indices: indices.slice().sort((a, b) => a - b),
        kind: hit.edge ?? 'move', deltaMs: 0
      }
      props.onBeginDrag()
      markDirty()
      return
    }

    // cue 轨空白 = 框选；波形区空白 = 平移。
    const trackTop = RULER_H + Math.round((size.height - RULER_H) * 0.55) + 1
    if (point.y >= trackTop) {
      dragRef.current = {
        mode: 'band', button: 0, startX: point.x, startY: point.y, lastX: point.x,
        moved: false, startOffsetMs: state.offsetMs, baseCues: null, indices: [], kind: 'move', deltaMs: 0
      }
    } else {
      dragRef.current = {
        mode: 'pan', button: 0, startX: point.x, startY: point.y, lastX: point.x,
        moved: false, startOffsetMs: state.offsetMs, baseCues: null, indices: [], kind: 'move', deltaMs: 0
      }
    }
    markDirty()
  }, [hitCue, localPoint, markDirty, msAtX, props, size.height])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const point = localPoint(event)
    const drag = dragRef.current
    if (!drag) {
      // 悬停光标：边缘 5px ↔ 改边界；块中部 ↔ 平移；其余 ↔ 默认。
      const hit = hitCue(point.x, point.y)
      const canvas = canvasRef.current
      if (canvas) {
        canvas.style.cursor = hit.edge
          ? 'ew-resize'
          : hit.index >= 0
            ? 'grab'
            : point.y <= RULER_H + PLAYHEAD_GRAB_PX
              ? 'col-resize'
              : 'default'
      }
      return
    }
    const dx = point.x - drag.startX
    if (!drag.moved && Math.abs(point.x - drag.startX) < 2 && Math.abs(point.y - drag.startY) < 2) return
    if (!drag.moved) {
      drag.moved = true
      if (drag.mode === 'cue') props.onCommitDrag() // 首次 move 压栈（label「拖动时间」）
    }
    drag.lastX = point.x
    const state = stateRef.current

    if (drag.mode === 'playhead') {
      props.onSeek(Math.max(0, msAtX(point.x)))
    } else if (drag.mode === 'pan') {
      props.onFollowChange(false) // 平移自动关跟随
      props.onView({ offsetMs: Math.max(0, drag.startOffsetMs - (dx / state.pxPerSec) * 1000) })
    } else if (drag.mode === 'cue' && drag.baseCues) {
      const rawDelta = Math.round((dx / state.pxPerSec) * 1000)
      const clamped = clampDragDelta(drag.baseCues, drag.indices, rawDelta, drag.kind)
      drag.deltaMs = clamped
      previewRef.current = previewOf(drag.baseCues, drag.indices, drag.kind, clamped)
    } else if (drag.mode === 'band') {
      // 框选以时间范围为准（cue 轨整高）。
    }
    markDirty()
  }, [hitCue, localPoint, markDirty, msAtX, props])

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    const point = localPoint(event)
    const dx = Math.abs(point.x - drag.startX)
    const state = stateRef.current

    if (drag.mode === 'playhead') {
      if (!drag.moved) {
        props.onSeek(Math.max(0, msAtX(point.x)))
        props.onFollowChange(true) // 点击定位恢复跟随
      }
    } else if (drag.mode === 'pan') {
      if (!drag.moved && dx < CLICK_THRESHOLD_PX) {
        props.onSeek(Math.max(0, msAtX(point.x)))
        props.onFollowChange(true)
      }
    } else if (drag.mode === 'cue') {
      previewRef.current = null
      if (drag.moved && drag.deltaMs !== 0) {
        props.onDragCommit({ kind: drag.kind, indices: drag.indices, deltaMs: drag.deltaMs })
      }
    } else if (drag.mode === 'band') {
      if (drag.moved) {
        const fromMs = Math.min(msAtX(drag.startX), msAtX(drag.lastX))
        const toMs = Math.max(msAtX(drag.startX), msAtX(drag.lastX))
        const hits: number[] = []
        state.cues.forEach((cue, index) => {
          if (cue.endMs > fromMs && cue.startMs < toMs) hits.push(index)
        })
        props.onBandSelect(hits)
      } else {
        props.onBandSelect([])
      }
    }
    markDirty()
  }, [localPoint, markDirty, msAtX, props])

  const onDoubleClick = useCallback((event: ReactMouseEvent<HTMLCanvasElement>) => {
    const point = localPoint(event)
    const hit = hitCue(point.x, point.y)
    if (hit.index >= 0) props.onSplitRequest(msAtX(point.x)) // 双击字幕块 = 在该时刻切分
  }, [hitCue, localPoint, msAtX, props])

  const onWheel = useCallback((event: WheelEvent) => {
    event.preventDefault()
    const point = localPoint(event)
    const state = stateRef.current
    if (event.shiftKey || event.ctrlKey) {
      // 横向滚动（Shift/Ctrl+滚轮）。
      const delta = (event.deltaY || event.deltaX) * 1.2
      props.onView({ offsetMs: Math.max(0, state.offsetMs + (delta / state.pxPerSec) * 1000) })
      return
    }
    // 以鼠标为锚缩放 1.15×。
    const factor = event.deltaY < 0 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR
    const nextPps = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, state.pxPerSec * factor))
    const anchorMs = msAtX(point.x)
    const nextOffset = Math.max(0, anchorMs - (point.x / nextPps) * 1000)
    props.onView({ pxPerSec: nextPps, offsetMs: nextOffset })
  }, [localPoint, msAtX, props])

  // React 根节点把 wheel 注册为被动监听，合成事件里 preventDefault 会触发
  // 「Unable to preventDefault inside passive event listener」告警；这里改用
  // canvas 上的原生非被动监听（{ passive: false }），保留 preventDefault 阻止页面滚动。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [onWheel])

  const onContextMenu = useCallback((event: React.MouseEvent) => {
    event.preventDefault()
  }, [])

  return (
    <div className="ed-timeline" ref={containerRef} data-testid="edit-timeline">
      <canvas
        ref={canvasRef}
        className="ed-timeline-canvas"
        tabIndex={-1}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      />
    </div>
  )
}

/** 拖拽预览副本：move 平移整条；start/end 只动对应边界（本地，不落库）。 */
function previewOf(base: EditorCue[], indices: number[], kind: DragKind, deltaMs: number): EditorCue[] {
  if (kind === 'move') return previewShift(base, indices, deltaMs)
  const selected = new Set(indices)
  return base.map((cue, index) => {
    if (!selected.has(index)) return cue
    if (kind === 'start') {
      return { ...cue, startMs: Math.max(0, cue.startMs + deltaMs) }
    }
    return { ...cue, endMs: Math.max(0, cue.endMs + deltaMs) }
  })
}

function roundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2)
  context.beginPath()
  context.moveTo(x + r, y)
  context.arcTo(x + width, y, x + width, y + height, r)
  context.arcTo(x + width, y + height, x, y + height, r)
  context.arcTo(x, y + height, x, y, r)
  context.arcTo(x, y, x + width, y, r)
  context.closePath()
}
