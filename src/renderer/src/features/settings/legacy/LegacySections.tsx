/**
 * 未迁分组与历史快照的聚合。
 *
 * 这一层是「兼容实现」的明确边界：只有这里会直接写具体字段的 JSX。
 * 分组迁成声明式时，从这里删掉对应组件、把字段搬进 groups/*.json 即可；
 * CalibSection 已迁走写回，只保留只读历史快照。
 */
import type { FeatureConfigApi } from '../../../app/feature-types'
import type { SettingsShellContext } from '../runtime/shell'
import { AboutSection } from './AboutSection'
import { AppearanceSection } from './AppearanceSection'
import { CalibSection } from './CalibSection'
import { InterfaceSection } from './InterfaceSection'
import { SyncSection } from './SyncSection'
import { TranslateSection } from './TranslateSection'

export function LegacySections({
  config,
  shell
}: {
  config: FeatureConfigApi
  shell: SettingsShellContext | null
}) {
  return (
    <>
      <div className="engine-section-title">兼容实现与历史快照</div>
      <div className="field-note" style={{ padding: '0 2px' }}>
        以下卡片仍由本积木的 legacy 组件直接渲染；未迁卡片保留原有写回口径，Calib 卡只读展示旧 config 值。
      </div>

      <CalibSection config={config} />

      <div className="engine-section-title">字幕引擎：翻译参数</div>
      <div className="field-note" style={{ padding: '0 2px' }}>
        转录 / 校准 / 合成已由字幕积木与设置服务的 AI 校准组持有，这里只保留翻译引擎运行参数
      </div>

      <TranslateSection config={config} />
      <SyncSection />
      <AppearanceSection />
      <InterfaceSection shell={shell} />
      <AboutSection />
    </>
  )
}
