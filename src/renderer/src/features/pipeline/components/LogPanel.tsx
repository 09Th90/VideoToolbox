/**
 * 流水线日志面板：折叠 / 展开，失败与警告条目高亮。
 * 日志条目来自 pipeline:log 独立平面，环形缓冲由 hook 维护。
 */
import { useState } from 'react'
import { Btn, Card, LogView } from '../../../ui/primitives'
import type { PipelineLogLine } from '../types'

interface LogPanelProps {
  entries: PipelineLogLine[]
}

export function LogPanel({ entries }: LogPanelProps) {
  const [collapsed, setCollapsed] = useState(false)
  const failed = entries.filter((entry) => entry.tone === 'err').length

  return (
    <Card title="流水线日志" caption={failed ? `${failed} 条错误记录` : undefined}>
      <div className="pp-row">
        <span className="pp-grow pp-note">
          {entries.length ? `共 ${entries.length} 条，最新在底部` : '等待流水线输出…'}
        </span>
        <Btn small onClick={() => setCollapsed((value) => !value)}>
          {collapsed ? '展开' : '折叠'}
        </Btn>
      </div>
      {collapsed ? null : <LogView entries={entries} height={180} />}
    </Card>
  )
}
