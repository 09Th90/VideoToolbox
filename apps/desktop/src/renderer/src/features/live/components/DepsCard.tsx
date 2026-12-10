// @version 4.22.5

/**
 * 首跑依赖卡：本地优先 / 云端可选、缺失组件一键补装、真实下载进度。
 *
 * 事实来源只有 live.status.deps 与 deps_progress 事件：
 * - 不在前端猜测“已安装”，也不把下载中显示成完成；
 * - 本地 ASR 的 Index-Echo 与 faster-whisper 兜底分开标注；
 * - 补装失败保留可操作错误，页面不整页失败（已有本地兜底仍可转写）。
 */
import type {
  LiveDepsComponentKind,
  LiveDepsProgress,
  LiveDepsStatus
} from '../../../../../shared/types'
import { Btn } from '../../../ui/primitives'

interface DepsCardProps {
  deps: LiveDepsStatus | null
  mode: 'local' | 'cloud'
  progress: LiveDepsProgress | null
  installing: LiveDepsComponentKind | null
  running: boolean
  onModeChange: (mode: 'local' | 'cloud') => void
  onInstall: (component: LiveDepsComponentKind) => void
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  const gb = bytes / (1024 * 1024 * 1024)
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`
}

function progressText(progress: LiveDepsProgress): string {
  const suffix =
    progress.total && progress.total > 0
      ? ` · ${fmtBytes(progress.downloaded ?? 0)} / ${fmtBytes(progress.total)}`
      : ''
  return `${progress.message}${suffix}`
}

export function DepsCard({
  deps,
  mode,
  progress,
  installing,
  running,
  onModeChange,
  onInstall
}: DepsCardProps) {
  const captureMissing = deps ? !deps.capture.ok : false
  const localMissing = deps ? !deps.local_asr.ok : false
  const needsInstall = captureMissing || localMissing
  const busy = installing !== null
  const indexEchoReady = deps?.local_asr.backend === 'local-index-echo'
  const fasterFallback = deps?.local_asr.backend === 'local-faster-whisper'

  return (
    <div className="lv-deps" data-testid="live-deps-card">
      <div className="lv-deps-head">
        <div>
          <div className="lv-deps-title">本地优先与组件</div>
          <div className="lv-note">
            本地离线可转写；译文走 Edge 需要网络。云端百炼仅作可选增强，需在「设置 → ASR 语音识别」配置 Key。
          </div>
        </div>
        <div className="lv-mode" role="group" aria-label="后端模式">
          <button
            type="button"
            className={`lv-mode-btn${mode === 'local' ? ' active' : ''}`}
            disabled={busy}
            onClick={() => onModeChange('local')}
          >
            本地优先
          </button>
          <button
            type="button"
            className={`lv-mode-btn${mode === 'cloud' ? ' active' : ''}`}
            disabled={busy}
            title="需要百炼 Key；失败自动回退本地"
            onClick={() => onModeChange('cloud')}
          >
            云端增强
          </button>
        </div>
      </div>

      {!deps ? (
        <div className="lv-note lv-deps-unknown">
          当前 daemon 未上报依赖状态，无法判断补装项；可点「刷新」重试。
        </div>
      ) : (
        <>
          <div className="lv-deps-row">
            <span className={`lv-dep-dot ${deps.capture.ok ? 'ok' : 'missing'}`} aria-hidden="true" />
            <div className="lv-dep-main">
              <strong>系统内录</strong>
              <span className="lv-note">{deps.capture.detail || (deps.capture.ok ? '已就绪' : '未安装')}</span>
            </div>
            {deps.capture.ok ? (
              <span className="lv-dep-state ok">就绪</span>
            ) : (
              <Btn disabled={busy || running} onClick={() => onInstall('capture')}>
                补装内录
              </Btn>
            )}
          </div>

          <div className="lv-deps-row">
            <span className={`lv-dep-dot ${deps.local_asr.ok ? 'ok' : 'missing'}`} aria-hidden="true" />
            <div className="lv-dep-main">
              <strong>本地 ASR</strong>
              <span className="lv-note">
                {indexEchoReady
                  ? 'CrispASR + Index-Echo 已就绪（离线转写）'
                  : fasterFallback
                    ? 'faster-whisper 离线兜底可用；Index-Echo 未补装（可选增强）'
                    : deps.local_asr.detail || '本地 ASR 不可用'}
              </span>
              {deps.local_asr.crispasr?.missing?.length ? (
                <span className="lv-dep-sub">
                  缺少：{deps.local_asr.crispasr.missing.join('、')}
                </span>
              ) : null}
            </div>
            {indexEchoReady ? (
              <span className="lv-dep-state ok">Index-Echo</span>
            ) : (
              <Btn
                disabled={busy || running}
                title={running ? '请先停止实时字幕' : undefined}
                onClick={() => onInstall('local_asr')}
              >
                补装 Index-Echo（约 {fmtBytes(deps.local_asr.download_bytes || deps.package_bytes)}）
              </Btn>
            )}
          </div>

          <div className="lv-deps-row">
            <span className={`lv-dep-dot ${deps.cloud.ok ? 'ok' : 'optional'}`} aria-hidden="true" />
            <div className="lv-dep-main">
              <strong>云端百炼（可选）</strong>
              <span className="lv-note">{deps.cloud.detail || (deps.cloud.ok ? '已配置' : '未配置 Key')}</span>
            </div>
            <span className={`lv-dep-state ${deps.cloud.ok ? 'ok' : 'muted'}`}>
              {deps.cloud.ok ? '可用' : '可选'}
            </span>
          </div>

          {needsInstall ? (
            <div className="lv-deps-actions">
              <Btn primary disabled={busy || running} onClick={() => onInstall('all')}>
                一键补齐缺失组件
              </Btn>
              <span className="lv-note">
                下载约 {fmtBytes(deps.package_bytes)}；补装期间请保持网络连接。
              </span>
            </div>
          ) : null}

          <div className="lv-note lv-deps-license">许可：{deps.license}</div>
        </>
      )}

      {busy || progress ? (
        <div className="lv-deps-progress" role="status" aria-live="polite">
          <div className="lv-progress-track">
            <div
              className={`lv-progress-bar${progress ? '' : ' indeterminate'}`}
              style={progress ? { width: `${Math.max(0, Math.min(100, progress.percent))}%` } : undefined}
            />
          </div>
          <div className="lv-note">
            {progress
              ? progressText(progress)
              : '正在检查组件与下载源…'}
          </div>
        </div>
      ) : null}
    </div>
  )
}
