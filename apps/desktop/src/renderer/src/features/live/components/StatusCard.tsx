// @version 4.22.5

/**
 * 状态卡：运行状态文案、关键统计项、SRT 路径、悬浮窗状态回显。
 * 全部数据来自 live.status 快照与 overlay:state 平面，不写死示例值。
 */
import { Card } from '../../../ui/primitives'
import type { LiveStatus, OverlayState } from '../../../../../shared/types'

interface StatusCardProps {
  status: LiveStatus | null
  statusText: string
  srtPath: string
  overlay: OverlayState | null
  className?: string
}

const ROUTER_LABEL: Record<string, string> = {
  CLOUD: '云端',
  LOCAL: '本地',
  PROBING: '探测中'
}

function statsLine(status: LiveStatus): string {
  const stats = status.stats
  const dropped = stats.bus.dropped_oldest + stats.bus.dropped_stale
  const latency = stats.cloud.last_latency_s
  const calib = stats.calib.normalized > 0 ? String(stats.calib.normalized) : '直通'
  return [
    `模式：${stats.router.mode === 'cloud' ? '云端增强' : '本地优先'}`,
    `ASR：${stats.asr_configured ? '已配置' : '未配置'}`,
    `本地引擎：${stats.local_configured ? stats.local.name || '在位' : '未安装'}`,
    `状态：${ROUTER_LABEL[stats.router.state] ?? stats.router.state}`,
    `段：${stats.segments_produced}`,
    `队列：${stats.bus.pending}`,
    `丢段：${dropped}`,
    `ASR 延迟：${latency}s`,
    `校准：${calib}`
  ].join(' · ')
}

export function StatusCard({ status, statusText, srtPath, overlay, className = '' }: StatusCardProps) {
  return (
    <Card title="运行状态" className={className}>
      <div className="lv-status">
        <strong className="lv-status-text">{statusText}</strong>
      </div>
      <div className="lv-note">{status ? statsLine(status) : 'ASR：未检测 · 本地引擎：未检测'}</div>
      <div className="lv-note lv-srt">SRT：{srtPath || '—'}</div>

      <div className="lv-row lv-overlay">
        <span className="lv-label">悬浮窗</span>
        <span className="lv-note">
          {overlay
            ? `${overlay.visible ? '可见' : '隐藏'} · 字号 主 ${overlay.fontMain} / 副 ${overlay.fontSub} · 穿透 ${overlay.clickThrough ? '开启' : '关闭'}`
            : '悬浮窗平面不可用'}
        </span>
      </div>
      {overlay?.clickThrough ? (
        <div className="lv-note lv-through">穿透中：滚轮与拖动不可用</div>
      ) : null}
    </Card>
  )
}
