
/**
 * P6-4 画面字幕覆盖层（DOM 预览）。
 *
 * - 容器 = 按 aspect letterbox 的内容区；字号 = style.size × 内容区高 / 1080 px；
 * - 九宫格对齐 + 边距在内容区像素内结算；自由位置 pos_x/pos_y 走 PlayRes↔内容区换算；
 * - 选中时显示 8 向把手；拖文字写 pos_x/pos_y，拖把手按锚点比例写 scale_x/scale_y（10–1000%）；
 * - pointermove 走 rAF 节流 ~25Hz 预览，松手才提交 styleDirty；把手 counter-scale 固定视觉尺寸。
 * 几何 / 命中纯函数在 model.ts，组件不复制算法。
 */
import { useEffect, useRef, useState } from 'react'
import type { AssStyle, EditorCue } from '../types'
import {
  alignmentAnchor,
  contentToPlayRes,
  DEFAULT_ASS_STYLE,
  PLAY_RES_X,
  PLAY_RES_Y,
  playResToContent,
  posFromDrag,
  scaleFromHandle,
  videoContentRect,
  type RectCss,
  type ScaleHandle
} from '../model'

interface SubtitleOverlayProps {
  cue: EditorCue | null
  style: AssStyle | null
  /** 视频宽高比（state 帧 aspect；null 时内容区填满 host）。 */
  aspect: number | null
  /** 当前 cue 是否在选中集合内（选中才显示把手）。 */
  selected: boolean
  onStyleChange: (patch: Partial<AssStyle>) => void
  /**
   * 视频是否由 libmpv 出画。为 true 时这层 DOM **整块被原生子窗盖住**：
   * 画面上的字幕由 mpv 的 libass 画（见 useEditorWorkspace 的 sub 下发），
   * 本层只剩「不可见却能拖」的误触风险，所以必须完全退出指针交互。
   */
  coveredByPlayer?: boolean
}

const HANDLES: Array<{ id: ScaleHandle; x: number; y: number }> = [
  { id: 'nw', x: 0, y: 0 },
  { id: 'n', x: 0.5, y: 0 },
  { id: 'ne', x: 1, y: 0 },
  { id: 'w', x: 0, y: 0.5 },
  { id: 'e', x: 1, y: 0.5 },
  { id: 'sw', x: 0, y: 1 },
  { id: 's', x: 0.5, y: 1 },
  { id: 'se', x: 1, y: 1 }
]

interface DragState {
  kind: 'text' | ScaleHandle
  startPointer: { x: number; y: number }
  startBox: { x: number; y: number; w: number; h: number }
  startScale: { x: number; y: number }
  startPos: { x: number; y: number } | null
}

