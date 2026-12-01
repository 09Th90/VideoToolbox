/**
 * 界面美化（未迁）：手写 JSX 兼容层。
 *
 * 为什么没进 schema：这组是「每个板块一张背景图」的数组型数据 + 两个滑杆
 * （数字型），并且没有任何配置键（成对背景路径并未进入 AppConfig），
 * 用当前契约表达会把演示数据伪装成真实配置，所以整组保留。
 */
import { useState } from 'react'
import { BG_PAGES } from '../../../data/mock'
import { Btn, Card, FieldRow, Slider, Switch, useToast } from '../../../ui/primitives'
import { CompatNote } from './CompatNote'

export function AppearanceSection() {
  const toast = useToast()
  const [blurBg, setBlurBg] = useState(false)
  const [mask, setMask] = useState(55)
  const [panelMask, setPanelMask] = useState(0)

  return (
    <Card
      title="界面美化"
      caption="每个板块可单独设置背景图；未单独设置的板块使用全局背景，全局也未设置时保持纯色。支持把图片直接拖进输入框。"
      className="stg-card"
    >
      <CompatNote reason="未 schema 化：本组是数组型演示数据（各板块背景图）+ 数字滑杆，且 AppConfig 内没有对应配置键。" />

      <div id="bgRows">
        {BG_PAGES.map(([key, label]) => (
          <div className="field-row bg-row" key={key}>
            <span className="field-label">{label}</span>
            <div className="ctl hrow">
              <input className="input grow" placeholder="未设置（留空）" />
              <Btn small onClick={() => toast('演示界面', '这是 UI 复刻，该按钮未接入实际功能。', 'info')}>浏览</Btn>
              <Btn small onClick={() => toast('演示界面', '这是 UI 复刻，该按钮未接入实际功能。', 'info')}>清除</Btn>
            </div>
          </div>
        ))}
      </div>
      <FieldRow label="背景遮罩">
        <Slider value={mask} onChange={setMask} showValue />
      </FieldRow>
      <FieldRow label="板块遮罩">
        <Slider value={panelMask} onChange={setPanelMask} showValue />
      </FieldRow>
      <div className="hrow">
        <span className="grow">背景模糊</span>
        <Switch checked={blurBg} onChange={setBlurBg} />
      </div>
      <div className="field-note">
        提示：背景只铺内容区，导航条与标题栏保持原样；字幕编辑页的视频画面不受影响。
      </div>
    </Card>
  )
}
