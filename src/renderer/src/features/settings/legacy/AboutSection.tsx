/**
 * 关于（未迁）：纯静态信息卡，不含配置字段，保留为手写卡片。
 */
import { Btn, Card, useToast } from '../../../ui/primitives'
import { CompatNote } from './CompatNote'

export function AboutSection() {
  const toast = useToast()

  return (
    <Card title="关于" caption="视频工具箱 v1.15.4" className="stg-card">
      <CompatNote reason="未 schema 化：纯静态说明卡，没有可声明的配置字段（schema 只描述设置项，不描述文案）。" />

      <div className="body-text dim">内置第三方字幕引擎，许可与来源见 docs/ 下声明文件</div>
      <div className="about-btns">
        <Btn icon="certificate" onClick={() => toast('演示界面', '这是 UI 复刻，该按钮未接入实际功能。', 'info')}>打开许可全文</Btn>
        <Btn icon="document" onClick={() => toast('演示界面', '这是 UI 复刻，该按钮未接入实际功能。', 'info')}>查看组件来源</Btn>
      </div>
    </Card>
  )
}
