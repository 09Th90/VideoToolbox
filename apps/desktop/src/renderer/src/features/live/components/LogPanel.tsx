
/**
 * 实时字幕日志面板：折叠 / 展开，失败与警告条目高亮。
 * 日志条目来自 live:log 独立平面，环形缓冲由 hook 维护。
 */
import { useState } from 'react'
import { Btn, Card, LogView } from '../../../ui/primitives'
import type { LiveLogLine } from '../live-types'

interface LogPanelProps {
  entries: LiveLogLine[]
  onClear?: () => void
  className?: string
}

export function LogPanel({ entries, onClear, className = '' }: LogPanelProps) {
  const [collapsed, setCollapsed] = useState(false)
  const failed = entries.filter((entry) => entry.tone === 'err').length

  return (
    <Card title="日志" caption={failed ? `${failed} 条错误记录` : undefined} className={className}>
      <div className="lv-row">
        <span className="lv-grow lv-note">
          {entries.length ? `共 ${entries.length} 条，最新在底部` : '等待实时字幕输出…'}
        </span>
        {onClear ? (
          <Btn small disabled={entries.length === 0} onClick={onClear}>
            清空
          </Btn>
        ) : null}
        <Btn small onClick={() => setCollapsed((value) => !value)}>
          {collapsed ? '展开' : '折叠'}
        </Btn>
      </div>
      {collapsed ? null : <LogView entries={entries} height={92} />}
    </Card>
  )
}
