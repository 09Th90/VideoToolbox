// @version 4.22.5

/**
 * Cue 列表（抽屉式，行为清单 §2）。
 *
 * 列 = # / 起始 / 结束 / 时长 / 文本；可编辑列 = 起始 / 结束 / 文本。
 * 提交走 set-boundary / 文本本地改（服务标签「改文本」语义由调用方转换）；
 * 非法时间静默复原该行；文本内换行显示为「 / 」（NL_SEP），提交还原。
 * 2000 行窗口化渲染（固定行高 + scrollTop 窗口）。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import type { EditorCue } from '../types'
import { clockToMs, cueDuration, msToClock, msToDuration } from '../model'

const ROW_HEIGHT = 30
const OVERSCAN = 8

interface CueTableProps {
  cues: EditorCue[]
  selection: number[]
  /** 播放头所在 cue 下标（与时间轴 / overlay 同源）；-1 表示空档。 */
  currentIndex: number
  onSelectOnly: (index: number) => void
  onCtrlSelect: (index: number) => void
  onRangeSelect: (index: number) => void
  onSetBoundary: (index: number, which: 'start' | 'end', ms: number) => void
  onSetText: (index: number, text: string) => void
}

export function CueTable({
  cues,
  selection,
  currentIndex,
  onSelectOnly,
  onCtrlSelect,
  onRangeSelect,
  onSetBoundary,
  onSetText
}: CueTableProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(400)
  const selected = useMemo(() => new Set(selection), [selection])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setViewport(element.clientHeight))
    observer.observe(element)
    setViewport(element.clientHeight)
    return () => observer.disconnect()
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

  const timeCellRefs = useRef(new Map<string, HTMLInputElement>())
  const setTextCellRef = (key: string): ((element: HTMLInputElement | null) => void) => {
    return (element) => {
      if (element) timeCellRefs.current.set(key, element)
      else timeCellRefs.current.delete(key)
    }
  }

  const onRowClick = (index: number, event: ReactMouseEvent): void => {
    if (event.shiftKey) onRangeSelect(index)
    else if (event.ctrlKey || event.metaKey) onCtrlSelect(index)
    else onSelectOnly(index)
  }

  const commitTime = (index: number, which: 'start' | 'end', raw: string, fallbackMs: number): void => {
    const ms = clockToMs(raw)
    if (ms === null) {
      // 非法时间静默复原（行为清单 §2）。
      const cell = timeCellRefs.current.get(`${index}:${which}`)
      if (cell) cell.value = msToClock(fallbackMs)
      return
    }
    onSetBoundary(index, which, ms)
  }

  const commitText = (index: number, raw: string): void => {
    onSetText(index, raw.replace(/\s*\/\s*/g, '\n').trim())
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
            {rows.map(({ cue, index }) => {
              const isCurrent = index === currentIndex && !selected.has(index)
              return (
              <div
                className={`ed-cue-row${selected.has(index) ? ' selected' : ''}${isCurrent ? ' current' : ''}`}
                key={index}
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
                <input
                  className="c-time mono"
                  defaultValue={msToClock(cue.startMs)}
                  key={`s-${index}-${cue.startMs}`}
                  ref={setTextCellRef(`${index}:start`)}
                  title="起始（HH:MM:SS,mmm；非法输入将复原）"
                  onMouseDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
                    event.stopPropagation()
                  }}
                  onBlur={(event) => commitTime(index, 'start', event.target.value, cue.startMs)}
                />
                <input
                  className="c-time mono"
                  defaultValue={msToClock(cue.endMs)}
                  key={`e-${index}-${cue.endMs}`}
                  ref={setTextCellRef(`${index}:end`)}
                  title="结束（HH:MM:SS,mmm；非法输入将复原）"
                  onMouseDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
                    event.stopPropagation()
                  }}
                  onBlur={(event) => commitTime(index, 'end', event.target.value, cue.endMs)}
                />
                <span className="c-time dim mono">{msToDuration(cueDuration(cue))}</span>
                <input
                  className="c-text"
                  defaultValue={cue.text.replace(/\n/g, ' / ')}
                  key={`t-${index}-${cue.text}`}
                  ref={setTextCellRef(`${index}:text`)}
                  title="文本（换行显示为 /；Enter 提交）"
                  onMouseDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
                    event.stopPropagation()
                  }}
                  onBlur={(event) => commitText(index, event.target.value)}
                />
              </div>
              )
            })}
          </div>
        </div>
      </div>
      {cues.length === 0 ? (
        <div className="ed-cue-empty">没有字幕条目</div>
      ) : null}
    </div>
  )
}
