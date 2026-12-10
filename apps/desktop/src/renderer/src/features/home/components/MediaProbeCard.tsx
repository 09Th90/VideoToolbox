// @version 4.22.5

/**
 * 媒体信息卡：dialog.pickMedia → info.probe 的完整状态机。
 *
 * 加载、取消、失败、空结果与“服务未接线”分别渲染，不使用 mock 数据补位。
 * 选择只返回路径；元信息一律以 info:probe 的 info 为准。
 */
import type { HomePickResult, HomeProbeResult, HomeServiceAvailability } from '../types'
import type { MediaInfo } from '../../../../../shared/types'
import { fmtBytes, fmtDuration } from '../../../lib/format'
import { Btn } from '../../../ui/primitives'
import { Icon } from '../../../ui/Icon'

export type MediaPhase = 'idle' | 'picking' | 'probing'

const KIND_LABEL: Record<MediaInfo['kind'], string> = {
  video: '视频',
  audio: '音频',
  subtitle: '字幕'
}

export function MediaProbeCard({
  phase,
  pick,
  probe,
  pickRoute,
  infoRoute,
  onPick
}: {
  phase: MediaPhase
  pick: HomePickResult | null
  probe: HomeProbeResult | null
  pickRoute: HomeServiceAvailability | undefined
  infoRoute: HomeServiceAvailability | undefined
  onPick: () => void
}) {
  const busy = phase !== 'idle'
  const picked = pick?.state === 'picked' ? pick.file : null
  const probed = probe?.state === 'ok' ? probe.info : null
  const pickBlocked = !pickRoute || pickRoute.state === 'unavailable'

  return (
    <section className="card home-card home-media-card">
      <div className="home-card-head">
        <div>
          <div className="card-title">媒体信息</div>
          <div className="card-caption">选择媒体 → info.probe，只展示真实返回</div>
        </div>
        <Btn primary small icon="folder" onClick={onPick} disabled={busy || pickBlocked}>
          {busy ? '处理中…' : picked ? '重新选择' : '选择媒体'}
        </Btn>
      </div>

      <div className="home-route-chips">
        <RouteChip label="dialog.pickMedia" route={pickRoute} />
        <RouteChip label="info.probe" route={infoRoute} />
      </div>

      {busy ? (
        <div className="home-busy">
          <span className="home-spinner" />
          <span>
            {phase === 'picking' ? '等待选择对话框…' : `正在探测 ${picked?.name ?? '所选文件'}…`}
          </span>
        </div>
      ) : null}

      {!busy && !pick ? (
        <div className="home-media-empty">
          <span className="home-media-empty-icon"><Icon name="media" size={36} /></span>
          <div className="home-media-empty-title">尚未选择媒体</div>
          <div className="home-media-empty-note">
            选择视频 / 音频 / 字幕后，由 info.probe 读取大小、时长与流信息。
          </div>
          {pickBlocked ? (
            <div className="home-inline-warn">{pickRoute?.reason ?? 'dialog.pickMedia 未接线。'}</div>
          ) : null}
        </div>
      ) : null}

      {!busy && pick?.state === 'canceled' ? (
        <Notice tone="warn" title="已取消选择" text={pick.reason} />
      ) : null}

      {!busy && pick?.state === 'failed' ? (
        <Notice tone="error" title="选择失败" text={pick.reason} />
      ) : null}

      {!busy && pick?.state === 'unavailable' ? (
        <Notice tone="muted" title="选择服务未接线" text={pick.reason} />
      ) : null}

      {!busy && picked && !probe ? (
        <Notice
          tone="warn"
          title="已选择文件，但 info.probe 未返回"
          text="页面没有拿到探测结果；下方仅保留选择对话框返回的路径。"
        />
      ) : null}

      {!busy && probe && probe.state !== 'ok' ? (
        <Notice
          tone={probe.state === 'failed' ? 'error' : probe.state === 'unavailable' ? 'muted' : 'warn'}
          title={
            probe.state === 'failed'
              ? 'info.probe 失败'
              : probe.state === 'unavailable'
                ? 'info.probe 未接线'
                : 'info.probe 返回空结果'
          }
          text={probe.reason}
        />
      ) : null}

      {!busy && probed ? <InfoPanel info={probed} transport={probe?.transport ?? ''} /> : null}

      {!busy && !probed && picked ? <PickedPanel pick={picked} /> : null}

      <div className="home-footnote">
        加载、取消、失败与空结果都按服务真实返回展示；服务缺失时只显示原因，不补示例数据。
      </div>
    </section>
  )
}

