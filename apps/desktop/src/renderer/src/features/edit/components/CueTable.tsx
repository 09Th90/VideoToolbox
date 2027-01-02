/**
 * Cue 列表（抽屉式，行为清单 §2）。
 *
 * 列 = # / 起始 / 结束 / 时长 / 文本（含说话人徽标）；可编辑列 = 起始 / 结束 / 文本。
 * 文本草稿用「⏎」表示换行（普通斜杠 / 原样保留，如 10/12、A/B、URL）：
 * Shift+Enter 在光标处插入 ⏎，Enter 失焦提交，Esc 恢复草稿不提交；
 * 失焦仅在草稿与聚焦快照不同时提交，避免无改动写脏。
 * 非法时间回显原值；服务端未生效时 800ms 后回显真实时间。
 * 2000 行窗口化渲染（固定行高 + scrollTop 窗口）。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { EditorCue } from '../types'
import {
  clockToMs,
  cueDuration,
  formatCueTextDraft,
  msToClock,
  msToDuration,
  normalizeTextDraft
} from '../model'

const ROW_HEIGHT = 30
const OVERSCAN = 8
const TIME_REVERT_MS = 800

interface CueTableProps {
  cues: EditorCue[]
  selection: number[]
  /** 播放头所在 cue 下标（与时间轴 / overlay 同源）；-1 表示空档。 */
  currentIndex: number
  onSelectOnly: (index: number) => void
  onCtrlSelect: (index: number) => void
  onRangeSelect: (index: number) => void
  /** 统一行点击入口（可选）：由调用方按 resolveCueClickSelection 保持多选语义。 */
  onCueClick?: (index: number, additive: boolean) => void
  onSetBoundary: (index: number, which: 'start' | 'end', ms: number) => void
  onSetText: (index: number, text: string) => void
}

interface CueRowProps {
  cue: EditorCue
  index: number
  selected: boolean
  isCurrent: boolean
  onRowClick: (index: number, event: ReactMouseEvent) => void
  onCommitBoundary: (
    index: number,
    which: 'start' | 'end',
    raw: string,
    fallbackMs: number,
    cell: HTMLInputElement | null
  ) => void
  onSetText: (index: number, text: string) => void
}

function CueRow({ cue, index, selected, isCurrent, onRowClick, onCommitBoundary, onSetText }: CueRowProps) {
  const textRef = useRef<HTMLInputElement | null>(null)
  const focusedRef = useRef(false)
  const cancelBlurRef = useRef(false)
  const initialDraftRef = useRef(formatCueTextDraft(cue.text))
  const draftRef = useRef(formatCueTextDraft(cue.text))
  const [draft, setDraft] = useState(() => formatCueTextDraft(cue.text))

  const updateDraft = (value: string): void => {
    draftRef.current = value
    setDraft(value)
  }

  // 未聚焦时随 cue.text 变化同步草稿（撤销 / 重做 / 外部修改）；聚焦时保留用户输入。
  useEffect(() => {
    if (focusedRef.current) return
    const next = formatCueTextDraft(cue.text)
    initialDraftRef.current = next
    updateDraft(next)
  }, [cue.text])

  const onFocus = (): void => {
    focusedRef.current = true
    cancelBlurRef.current = false
    const snapshot = formatCueTextDraft(cue.text)
    initialDraftRef.current = snapshot
    updateDraft(snapshot)
  }

  const onBlur = (): void => {
    focusedRef.current = false
    if (cancelBlurRef.current) {
      cancelBlurRef.current = false
      updateDraft(initialDraftRef.current)
      return
    }
    const prevNormalized = normalizeTextDraft(initialDraftRef.current)
    const next = normalizeTextDraft(draftRef.current)
    initialDraftRef.current = formatCueTextDraft(next)
    updateDraft(initialDraftRef.current)
    if (next !== prevNormalized) onSetText(index, next)
  }

  const onTextKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelBlurRef.current = true
      updateDraft(initialDraftRef.current)
      textRef.current?.blur()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) {
        const input = event.currentTarget
        const currentDraft = draftRef.current
        const start = input.selectionStart ?? currentDraft.length
        const end = input.selectionEnd ?? currentDraft.length
        const next = currentDraft.slice(0, start) + '⏎' + currentDraft.slice(end)
        const caret = start + 1
        updateDraft(next)
        window.requestAnimationFrame(() => {
          const element = textRef.current
          if (!element) return
          element.focus()
          try {
            element.setSelectionRange(caret, caret)
          } catch {
            /* 光标恢复失败不影响文本提交 */
          }
        })
        return
      }
      event.currentTarget.blur()
    }
  }

  return (
    <div
      className={`ed-cue-row${selected ? ' selected' : ''}${isCurrent ? ' current' : ''}`}
      style={{
        height: ROW_HEIGHT,
        ...(isCurrent
          ? {
              background: 'var(--accent-soft-2, rgba(69,200,119,0.12))',
              boxShadow: 'inset 3px 0 0 var(--accent, #45c877)'
            }
          : {})
      }}
      onMouseDown={(event) => onRowClick(index, event)}
    >
      <span className="c-no">{index + 1}</span>
      {cue.speaker ? (
        <span className="c-speaker" title={`说话人：${cue.speaker}`}>
          {cue.speaker}
        </span>
      ) : null}
      <input
        className="c-time mono"
        defaultValue={msToClock(cue.startMs)}
        key={`s-${index}-${cue.startMs}`}
        title="起始（HH:MM:SS,mmm；非法输入将复原）"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
          event.stopPropagation()
        }}
        onBlur={(event) => onCommitBoundary(index, 'start', event.target.value, cue.startMs, event.target)}
      />
      <input
        className="c-time mono"
        defaultValue={msToClock(cue.endMs)}
        key={`e-${index}-${cue.endMs}`}
        title="结束（HH:MM:SS,mmm；非法输入将复原）"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
          event.stopPropagation()
        }}
        onBlur={(event) => onCommitBoundary(index, 'end', event.target.value, cue.endMs, event.target)}
      />
      <span className="c-time dim mono">{msToDuration(cueDuration(cue))}</span>
      <input
        ref={textRef}
        className="c-text"
        value={draft}
        title="文本（换行显示为 ⏎；Shift+Enter 换行，Enter 提交，Esc 取消）"
        onMouseDown={(event) => event.stopPropagation()}
        onFocus={onFocus}
        onChange={(event) => updateDraft(event.target.value)}
        onKeyDown={onTextKeyDown}
        onBlur={onBlur}
      />
    </div>
  )
}

