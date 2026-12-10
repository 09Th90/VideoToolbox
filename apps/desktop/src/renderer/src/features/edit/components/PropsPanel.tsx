// @version 4.22.5

/**
 * 属性面板（右栏）：轨道样式 / 文本 / 对齐并变换 / 外观 四组，骨架对齐
 * refs/subtitle-edit.json 的 visible 控件几何。
 *
 * 控件全部来自 ui/primitives（Combo / Spin / Slider / Btn）；九宫格 = ASS 小键盘
 * 对齐 1-9；样式改动只标记 styleDirty，随保存 persistStyle 落盘。无对应 AssStyle
 * 字段的槽位（轨道预设名 / 跟随对齐）保留本地展示态，不伪造后端通道。
 */
import { useState } from 'react'
import { Btn, Combo, Slider, Spin } from '../../../ui/primitives'
import type { AssStyle, EditorCue } from '../types'
import { DEFAULT_ASS_STYLE } from '../model'

interface PropsPanelProps {
  style: AssStyle | null
  cues: EditorCue[]
  selection: number[]
  positionMs: number
  stats: { nCues: number; totalChars: number }
  currentCue: EditorCue | null
  onSelectPrev: () => void
  onSelectNext: () => void
  onExport: () => void
  onStyleChange: (patch: Partial<AssStyle>) => void
}

const ALIGNMENT_ORDER = [7, 8, 9, 4, 5, 6, 1, 2, 3]

const FONTS = [
  { value: 'Microsoft YaHei', label: 'Microsoft YaHei' },
  { value: 'SimHei', label: 'SimHei（黑体）' },
  { value: 'SimSun', label: 'SimSun（宋体）' },
  { value: 'Noto Sans CJK SC', label: 'Noto Sans CJK SC' }
]

const WEIGHTS = [
  { value: 'Regular', label: 'Regular' },
  { value: 'Bold', label: 'Bold' },
  { value: 'Italic', label: 'Italic' }
]

const STYLE_PRESETS = [
  { value: 'none', label: '无' },
  { value: 'default', label: '默认样式' },
  { value: 'outline', label: '描边样式' }
]

function normalizeHex(value: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000'
}