function RouteChip({ label, route }: { label: string; route: HomeServiceAvailability | undefined }) {
  const ready = route?.state === 'ready'
  return (
    <span className="home-route-chip" title={route?.reason || route?.transport}>
      <span className="home-mono">{label}</span>
      <span className={`home-badge ${ready ? 'ok' : 'unavailable'}`}>{ready ? '已接线' : '未接线'}</span>
    </span>
  )
}

function InfoPanel({ info, transport }: { info: MediaInfo; transport: string }) {
  const resolution =
    info.video?.width && info.video?.height ? `${info.video.width} × ${info.video.height}` : '—'

  return (
    <div className="home-media-info">
      <div className="home-media-list-head">
        <span>info.probe 结果 · {KIND_LABEL[info.kind]}</span>
        <span className="home-dim">{transport}</span>
      </div>

      <div className="home-info-grid">
        <InfoRow label="文件" value={baseName(info.path)} title={info.path} />
        <InfoRow label="格式" value={info.format || '—'} />
        <InfoRow label="大小" value={fmtBytes(info.sizeBytes ?? undefined)} />
        <InfoRow label="时长" value={fmtDuration(info.durationSec ?? undefined)} />
        <InfoRow label="流数量" value={info.nStreams ?? '—'} />
        {info.video ? (
          <>
            <InfoRow label="视频编码" value={info.video.codec || '—'} />
            <InfoRow label="分辨率" value={resolution} />
            <InfoRow label="帧率" value={info.video.fps ? `${info.video.fps} fps` : '—'} />
          </>
        ) : null}
        {info.audio ? (
          <>
            <InfoRow label="音频编码" value={info.audio.codec || '—'} />
            <InfoRow label="声道" value={info.audio.channels ?? '—'} />
            <InfoRow label="采样率" value={info.audio.sampleRate ? `${info.audio.sampleRate} Hz` : '—'} />
          </>
        ) : null}
        {info.kind === 'subtitle' ? (
          <>
            <InfoRow label="字幕条目" value={info.nCues ?? '—'} />
            <InfoRow label="时间跨度" value={info.timeSpan || '—'} />
            <InfoRow label="已翻译" value={info.nTranslated ?? '—'} />
          </>
        ) : null}
      </div>

      <div className="home-media-path" title={info.path}>{info.path}</div>
    </div>
  )
}

function PickedPanel({ pick }: { pick: { path: string; name: string; kind?: MediaInfo['kind'] } }) {
  return (
    <div className="home-media-info unprobed">
      <div className="home-media-list-head">
        <span>选择结果 · 未经 info.probe</span>
        <span className="home-dim">{pick.kind ? KIND_LABEL[pick.kind] : '类型未知'}</span>
      </div>
      <div className="home-media-name" title={pick.path}>{pick.name}</div>
      <div className="home-media-path" title={pick.path}>{pick.path}</div>
    </div>
  )
}

function InfoRow({ label, value, title }: { label: string; value: string | number; title?: string }) {
  return (
    <>
      <span className="home-info-label">{label}</span>
      <span className="home-info-value" title={title}>{value}</span>
    </>
  )
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

function Notice({
  tone,
  title,
  text
}: {
  tone: 'warn' | 'error' | 'muted'
  title: string
  text: string
}) {
  return (
    <div className={`home-notice ${tone}`}>
      <Icon name={tone === 'error' ? 'warning' : 'info'} size={15} />
      <div>
        <div className="home-notice-title">{title}</div>
        <div className="home-notice-text">{text}</div>
      </div>
    </div>
  )
}
