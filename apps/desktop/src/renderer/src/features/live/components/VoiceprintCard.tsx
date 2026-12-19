// @version 4.24.0

/**
 * 实时字幕声纹过滤卡：只选择目标模板，不复制声纹录入/模型下载。
 *
 * 口径（2026-12-11）：
 * - 默认关闭，纯新增选项；开启后只影响下一次启动，不改当前正在输出的字幕；
 * - 声纹库复用「语音转录 → 主播声纹」的模板，本卡只读列表；
 * - 运行中禁止切换，避免同一场字幕里新旧目标混在一起。
 */
import type { LiveVoiceprintStats } from '../../../../../shared/types'
import { Btn, Card, Combo, Switch } from '../../../ui/primitives'

interface VoiceprintCardProps {
  templates: string[]
  enabled: boolean
  name: string
  busy: boolean
  running: boolean
  stats?: LiveVoiceprintStats
  onChange: (enabled: boolean, name: string) => void
  onRefresh: () => void
  className?: string
}

export function VoiceprintCard({
  templates,
  enabled,
  name,
  busy,
  running,
  stats,
  onChange,
  onRefresh,
  className = ''
}: VoiceprintCardProps) {
  const hasTemplates = templates.length > 0
  const canEdit = !running && !busy
  const options = hasTemplates
    ? templates.map((item) => ({ value: item, label: item }))
    : [{ value: '', label: '（暂无模板）' }]

  const hint = !hasTemplates
    ? '还没有声纹模板。先到「语音转录 → 主播声纹」录入目标角色的干净声音并命名；本卡只负责选择，不重复录入。'
    : running
      ? '运行中不可切换声纹。停止后重新开始，新设置才会生效；当前字幕不受影响。'
      : enabled
        ? `只保留与「${name || '未选择'}」相似的整句；边界长句按平衡策略保留，开启后不显示预识别。`
        : '默认关闭。开启后只影响下一次启动，当前正在输出的字幕不变。'

  const threshold = stats && stats.threshold != null ? stats.threshold.toFixed(2) : ''
  const active = stats ? stats.enabled : enabled
  const statusText = active
    ? stats
      ? `保留 ${stats.kept} · 丢弃 ${stats.dropped}` +
        (stats.review_kept ? ` · 存疑保留 ${stats.review_kept}` : '') +
        (threshold ? ` · 阈值 ${threshold}` : '') +
        (stats.ready ? '' : ' · 启动时校验')
      : '已开启：下次开始前校验模板与模型'
    : '未启用：所有说话人的字幕仍会输出'

  return (
    <Card
      title="声纹过滤"
      caption="新增选项，默认关闭；只影响下一次开始，只筛字幕不改声音。"
      className={`lv-section lv-section-vp ${className}`.trim()}
    >
      <div className="lv-row lv-vp-row">
        <span className="lv-label lv-label-221">目标声纹</span>
        <div className={`lv-combo-221${!canEdit || !hasTemplates ? ' lv-disabled' : ''}`}>
          <Combo
            value={name}
            options={options}
            displayText={name || '（请选择）'}
            onChange={(value) => onChange(enabled, value)}
            title={hasTemplates ? '选择要保留的声纹模板' : '还没有录入声纹'}
          />
        </div>
        <Switch
          checked={enabled}
          disabled={!canEdit || (!hasTemplates && !enabled)}
          onChange={(checked) => onChange(checked, name || templates[0] || '')}
          title="只保留目标声纹的字幕；先停止再切换"
        />
        <span className="lv-note">只保留目标声纹</span>
        <Btn small onClick={onRefresh} disabled={running || busy}>
          刷新声纹库
        </Btn>
      </div>
      <div className="lv-vp-hint">{hint}</div>
      <div className="lv-vp-status">{statusText}</div>
    </Card>
  )
}