export function SubtitleOverlay({
  cue,
  style,
  aspect,
  selected,
  onStyleChange,
  coveredByPlayer = false
}: SubtitleOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const [rootSize, setRootSize] = useState({ w: 0, h: 0 })
  const [previewPos, setPreviewPos] = useState<{ x: number; y: number } | null>(null)
  const [previewScale, setPreviewScale] = useState<{ scaleX: number; scaleY: number } | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const rafRef = useRef<number | null>(null)
  const pendingMoveRef = useRef<{ dx: number; dy: number } | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const observer = new ResizeObserver(() => {
      const box = root.getBoundingClientRect()
      setRootSize({ w: box.width, h: box.height })
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  if (!cue) {
    return <div className="ed-overlay" ref={rootRef} />
  }

  const base = style ?? DEFAULT_ASS_STYLE
  const content: RectCss = videoContentRect(rootSize, aspect)
  const scaleX = previewScale?.scaleX ?? base.scale_x
  const scaleY = previewScale?.scaleY ?? base.scale_y
  const fontPx = Math.max(4, Math.round((base.size * content.h) / PLAY_RES_Y))
  const marginV = (base.margin_v * content.h) / PLAY_RES_Y
  const marginL = (base.margin_l * content.w) / PLAY_RES_X
  const marginR = (base.margin_r * content.w) / PLAY_RES_X

  const stored =
    base.pos_x !== null && base.pos_y !== null
      ? playResToContent(base.pos_x, base.pos_y, content)
      : null
  const current = previewPos ?? stored

  const boxW = textRef.current?.offsetWidth ?? 0
  const boxH = textRef.current?.offsetHeight ?? 0
  const anchor = alignmentAnchor(base.alignment)
  let left: number
  let top: number
  if (current) {
    left = current.x
    top = current.y
  } else {
    left = anchor.ax === 0 ? marginL : anchor.ax === 1 ? content.w - marginR - boxW : content.w / 2 - boxW / 2
    top = anchor.ay === 0 ? marginV : anchor.ay === 1 ? content.h - marginV - boxH : content.h / 2 - boxH / 2
  }

  const scheduleMove = (dx: number, dy: number): void => {
    pendingMoveRef.current = { dx, dy }
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      const pending = pendingMoveRef.current
      const drag = dragRef.current
      if (!pending || !drag) return
      if (drag.kind === 'text') {
        const next = posFromDrag({
          content,
          current: drag.startPos,
          alignment: base.alignment,
          boxW: drag.startBox.w,
          boxH: drag.startBox.h,
          marginV,
          marginL,
          marginR,
          dx: pending.dx,
          dy: pending.dy
        })
        setPreviewPos(next)
      } else {
        const next = scaleFromHandle({
          handle: drag.kind,
          startScale: drag.startScale,
          startBox: drag.startBox,
          dx: pending.dx,
          dy: pending.dy
        })
        setPreviewScale(next)
      }
    })
  }

  const beginDrag = (event: React.PointerEvent, kind: 'text' | ScaleHandle): void => {
    event.preventDefault()
    event.stopPropagation()
    cleanupRef.current?.()
    const box = textRef.current?.getBoundingClientRect()
    dragRef.current = {
      kind,
      startPointer: { x: event.clientX, y: event.clientY },
      startBox: { x: left, y: top, w: box?.width ?? boxW, h: box?.height ?? boxH },
      startScale: { x: base.scale_x, y: base.scale_y },
      startPos: stored
    }

    const onMove = (moveEvent: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      scheduleMove(moveEvent.clientX - drag.startPointer.x, moveEvent.clientY - drag.startPointer.y)
    }
    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      cleanupRef.current = null
    }
    const onCancel = (): void => {
      cleanup()
      dragRef.current = null
      pendingMoveRef.current = null
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      setPreviewPos(null)
      setPreviewScale(null)
    }
    const onUp = (): void => {
      cleanup()
      const drag = dragRef.current
      dragRef.current = null
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      if (!drag) return
      if (drag.kind === 'text') {
        const pending = pendingMoveRef.current
        const next = pending
          ? posFromDrag({
              content,
              current: drag.startPos,
              alignment: base.alignment,
              boxW: drag.startBox.w,
              boxH: drag.startBox.h,
              marginV,
              marginL,
              marginR,
              dx: pending.dx,
              dy: pending.dy
            })
          : drag.startPos
        if (next) {
          const play = contentToPlayRes(next.x, next.y, content)
          onStyleChange({ pos_x: play.x, pos_y: play.y })
        }
      } else {
        const pending = pendingMoveRef.current
        const next = pending
          ? scaleFromHandle({
              handle: drag.kind,
              startScale: drag.startScale,
              startBox: drag.startBox,
              dx: pending.dx,
              dy: pending.dy
            })
          : { scaleX: drag.startScale.x, scaleY: drag.startScale.y }
        onStyleChange({ scale_x: next.scaleX, scale_y: next.scaleY })
      }
      pendingMoveRef.current = null
      setPreviewPos(null)
      setPreviewScale(null)
    }
    cleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  const avgScale = (scaleX + scaleY) / 2 / 100 || 1
  const handleScale = 1 / avgScale

  // DOM 预览层与 libass 对齐：描边/阴影/底框宽度按内容区像素换算（PlayResY=1080）。
  const unit = content.h > 0 ? content.h / PLAY_RES_Y : 1
  const outlinePx = Math.max(0, base.outline) * unit
  const shadowPx = Math.max(0, base.shadow) * unit
  const isBox = base.border_style === 3
  const fontFamily = `"${String(base.font || '').replace(/"/g, '')}", "Microsoft YaHei", sans-serif`
  const textShadow =
    !isBox && shadowPx > 0 ? `${shadowPx}px ${shadowPx}px 0 ${base.back_color}` : undefined

  return (
    <div
      className={`ed-overlay${coveredByPlayer ? ' is-covered' : ''}`}
      ref={rootRef}
      aria-hidden={coveredByPlayer || undefined}
    >
      <div
        className="ed-overlay-text"
        ref={textRef}
        data-pos-x={base.pos_x ?? ''}
        data-pos-y={base.pos_y ?? ''}
        data-scale-x={scaleX}
        data-scale-y={scaleY}
        style={{
          left,
          top,
          fontSize: fontPx,
          fontFamily,
          letterSpacing: `${(base.spacing ?? 0) * unit}px`,
          color: base.color,
          WebkitTextStroke: !isBox && outlinePx > 0 ? `${outlinePx}px ${base.outline_color}` : undefined,
          background: isBox ? base.outline_color : undefined,
          padding: isBox ? `${outlinePx}px` : undefined,
          boxShadow: isBox && shadowPx > 0 ? `${shadowPx}px ${shadowPx}px 0 ${base.back_color}` : undefined,
          textShadow,
          transform: `scale(${scaleX / 100}, ${scaleY / 100})`,
          fontWeight: base.bold ? 700 : 400,
          fontStyle: base.italic ? 'italic' : 'normal',
          textDecoration: [base.underline ? 'underline' : '', base.strikeout ? 'line-through' : '']
            .filter(Boolean)
            .join(' ') || 'none',
          pointerEvents: coveredByPlayer ? 'none' : undefined
        }}
        onPointerDown={coveredByPlayer ? undefined : (event) => beginDrag(event, 'text')}
      >
        {cue.text.split('\n').map((line, index) => (
          <span key={index}>
            {line}
            {index < cue.text.split('\n').length - 1 ? <br /> : null}
          </span>
        ))}
        {selected && !coveredByPlayer
          ? HANDLES.map((handle) => (
              <i
                key={handle.id}
                className={`ed-handle ed-handle-${handle.id}`}
                data-handle={handle.id}
                style={{
                  left: `${handle.x * 100}%`,
                  top: `${handle.y * 100}%`,
                  transform: `translate(-50%, -50%) scale(${handleScale})`
                }}
                onPointerDown={(event) => beginDrag(event, handle.id)}
              />
            ))
          : null}
      </div>
    </div>
  )
}
