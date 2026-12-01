/**
 * 流水线工具条：链接入队、自动开关、并发槽与批量动作。
 * 所有动作由页面转交 workspace hook，组件本身不接触 IPC。
 */
import { Btn, Card, Spin, Switch } from '../../../ui/primitives'
import { PIPELINE_WORKERS_MAX, PIPELINE_WORKERS_MIN } from '../types'

interface PipelineToolbarProps {
  link: string
  onLinkChange: (value: string) => void
  auto: boolean
  onAutoChange: (flag: boolean) => void
  workers: number
  onWorkersChange: (value: number) => void
  busy: boolean
  jobCount: number
  failedCount: number
  downloadDir: string
  onAddLink: () => void
  onStart: () => void
  onScan: () => void
  onRetryFailed: () => void
  onClear: () => void
  onOpenDir: () => void
  onBrowseDir: () => void
}

export function PipelineToolbar({
  link,
  onLinkChange,
  auto,
  onAutoChange,
  workers,
  onWorkersChange,
  busy,
  jobCount,
  failedCount,
  downloadDir,
  onAddLink,
  onStart,
  onScan,
  onRetryFailed,
  onClear,
  onOpenDir,
  onBrowseDir
}: PipelineToolbarProps) {
  return (
    <>
      <Card title="新建任务" caption="粘贴视频链接后回车或点「添加任务」；下载目录里新出现的视频会由扫描自动接管。">
        <div className="pp-row">
          <input
            className="pp-input pp-grow"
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
      </Card>

      <Card title="流水线控制" caption={`当前 ${jobCount} 个任务${failedCount ? `，${failedCount} 个失败` : ''}`}>
        <div className="pp-row">
          <span className="pp-grow">自动执行后续阶段</span>
          <Switch checked={auto} disabled={busy} onChange={onAutoChange} title="自动开关持久化到全局配置" />
        </div>

        <div className="pp-row">
          <span className="pp-grow">并发槽（{PIPELINE_WORKERS_MIN}–{PIPELINE_WORKERS_MAX}）</span>
          <Spin
            value={workers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onWorkersChange}
          />
        </div>

        <div className="pp-row pp-actions">
          <Btn icon="playCircle" disabled={busy} onClick={onStart}>
            手动点火
          </Btn>
          <Btn icon="sync" disabled={busy} onClick={onScan}>
            立即扫描
          </Btn>
          <Btn icon="redo" disabled={busy || failedCount === 0} onClick={onRetryFailed}>
            重试失败项{failedCount ? `（${failedCount}）` : ''}
          </Btn>
          <Btn icon="trash" disabled={busy || jobCount === 0} onClick={onClear}>
            清空进度
          </Btn>
        </div>

        <div className="pp-row pp-actions">
          <Btn icon="folder" disabled={!downloadDir} onClick={onOpenDir}>
            打开下载目录
          </Btn>
          <Btn icon="folderAdd" onClick={onBrowseDir}>
            浏览目录…
          </Btn>
        </div>

        <div className="pp-note">
          AI 校准为只读状态，跟随全局配置，本页不提供切换；清空进度只移除任务记录，不会删除已下载的文件。
        </div>
      </Card>
    </>
  )
}
