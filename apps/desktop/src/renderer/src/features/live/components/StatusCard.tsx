// @version 4.26.0

/**
 * 状态卡：运行状态文案、关键统计项、SRT 路径、悬浮窗状态回显与尺寸控件。
 * 全部数据来自 live.status 快照与 overlay:state 平面，不写死示例值。
 * 尺寸控件只下发字号 / 宽度命令，真实几何以主进程 overlay:state.bounds 为准。
 */
import { Card } from '../../../ui/primitives'
import type { LiveStatus, OverlayState } from '../../../../../shared/types'

interface StatusCardProps {
  status: LiveStatus | null
  statusText: string
  srtPath: string
  overlay: OverlayState | null
  /** 字号 ±2；悬浮窗平面不可用时为空。 */
  onFontStep?: (delta: number) => void
  /** 宽度 ±80px；悬浮窗平面不可用时为空。 */
  onWidthStep?: (delta: number) => void
  /** 关闭穿透；穿透态下悬浮窗收不到鼠标，这是唯一恢复入口。 */
  onDisableClickThrough?: () => void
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

export function StatusCard({
  status,
  statusText,
  srtPath,
  overlay,
  onFontStep,
  onWidthStep,
  onDisableClickThrough,
  className = ''
}: StatusCardProps) {
  const sizeEnabled = Boolean(overlay?.visible && onFontStep && onWidthStep)
  const sizeText = overlay?.bounds
    ? `${Math.round(overlay.bounds.w)} × ${Math.round(overlay.bounds.h)}`
    : '默认尺寸'

  return (
    <Card title="运行状态" className={className}>
      <div className="lv-status">
        <strong className="lv-status-text">{statusText}</strong>
      </div>
      <div className="lv-note">{status ? statsLine(status) : 'ASR：未检测 · 本地引擎：未检测'}</div>
      <div className="lv-note lv-srt">SRT：{srtPath || '—'}</div>

      <div className="lv-row lv-overlay">
        <span className="lv-label">悬浮窗</span>
        <span className="lv-note lv-grow">
          {overlay
            ? `${overlay.visible ? '可见' : '隐藏'} · 字号 主 ${overlay.fontMain} / 副 ${overlay.fontSub} · 穿透 ${overlay.clickThrough ? '开启' : '关闭'}`
            : '悬浮窗平面不可用'}
        </span>
      </div>

      <div className="lv-row lv-overlay-size">
        <span className="lv-label">尺寸</span>
        <button
          type="button"
          className="btn lv-size-btn"
          disabled={!sizeEnabled}
          onClick={() => onFontStep?.(-2)}
          title="字号 −2（也可在悬浮窗上滚轮缩小）"
        >
          字号 −
        </button>
        <button
          type="button"
          className="btn lv-size-btn"
          disabled={!sizeEnabled}
          onClick={() => onFontStep?.(2)}
          title="字号 +2（也可在悬浮窗上滚轮放大）"
        >
          字号 +
        </button>
        <button
          type="button"
          className="btn lv-size-btn"
          disabled={!sizeEnabled}
          onClick={() => onWidthStep?.(-80)}
          title="宽度 −80px（也可拖悬浮窗左右边缘）"
        >
          宽度 −
        </button>
        <button
          type="button"
          className="btn lv-size-btn"
          disabled={!sizeEnabled}
          onClick={() => onWidthStep?.(80)}
          title="宽度 +80px（也可拖悬浮窗左右边缘）"
        >
          宽度 +
        </button>
        <span className="lv-note">{sizeText}</span>
      </div>

      {overlay ? (
        <div className="lv-note lv-overlay-tip">
          {overlay.visible
            ? '悬浮窗上：顶部横条或卡片拖动移动 · 左右边缘 / 底部斜角调宽 · 高度随字幕自动适应'
            : '显示悬浮窗后可在窗上拖动 / 拖边缘调宽，或点上面的字号与宽度按钮'}
        </div>
      ) : null}
      {overlay?.clickThrough ? (
        <div className="lv-row lv-through">
          <span className="lv-note">穿透中：悬浮窗收不到鼠标，无法拖动 / 调宽 / 右键菜单</span>
          {onDisableClickThrough ? (
            <button
              type="button"
              className="btn lv-size-btn"
              onClick={() => onDisableClickThrough()}
              title="关闭鼠标穿透，恢复拖动与右键菜单"
            >
              取消穿透
            </button>
          ) : null}
        </div>
      ) : null}
    </Card>
  )
}
