// @version 4.22.5

/**
 * 视频处理宿主页（对齐原版 v3 的三段式）：
 *   视频下载 / 音画合并 / 视频切片，页内分段三等分，各自独立滚动。
 *
 * - 页面只组合，不直接调用任何 IPC；宿主能力全部经 api.ts / hooks；
 * - merge / split 经 shell.listPanels('download') + shell.mountPanel 装配，
 *   不 import 兄弟积木（ADR §8.4 / 门禁第 14 条）。
 */
import { useMemo, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import { LogView, Segmented } from '../../ui/primitives'
import { mediaHostIssue } from './api'
import { useDownloadWorkspace } from './hooks/useDownloadWorkspace'
import { DownloadForm } from './components/DownloadForm'
import { TaskTableCard } from './components/TaskTableCard'
import './styles/download.css'

export function DownloadFeaturePage({
  active,
  api,
  events,
  config,
  shell = null
}: FeaturePageProps) {
  const workspace = useDownloadWorkspace({ api, events, config })
  const panels = shell?.listPanels('download') ?? []
  const hostIssue = mediaHostIssue(api)
  const [tab, setTab] = useState('download')

  const segments = useMemo(
    () => [
      { value: 'download', label: '视频下载' },
      ...panels.map((panel) => ({ value: panel.slot, label: panel.label }))
    ],
    [panels]
  )

  return (
    <section
      className={`page dl-page${active ? ' active' : ''}`}
      id="page-download"
      data-feature="download"
    >
      <div className="seg-top">
        <Segmented value={tab} items={segments} onChange={setTab} />
      </div>

      <div className="stack-host">
        <div className={`seg-pane${tab === 'download' ? ' active' : ''}`} id="pane-download">
          <div className="tab-scroll">
            <div className="tab-stack">
              {hostIssue ? (
                <div className="dl-host-banner">
                  {hostIssue}（请确认 preload 为 P2 及以上版本）
                </div>
              ) : null}

              <DownloadForm workspace={workspace} api={api} />
              <TaskTableCard workspace={workspace} />

              <div className="card log-card">
                <div className="card-title">下载日志</div>
                <LogView entries={workspace.logs} height={104} />
              </div>
            </div>
          </div>
        </div>

        {panels.map((panel) => (
          <div
            key={panel.slot}
            className={`seg-pane${tab === panel.slot ? ' active' : ''}`}
            id={`pane-${panel.slot}`}
            data-panel-slot={panel.slot}
          >
            <div className="tab-scroll">
              <div className="tab-stack">{shell?.mountPanel('download', panel.slot)}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

export default DownloadFeaturePage
