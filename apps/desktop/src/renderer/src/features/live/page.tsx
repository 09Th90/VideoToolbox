/**
 * 实时字幕积木页面（默认导出即被自动发现）。
 *
 * 只使用 FeaturePageProps 的 api / config / events / shell 四个口子：
 * - api     ：preload 白名单，在本积木 live-api.ts 内再包一层，页面不碰通道名；
 * - config  ：本页配置归 live daemon 自身（live.config.get/set），不读写全局 AppConfig；
 * - events  ：壳层事件总线；页内提示同时 emit 一份 live:notice；
 * - shell   ：本页无跨页跳转需求。
 *
 * 三态：首拉中 / daemon 不可用（如实显示原因 + 重试）/ 就绪（空字幕引导或字幕流 + 日志）。
 */
import type { FeaturePageProps } from '../../app/feature-types'
import { Card } from '../../ui/primitives'
import { useLiveWorkspace } from './use-live'
import { SourcePicker } from './components/SourcePicker'
import { ParamPanel } from './components/ParamPanel'
import { ControlBar } from './components/ControlBar'
import { DepsCard } from './components/DepsCard'
import { StatusCard } from './components/StatusCard'
import { CueTable } from './components/CueTable'
import { LogPanel } from './components/LogPanel'
import { EmptyState } from './components/EmptyState'
import { sourceLabel } from './live-types'
import './styles/live.css'

export function LiveFeaturePage({ active, api, config, events, shell = null }: FeaturePageProps) {
  const workspace = useLiveWorkspace({ api, config, events, shell })

  const busy = workspace.busyOp !== null || workspace.installing !== null
  const loading = workspace.conn === 'idle' || workspace.conn === 'starting'
  const failed = workspace.conn === 'failed'
  const overlayVisible = workspace.overlay?.visible ?? false
  const outDirAvailable = Boolean(workspace.srtPath || workspace.textDir)
  const outDirReason = '尚未产出 SRT，输出目录不可用'

  const statusText = !workspace.status
    ? '未开始'
    : workspace.running
      ? `运行中 · ${sourceLabel(workspace.sourceKind)}`
      : '已停止'

  return (
    <section className={`page lv-page${active ? ' active' : ''}`} id="page-live" data-feature="live">
      <div className="lv-head">
        <div className="lv-title">实时字幕</div>
        <div className="lv-caption">
          系统内录 / 麦克风 / WAV 回归三音源实时双语字幕；默认本地优先、离线可转写，
          云端百炼仅作可选增强（需 Key），同步增量输出 SRT。
        </div>
      </div>

      <div className="lv-scroll">
        <div className="lv-stack">
          {!workspace.streamAvailable ? (
            <div className="lv-banner" role="status">
              事件流不可用：状态与字幕可能不实时，可点「刷新设备」或「重试连接」手动拉取。
            </div>
          ) : null}

          {workspace.notice ? (
            <div className={`lv-notice lv-notice-${workspace.notice.kind}`} role="status">
              <strong className="lv-notice-title">{workspace.notice.title}</strong>
              {workspace.notice.message ? (
                <span className="lv-notice-text">{workspace.notice.message}</span>
              ) : null}
            </div>
          ) : null}

          {loading ? (
            <EmptyState variant="loading" />
          ) : failed ? (
            <EmptyState
              variant="failed"
              message={workspace.connReason}
              busy={busy}
              onRetry={() => void workspace.refresh()}
            />
          ) : (
            <>
              <DepsCard
                deps={workspace.deps}
                mode={workspace.backendMode}
                progress={workspace.depsProgress}
                installing={workspace.installing}
                running={workspace.running}
                onModeChange={(mode) => void workspace.selectBackendMode(mode)}
                onInstall={(component) => void workspace.installDeps(component)}
              />

              <Card title="采集与识别">
                <SourcePicker
                  sourceKind={workspace.sourceKind}
                  device={workspace.device}
                  devices={workspace.devices}
                  deviceNote={workspace.deviceNote}
                  wavPath={workspace.wavPath}
                  running={workspace.running}
                  busy={busy}
                  onSourceChange={workspace.selectSource}
                  onDeviceChange={workspace.selectDevice}
                  onRefresh={() => void workspace.refreshDevices()}
                  onBrowseWav={() => void workspace.browseWav()}
                  onWavChange={workspace.setWavPath}
                />
                <ParamPanel
                  calibMode={workspace.calibMode}
                  srtEnabled={workspace.srtEnabled}
                  onCalibChange={workspace.selectCalib}
                />
                <ControlBar
                  running={workspace.running}
                  busy={busy}
                  overlayVisible={overlayVisible}
                  overlayAvailable={workspace.overlayAvailable}
                  outDirAvailable={outDirAvailable}
                  outDirReason={outDirReason}
                  onStart={() => void workspace.start()}
                  onStop={() => void workspace.stop()}
                  onToggleOverlay={workspace.toggleOverlay}
                  onOpenDir={() => void workspace.openOutDir()}
                />
              </Card>

              <StatusCard
                status={workspace.status}
                statusText={statusText}
                srtPath={workspace.srtPath}
                overlay={workspace.overlay}
              />

              <CueTable cues={workspace.cues} />

              <LogPanel entries={workspace.logs} />
            </>
          )}
        </div>
      </div>
    </section>
  )
}

export default LiveFeaturePage
