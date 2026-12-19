// @version 4.24.0

/**
 * 属性面板（右栏）：轨道样式 / 文本 / 对齐并变换 / 外观 四组，骨架对齐
 * refs/subtitle-edit.json 的 visible 控件几何。
 *
 * 控件全部来自 ui/primitives（Combo / Spin / Slider / Btn）；九宫格 = ASS 小键盘
 * 对齐 1-9；样式改动只标记 styleDirty，随保存 persistStyle 落盘。无对应 AssStyle
 * 字段的槽位（轨道预设名 / 跟随对齐）保留本地展示态，不伪造后端通道。
 */
import { useRef, useState } from 'react'
import { Btn, Combo, Slider, Spin } from '../../../ui/primitives'
import type { AssStyle, EditorCue, StylePreset, StylePresetFont } from '../types'
import { DEFAULT_ASS_STYLE, scalePresetStyle } from '../model'

interface PropsPanelProps {
  style: AssStyle | null
  cues: EditorCue[]
  selection: number[]
  positionMs: number
  stats: { nCues: number; totalChars: number }
  currentCue: EditorCue | null
  /** 样式预设库（edit:presets-list）；空数组时下拉只有「不使用预设」。 */
  presets: StylePreset[]
  /** 数据包附带字体（family 已从字体 name 表解析）。 */
  presetFonts: StylePresetFont[]
  /** 宿主实际读取的库目录；列表为空时显示，便于定位「目录不对」。 */
  presetDir: string
  presetBusy: boolean
  presetMessage: string | null
  onImportPresets: () => void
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

const STYLE_PRESETS_FALLBACK = [{ value: '', label: '不使用预设' }]

/** `<input type="color">` 只接受 6 位 hex：3 位展开、8 位取前 6 位，非法才回落黑。 */
function normalizeHex(value: string): string {
  const raw = String(value || '').trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return ('#' + raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]).toUpperCase()
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return '#' + raw.toUpperCase()
  if (/^[0-9a-fA-F]{8}$/.test(raw)) return '#' + raw.slice(0, 6).toUpperCase()
  return '#000000'
}