export function PropsPanel({
  style,
  cues,
  selection,
  positionMs,
  stats,
  currentCue,
  onSelectPrev,
  onSelectNext,
  onExport,
  onStyleChange
}: PropsPanelProps) {
  const current = style ?? DEFAULT_ASS_STYLE
  const selIndex = selection.length === 1 ? selection[0] : -1
  const previewText = currentCue ? currentCue.text.replace(/\n/g, ' ') : '（当前时间点没有字幕）'

  const [preset, setPreset] = useState('none')
  const [followAlign, setFollowAlign] = useState(true)
  const [weight, setWeight] = useState('Regular')

  const toggleFlag = (key: 'bold' | 'italic' | 'underline' | 'strikeout'): void => {
    onStyleChange({ [key]: !current[key] } as Partial<AssStyle>)
  }

  const weightValue = current.italic ? 'Italic' : current.bold ? 'Bold' : weight
  const applyWeight = (value: string): void => {
    setWeight(value)
    if (value === 'Bold') onStyleChange({ bold: true, italic: false })
    else if (value === 'Italic') onStyleChange({ italic: true, bold: false })
    else onStyleChange({ bold: false, italic: false })
  }

  return (
    <aside className="ed-props-panel">
      <div className="ed-props-scroll">
        <div className="ed-props-top">
          <span className="p-title">属性</span>
          <Btn small icon="caretLeft" title="上一条（↑）" onClick={onSelectPrev} />
          <Btn small icon="caretRight" title="下一条（↓）" onClick={onSelectNext} />
          <Btn small onClick={onExport}>导出</Btn>
        </div>

        <div className="props-preview">{previewText}</div>

        {/* 轨道样式 */}
        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">轨道样式</span>
            <Btn small title="新增样式">+</Btn>
          </div>
          <div className="ps-body">
            <Combo value={preset} options={STYLE_PRESETS} onChange={setPreset} />
          </div>
        </div>

        {/* 文本 */}
        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">文本</span>
          </div>
          <div className="ps-body">
            <Combo value={current.font} options={FONTS} onChange={(value) => onStyleChange({ font: value })} />
            <Combo value={weightValue} options={WEIGHTS} onChange={applyWeight} />
            <div className="fmt-row">
              <button type="button" className={`fmt-btn${current.bold ? ' on' : ''}`} title="粗体" onClick={() => toggleFlag('bold')}>B</button>
              <button type="button" className={`fmt-btn${current.italic ? ' on' : ''}`} title="斜体" onClick={() => toggleFlag('italic')}>I</button>
              <button type="button" className={`fmt-btn${current.underline ? ' on' : ''}`} title="下划线" onClick={() => toggleFlag('underline')}>U</button>
              <button type="button" className={`fmt-btn${current.strikeout ? ' on' : ''}`} title="删除线" onClick={() => toggleFlag('strikeout')}>S</button>
            </div>
            <div className="size-row">
              <span className="dim nowrap ed-mini">字体大小</span>
              <Spin value={current.size} min={8} max={200} onChange={(size) => onStyleChange({ size })} />
            </div>
            <Slider value={current.size} min={8} max={120} onChange={(size) => onStyleChange({ size })} />
          </div>
        </div>

        {/* 对齐并变换 */}
        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">对齐并变换</span>
          </div>
          <div className="ps-body align-body">
            <div className="align-left">
              <div className="align-grid">
                {ALIGNMENT_ORDER.map((alignment) => (
                  <button
                    key={alignment}
                    type="button"
                    className={`align-cell${current.alignment === alignment ? ' on' : ''}`}
                    title={`对齐 ${alignment}（改对齐会清除自由位置）`}
                    onClick={() => onStyleChange({ alignment })}
                  >
                    <i />
                  </button>
                ))}
              </div>
              <label className="ed-toggle follow-toggle">
                <input type="checkbox" checked={followAlign} onChange={(e) => setFollowAlign(e.target.checked)} />
                跟随对齐
              </label>
              <Btn small onClick={() => onStyleChange({ pos_x: null, pos_y: null })}>回到对齐</Btn>
            </div>
            <div className="props-num-grid">
              <span>垂直距</span>
              <Spin value={current.margin_v} min={0} max={400} onChange={(margin_v) => onStyleChange({ margin_v })} />
              <span>水平距</span>
              <Spin value={current.margin_l} min={0} max={400} onChange={(margin_l) => onStyleChange({ margin_l })} />
              <span>横向</span>
              <Spin value={current.scale_x} min={20} max={400} onChange={(scale_x) => onStyleChange({ scale_x })} />
              <span>纵向</span>
              <Spin value={current.scale_y} min={20} max={400} onChange={(scale_y) => onStyleChange({ scale_y })} />
              <span>描边</span>
              <Spin value={current.outline} min={0} max={10} step={0.5} onChange={(outline) => onStyleChange({ outline })} />
            </div>
          </div>
        </div>

        {/* 外观 */}
        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">外观</span>
          </div>
          <div className="ps-body">
            <div className="color-row">
              <span className="color-swatch" style={{ background: current.color }} title="填充">
                <input type="color" value={normalizeHex(current.color)} onChange={(e) => onStyleChange({ color: e.target.value })} />
              </span>
              <Btn small>填充</Btn>
            </div>
            <div className="color-row">
              <span className="color-swatch" style={{ background: current.outline_color }} title="描边">
                <input type="color" value={normalizeHex(current.outline_color)} onChange={(e) => onStyleChange({ outline_color: e.target.value })} />
              </span>
              <Btn small>描边</Btn>
            </div>
            <div className="color-row">
              <label className="ed-toggle">
                <input type="checkbox" checked={current.back_color !== '#000000'} onChange={(e) => onStyleChange({ back_color: e.target.checked ? '#808080' : '#000000' })} />
                背景
              </label>
              <Btn small>选色</Btn>
            </div>
            <div className="color-row">
              <label className="ed-toggle">
                <input type="checkbox" checked={current.shadow > 0} onChange={(e) => onStyleChange({ shadow: e.target.checked ? 2 : 0 })} />
                阴影
              </label>
              <Btn small>选色</Btn>
              <Spin value={current.shadow} min={0} max={10} step={0.5} onChange={(shadow) => onStyleChange({ shadow })} />
            </div>
          </div>
        </div>

        <p className="field-note">
          画面上：点一下选中、拖动改位置、拖四角缩放。
        </p>
      </div>
    </aside>
  )
}