export function CueTable({
  cues,
  selection,
  currentIndex,
  onSelectOnly,
  onCtrlSelect,
  onRangeSelect,
  onCueClick,
  onSetBoundary,
  onSetText
}: CueTableProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(400)
  const selected = useMemo(() => new Set(selection), [selection])
  const timeTimersRef = useRef<Set<number>>(new Set())

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setViewport(element.clientHeight))
    observer.observe(element)
    setViewport(element.clientHeight)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      for (const timer of timeTimersRef.current) window.clearTimeout(timer)
      timeTimersRef.current.clear()
    }
  }, [])

  // 选中变化时把第一条选中滚进视野。
  useEffect(() => {
    if (!selection.length) return
    const element = scrollRef.current
    if (!element) return
    const top = Math.min(...selection) * ROW_HEIGHT
    const bottom = top + ROW_HEIGHT
    if (top < element.scrollTop || bottom > element.scrollTop + element.clientHeight) {
      element.scrollTop = Math.max(0, top - element.clientHeight / 2)
    }
  }, [selection])

  const firstRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const lastRow = Math.min(cues.length, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN)
  const rows: Array<{ cue: EditorCue; index: number }> = []
  for (let i = firstRow; i < lastRow; i += 1) rows.push({ cue: cues[i], index: i })

  const onRowClick = (index: number, event: ReactMouseEvent): void => {
    if (event.shiftKey) {
      onRangeSelect(index)
      return
    }
    if (event.ctrlKey || event.metaKey) {
      if (onCueClick) onCueClick(index, true)
      else onCtrlSelect(index)
      return
    }
    if (onCueClick) onCueClick(index, false)
    else onSelectOnly(index)
  }

  const commitBoundary = (
    index: number,
    which: 'start' | 'end',
    raw: string,
    fallbackMs: number,
    cell: HTMLInputElement | null
  ): void => {
    const ms = clockToMs(raw)
    if (ms === null || ms === fallbackMs) {
      if (cell) cell.value = msToClock(fallbackMs)
      return
    }
    onSetBoundary(index, which, ms)
    // 若服务端未生效（cue 时间未变化，组件不会重挂载），回显为当前真实时间。
    const timer = window.setTimeout(() => {
      timeTimersRef.current.delete(timer)
      if (cell && cell.isConnected) cell.value = msToClock(fallbackMs)
    }, TIME_REVERT_MS)
    timeTimersRef.current.add(timer)
  }

  return (
    <div className="ed-cue-table" data-testid="edit-cue-table">
      <div className="ed-cue-head">
        <span className="c-no">#</span>
        <span className="c-time">起始</span>
        <span className="c-time">结束</span>
        <span className="c-time">时长</span>
        <span>文本</span>
      </div>
      <div
        className="ed-cue-scroll"
        ref={scrollRef}
        onScroll={(event) => setScrollTop((event.target as HTMLDivElement).scrollTop)}
      >
        <div style={{ height: cues.length * ROW_HEIGHT, position: 'relative' }}>
          <div style={{ transform: `translateY(${firstRow * ROW_HEIGHT}px)` }}>
            {rows.map(({ cue, index }) => (
              <CueRow
                key={index}
                cue={cue}
                index={index}
                selected={selected.has(index)}
                isCurrent={index === currentIndex && !selected.has(index)}
                onRowClick={onRowClick}
                onCommitBoundary={commitBoundary}
                onSetText={onSetText}
              />
            ))}
          </div>
        </div>
      </div>
      {cues.length === 0 ? (
        <div className="ed-cue-empty">没有字幕条目</div>
      ) : null}
    </div>
  )
}
