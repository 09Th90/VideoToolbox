/**
 * 视频处理宿主页（下载本体 + merge / split panel 板块纵向装配）。
 *
 * - 页面只组合，不直接调用任何 IPC；宿主能力全部经 api.ts / hooks；
 * - merge / split 经 shell.listPanels('download') + shell.mountPanel 装配，
 *   不 import 兄弟积木（ADR §8.4 / 门禁第 14 条）；
 * - 本页不再渲染一级分段：下载本体在上，板块按 order 在下纵向堆叠。
 */
import type { FeaturePageProps } from '../../app/feature-types'
import { LogView } from '../../ui/primitives'
import { mediaHostIssue } from './api'
import { useDownloadWorkspace } from './hooks/useDownloadWorkspace'
import { DownloadForm } from './components/DownloadForm'
import { TaskTableCard } from './components/TaskTableCard'
import './styles/download.css'

export function DownloadFeaturePage({
  active,
  api,
  events,
  shell = null
}: FeaturePageProps) {
  const workspace = useDownloadWorkspace({ api, events })
  const panels = shell?.listPanels('download') ?? []
  const hostIssue = mediaHostIssue(api)

  return (
    <section
      className={`page dl-page${active ? ' active' : ''}`}
      id="page-download"
      data-feature="download"
    >
      <div className="page-scroll">
        <div className="page-stack">
          {hostIssue ? (
            <div className="dl-host-banner">
              {hostIssue}（请确认 preload 为 P2 及以上版本）
            </div>
          ) : null}

          <DownloadForm workspace={workspace} api={api} />
          <TaskTableCard workspace={workspace} />

          <div className="card log-card">
            <div className="card-title">下载日志</div>
            <LogView entries={workspace.logs} height={160} />
          </div>

          {panels.map((panel) => (
            <section key={panel.slot} className="dl-panel" data-panel-slot={panel.slot}>
              <h2 className="dl-panel-title">{panel.label}</h2>
              {shell?.mountPanel('download', panel.slot)}
            </section>
          ))}
        </div>
      </div>
    </section>
  )
}

export default DownloadFeaturePage
