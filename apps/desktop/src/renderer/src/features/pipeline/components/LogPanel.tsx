// @version 4.22.5

/**
 * 流水线日志面板：标题 + 固定高度日志体。
 * 日志条目来自 pipeline:log 独立平面，环形缓冲由 hook 维护。
 */
import { LogView } from '../../../ui/primitives'
import type { PipelineLogLine } from '../types'

interface LogPanelProps {
  entries: PipelineLogLine[]
}

export function LogPanel({ entries }: LogPanelProps) {
  return (
    <section className="pp-log">
      <div className="pp-section-title">流水线日志</div>
      <div className="pp-log-box">
        <LogView entries={entries} height={143} />
      </div>
    </section>
  )
}
