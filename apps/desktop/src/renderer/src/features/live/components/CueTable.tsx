// @version 4.22.5

/**
 * 字幕表：最近 300 条，按 seq 升序；interim 临时稿与终版区分显示，
 * 降级产出译文着色，后端列标注来源。数据全部来自 live:cues 平面。
 */
import { useEffect, useRef } from 'react'
import { Card } from '../../../ui/primitives'
import type { LiveCue } from '../../../../../shared/types'
import { backendLabel, fmtMs } from '../live-types'

interface CueTableProps {
  cues: LiveCue[]
  className?: string
}

export function CueTable({ cues, className = '' }: CueTableProps) {
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const box = boxRef.current
    if (box) box.scrollTop = box.scrollHeight
  }, [cues])

  return (
    <Card title="字幕流" caption="最近 300 条；悬浮层只显示最新 2 条" className={className}>
      <div className="lv-table" ref={boxRef}>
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
