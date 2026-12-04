/**
 * 流水线工具条：新建任务、自动流水线、阶段顺序。
 * 所有动作由页面转交 workspace hook，组件本身不接触 IPC。
 */
import { Btn, Spin, Switch } from '../../../ui/primitives'
import { PIPELINE_WORKERS_MAX, PIPELINE_WORKERS_MIN } from '../types'

interface PipelineToolbarProps {
  link: string
  onLinkChange: (value: string) => void
  auto: boolean
  onAutoChange: (flag: boolean) => void
  workers: number
  onWorkersChange: (value: number) => void
  busy: boolean
  failedCount: number
  onAddLink: () => void
  onScan: () => void
  onRetryFailed: () => void
  onOpenDir: () => void
}

const FLOW = [
  '下载完成',
  '智能合并',
  '语音转录',
  '字幕翻译',
  '字幕校准',
  '二次校准',
  '发布素材',
  '成品输出'
]

export function PipelineToolbar({
  link,
  onLinkChange,
  auto,
  onAutoChange,
  workers,
  onWorkersChange,
  busy,
  failedCount,
  onAddLink,
  onScan,
  onRetryFailed,
  onOpenDir
}: PipelineToolbarProps) {
  return (
    <>
      <section className="pp-section">
        <div className="pp-section-title">新建任务</div>
        <div className="pp-inline">
          <input
            className="pp-input pp-link-input"
            value={link}
            placeholder="粘贴视频链接（YouTube / B 站等）"
            spellCheck={false}
            onChange={(event) => onLinkChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onAddLink()
            }}
          />
          <Btn primary icon="download" disabled={busy} onClick={onAddLink}>
            添加任务
          </Btn>
        </div>
      </section>

      <section className="pp-section">
        <div className="pp-section-title">自动流水线</div>
        <div className="pp-inline">
          <span className="pp-label">自动执行后续阶段</span>
          <Switch checked={auto} disabled={busy} onChange={onAutoChange} title="自动开关持久化到全局配置" />
          <span className="pp-state">{auto ? 'On' : 'Off'}</span>
        </div>
        <div className="pp-inline">
          <span className="pp-label">并发任务数</span>
          <Spin
            value={workers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onWorkersChange}
          />
        </div>
        <div className="pp-inline pp-buttons">
          <Btn icon="sync" disabled={busy} onClick={onScan}>
            立即扫描
          </Btn>
          <Btn icon="redo" disabled={busy || failedCount === 0} onClick={onRetryFailed}>
            重试失败项
          </Btn>
          <Btn icon="folder" disabled={busy} onClick={onOpenDir}>
            打开下载目录
          </Btn>
        </div>
      </section>

      <section className="pp-section">
        <div className="pp-section-title">阶段顺序</div>
        <div className="pp-section-caption">单个任务按下列顺序推进；跳过项会标灰显示</div>
        <div className="pp-flow">
          {FLOW.map((stage, index) => (
            <span key={stage}>
              {index > 0 ? <span className="pp-flow-arrow">→</span> : null}
              <span className="pp-flow-stage">{stage}</span>
            </span>
          ))}
        </div>
      </section>
    </>
  )
}
