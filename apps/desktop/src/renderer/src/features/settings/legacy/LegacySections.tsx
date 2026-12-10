// @version 4.22.5

/**
 * 未迁卡片的聚合入口。
 *
 * 现在只剩三张：Calib 只读历史快照、Sync 同步状态、About 静态信息。
 * 界面组已迁到 groups/ui.json（config.save 真配置），界面美化卡因没有真实背景渲染链路已移除。
 * 这里也是契约测试统计「legacy 卡片数」的静态清单来源。
 */
import type { FeatureConfigApi } from '../../../app/feature-types'
import type { SettingsApi } from '../api'
import { AboutSection } from './AboutSection'
import { CalibSection } from './CalibSection'
import { SyncSection } from './SyncSection'

export function LegacySections({ config, service }: { config: FeatureConfigApi; service?: SettingsApi }) {
  return (
    <>
      <div className="engine-section-title">历史快照与说明项</div>
      <div className="field-note" style={{ padding: '0 2px' }}>
        以下卡片只读展示旧 config 值；同步与关于卡展示当前真实状态。
      </div>

      <CalibSection config={config} />
      <SyncSection config={config} service={service} />
      <AboutSection service={service} />
    </>
  )
}