export function PropsPanel({
  style,
  cues,
  selection,
  positionMs,
  stats,
  currentCue,
  presets,
  presetFonts,
  presetDir,
  presetBusy,
  presetMessage,
  onImportPresets,
  onSelectPrev,
  onSelectNext,
  onExport,
  onStyleChange
}: PropsPanelProps) {
  const current = style ?? DEFAULT_ASS_STYLE
  const selIndex = selection.length === 1 ? selection[0] : -1
  const previewText = currentCue ? currentCue.text.replace(/\n/g, ' ') : '（当前时间点没有字幕）'

  const [preset, setPreset] = useState('')
  const [followAlign, setFollowAlign] = useState(true)
  const [weight, setWeight] = useState('Regular')
  // 选色按钮只是触发隐藏的 <input type="color">，避免两个假的死按钮。
  const colorInputRef = useRef<HTMLInputElement>(null)
  const outlineInputRef = useRef<HTMLInputElement>(null)
  const backInputRef = useRef<HTMLInputElement>(null)

  const presetOptions = presets.length
    ? [
        ...STYLE_PRESETS_FALLBACK,
        ...presets.map((item) => ({
          value: item.id,
          label: `${item.name}${item.nameEn ? ` · ${item.nameEn}` : ''}`
        }))
      ]
    : STYLE_PRESETS_FALLBACK

  // 数据包字体用字体 name 表的 family 作为 Fontname（libass 按 family 匹配）；
  // 与内置字体同族时不重复列出。
  const fontOptions = [
    ...FONTS,
    ...presetFonts
      .filter((font) => !FONTS.some((builtin) => builtin.value === font.family))
      .map((font) => {
        const base = font.file.replace(/\.[^.]+$/, '')
        const label =
          font.family === base ? `${font.family}（数据包）` : `${font.family}（数据包 · ${font.file}）`
        return { value: font.family, label }
      })
  ]

  const applyPreset = (id: string): void => {
    setPreset(id)
    const hit = presets.find((item) => item.id === id)
    if (hit) onStyleChange(scalePresetStyle(hit.style, hit.basisSize, current.size))
  }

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
            <Btn
              small
              title={presetBusy ? '正在导入…' : '导入样式数据包（zip）'}
              disabled={presetBusy}
              onClick={onImportPresets}
            >
              {presetBusy ? '…' : '+'}
            </Btn>
          </div>
          <div className="ps-body">
            <Combo value={preset} options={presetOptions} onChange={applyPreset} />
            {presetMessage ? (
              <div className="ps-hint">{presetMessage}</div>
            ) : presets.length ? null : (
              <div className="ps-hint">
                预设库为空{presetDir ? `（${presetDir}）` : ''}：点「+」导入 zip，或检查该目录下的 presets.json
              </div>
            )}
          </div>
        </div>

        {/* 文本 */}
        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">文本</span>
          </div>
          <div className="ps-body">
            <Combo value={current.font} options={fontOptions} onChange={(value) => onStyleChange({ font: value })} />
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
              <Spin value={current.outline} min={0} max={24} step={0.5} onChange={(outline) => onStyleChange({ outline })} />
            </div>
          </div>
        </div>

        {/* 外观 */}
        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">外观</span>
          </div>
          <div className="ps-body">
            {/* BorderStyle：1=描边+阴影，3=不透明底框。libass 底框用 OutlineColour
                当填充色、Outline 当内边距，BackColour 只画阴影。 */}
            <div className="color-row" title="BorderStyle：描边（OutlineColour=描边色）或 底框（OutlineColour=底框填充色）">
              <button
                type="button"
                className={`fmt-btn${current.border_style === 3 ? '' : ' on'}`}
                onClick={() => onStyleChange({ border_style: 1 })}
              >
                描边
              </button>
              <button
                type="button"
                className={`fmt-btn${current.border_style === 3 ? ' on' : ''}`}
                onClick={() => onStyleChange({ border_style: 3 })}
              >
                底框
              </button>
            </div>
            <div className="color-row">
              <span className="color-swatch" style={{ background: current.color }} title="填充">
                <input type="color" value={normalizeHex(current.color)} onChange={(e) => onStyleChange({ color: e.target.value })} />
              </span>
              <Btn small onClick={() => colorInputRef.current?.click()}>填充</Btn>
              <input
                ref={colorInputRef}
                type="color"
                aria-hidden="true"
                tabIndex={-1}
                style={{ display: 'none' }}
                value={normalizeHex(current.color)}
                onChange={(e) => onStyleChange({ color: e.target.value })}
              />
            </div>
            <div className="color-row">
              <span
                className="color-swatch"
                style={{ background: current.outline_color }}
                title={current.border_style === 3 ? '底框色（OutlineColour）' : '描边色（OutlineColour）'}
              >
                <input type="color" value={normalizeHex(current.outline_color)} onChange={(e) => onStyleChange({ outline_color: e.target.value })} />
              </span>
              <Btn small onClick={() => outlineInputRef.current?.click()}>
                {current.border_style === 3 ? '底框色' : '描边'}
              </Btn>
            </div>
            <div className="color-row">
              <label className="ed-toggle" title="不透明底框（BorderStyle=3）：底色用上面的底框色，描边数值作框内边距">
                <input
                  type="checkbox"
                  checked={current.border_style === 3}
                  onChange={(e) => onStyleChange({ border_style: e.target.checked ? 3 : 1 })}
                />
                底框
              </label>
              <Btn small onClick={() => outlineInputRef.current?.click()}>选色</Btn>
              <input
                ref={outlineInputRef}
                type="color"
                aria-hidden="true"
                tabIndex={-1}
                style={{ display: 'none' }}
                value={normalizeHex(current.outline_color)}
                onChange={(e) => onStyleChange({ outline_color: e.target.value })}
              />
            </div>
            <div className="color-row">
              <label className="ed-toggle">
                <input
                  type="checkbox"
                  checked={current.shadow > 0}
                  onChange={(e) => onStyleChange({ shadow: e.target.checked ? 2 : 0 })}
                />
                阴影
              </label>
              <Btn small onClick={() => backInputRef.current?.click()}>选色</Btn>
              <input
                ref={backInputRef}
                type="color"
                aria-hidden="true"
                tabIndex={-1}
                style={{ display: 'none' }}
                value={normalizeHex(current.back_color)}
                onChange={(e) => onStyleChange({ back_color: e.target.value })}
              />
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
