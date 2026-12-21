
/**
 * 字幕表：最近 300 条，按 seq 升序；interim 临时稿与终版区分显示，
 * 降级产出译文着色，后端列标注来源。数据全部来自 live:cues 平面。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Btn, Card } from '../../../ui/primitives'
import type { LiveCue } from '../../../../../shared/contracts/live'
import { backendLabel, fmtMs } from '../live-types'

interface CueTableProps {
  cues: LiveCue[]
  onClear?: () => void
  className?: string
}

export function CueTable({ cues, onClear, className = '' }: CueTableProps) {
  const boxRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const [showJump, setShowJump] = useState(false)

  const handleScroll = useCallback(() => {
    const box = boxRef.current
    if (!box) return
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 48
    stickRef.current = atBottom
    if (atBottom) setShowJump(false)
  }, [])

  const scrollToBottom = useCallback(() => {
    const box = boxRef.current
    if (!box) return
    box.scrollTop = box.scrollHeight
    stickRef.current = true
    setShowJump(false)
  }, [])

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    if (stickRef.current) {
      box.scrollTop = box.scrollHeight
    } else if (cues.length > 0) {
      setShowJump(true)
    }
  }, [cues])

  const handleCopyAll = useCallback(() => {
    if (!cues.length || typeof navigator === 'undefined' || !navigator.clipboard) return
    const text = cues
      .map((cue) => {
        const line = cue.sub ? `${cue.main}\n${cue.sub}` : cue.main
        return `[${fmtMs(cue.t0_ms)}] ${line}`
      })
      .join('\n')
    void navigator.clipboard.writeText(text).catch(() => undefined)
  }, [cues])

  return (
    <Card title="字幕流" caption="最近 300 条；悬浮层只显示最新 2 条" className={className}>
      <div className="lv-row">
        <span className="lv-grow lv-note">
          {cues.length ? `已接收 ${cues.length} 条字幕` : '等待实时字幕输出…'}
        </span>
        {showJump ? (
          <Btn small onClick={scrollToBottom}>
            回到最新
          </Btn>
        ) : null}
        <Btn small disabled={cues.length === 0} onClick={handleCopyAll}>
          复制全部
        </Btn>
        {onClear ? (
          <Btn small disabled={cues.length === 0} onClick={onClear}>
            清空
          </Btn>
        ) : null}
      </div>
      <div className="lv-table" ref={boxRef} onScroll={handleScroll}>
        <table className="lv-cues">
          <thead>
            <tr>
              <th className="lv-col-time">时间</th>
              <th>译文</th>
              <th>原文</th>
              <th className="lv-col-backend">后端</th>
            </tr>
          </thead>
          <tbody>
            {cues.length === 0 ? (
              <tr>
                <td colSpan={4} className="lv-empty-cell">
                  暂无字幕
                </td>
              </tr>
            ) : (
              cues.map((cue) => (
                <tr key={cue.seq} className={cue.degraded ? 'lv-row-degraded' : ''}>
                  <td className="lv-col-time">{fmtMs(cue.t0_ms)}</td>
                  <td className={cue.degraded ? 'lv-main-degraded' : ''}>
                    {cue.main}
                    {cue.interim ? <span className="lv-badge">临时稿</span> : null}
                  </td>
                  <td>{cue.sub}</td>
                  <td className="lv-col-backend">
                    {backendLabel(cue.backend)}
                    {cue.degraded ? ' / 降级' : ''}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
