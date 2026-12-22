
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
import { P3ColorPicker } from './P3ColorPicker'

interface PropsPanelProps {
  /** 当前编辑轨道（样式面板只作用于这条轨道，切换轨道时面板随 key 重置）。 */
  trackName?: string
  trackKind?: 'subtitle' | 'danmaku' | null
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
  // 中文常用（无衬线 / 黑体）
  { value: 'Microsoft YaHei', label: 'Microsoft YaHei（微软雅黑）' },
  { value: 'Microsoft JhengHei', label: 'Microsoft JhengHei（微软正黑）' },
  { value: 'SimHei', label: 'SimHei（黑体）' },
  { value: 'DengXian', label: 'DengXian（等线）' },
  { value: 'PingFang SC', label: 'PingFang SC（苹方）' },
  { value: 'Source Han Sans SC', label: 'Source Han Sans SC（思源黑体）' },
  { value: 'Noto Sans CJK SC', label: 'Noto Sans CJK SC' },
  { value: 'Noto Sans SC', label: 'Noto Sans SC' },
  { value: 'WenQuanYi Micro Hei', label: 'WenQuanYi Micro Hei（文泉驿微米黑）' },
  // 中文常用（衬线 / 楷体 / 圆体 / 书法）
  { value: 'SimSun', label: 'SimSun（宋体）' },
  { value: 'NSimSun', label: 'NSimSun（新宋体）' },
  { value: 'FangSong', label: 'FangSong（仿宋）' },
  { value: 'KaiTi', label: 'KaiTi（楷体）' },
  { value: 'YouYuan', label: 'YouYuan（幼圆）' },
  { value: 'LiSu', label: 'LiSu（隶书）' },
  { value: 'STSong', label: 'STSong（华文宋体）' },
  { value: 'STKaiti', label: 'STKaiti（华文楷体）' },
  { value: 'STXingkai', label: 'STXingkai（华文行楷）' },
  { value: 'STXinwei', label: 'STXinwei（华文新魏）' },
  { value: 'STCaiyun', label: 'STCaiyun（华文彩云）' },
  { value: 'FZYaoTi', label: 'FZYaoTi（方正姚体）' },
  { value: 'FZShuTi', label: 'FZShuTi（方正舒体）' },
  { value: 'Source Han Serif SC', label: 'Source Han Serif SC（思源宋体）' },
  { value: 'Noto Serif CJK SC', label: 'Noto Serif CJK SC' },
  // 外语 / 日韩 / 通用
  { value: 'Arial', label: 'Arial' },
  { value: 'Arial Black', label: 'Arial Black' },
  { value: 'Impact', label: 'Impact' },
  { value: 'Segoe UI', label: 'Segoe UI' },
  { value: 'Verdana', label: 'Verdana' },
  { value: 'Tahoma', label: 'Tahoma' },
  { value: 'Trebuchet MS', label: 'Trebuchet MS' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Times New Roman', label: 'Times New Roman' },
  { value: 'Consolas', label: 'Consolas' },
  { value: 'Meiryo', label: 'Meiryo（日文）' },
  { value: 'Yu Gothic', label: 'Yu Gothic（日文）' },
  { value: 'Malgun Gothic', label: 'Malgun Gothic（韩文）' }
]

const COLOR_SWATCHES = [
  { value: '#FFFFFF', label: '纯白' },
  { value: '#FFF8E1', label: '米白' },
  { value: '#F9F3C4', label: '奶黄' },
  { value: '#FFDE00', label: '字幕黄' },
  { value: '#FFFF00', label: '柠檬黄' },
  { value: '#FFB703', label: '琥珀金' },
  { value: '#FF8C00', label: '亮橙' },
  { value: '#FE8A80', label: '珊瑚红' },
  { value: '#FF3B30', label: '正红' },
  { value: '#C62828', label: '深红' },
  { value: '#FFD9E8', label: '浅粉' },
  { value: '#FF619D', label: '桃红' },
  { value: '#E1BEE7', label: '淡紫' },
  { value: '#BA68C8', label: '紫罗兰' },
  { value: '#6A1B9A', label: '深紫' },
  { value: '#C0F1F5', label: '冰蓝' },
  { value: '#4FC3F7', label: '天蓝' },
  { value: '#469DF3', label: '亮蓝' },
  { value: '#1D3557', label: '深蓝' },
  { value: '#00F5FF', label: '赛博青' },
  { value: '#69F0AE', label: '薄荷绿' },
  { value: '#39FF14', label: '荧光绿' },
  { value: '#81C784', label: '草绿' },
  { value: '#1B4332', label: '墨绿' },
  { value: '#B0BEC5', label: '浅灰' },
  { value: '#4A4238', label: '深棕' },
  { value: '#212121', label: '炭黑' },
  { value: '#000000', label: '纯黑' }
] as const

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
  trackName = '',
  trackKind = null,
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
  const [colorTarget, setColorTarget] = useState<'color' | 'outline_color' | 'back_color'>('color')
  const [p3Open, setP3Open] = useState(true)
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
            {trackName ? (
              <div className="ps-hint" title={trackName}>
                当前轨道：{trackKind === 'danmaku' ? '弹幕' : '字幕'} · {trackName}（独立样式）
              </div>
            ) : null}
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
              <span className="color-hex">{normalizeHex(current.color)}</span>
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
              <span className="color-hex">{normalizeHex(current.outline_color)}</span>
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
            <div className="color-palette-block">
              <div className="color-palette-targets">
                <span className="dim ed-mini">常用色</span>
                <button
                  type="button"
                  className={`fmt-btn${colorTarget === 'color' ? ' on' : ''}`}
                  onClick={() => setColorTarget('color')}
                >
                  填充
                </button>
                <button
                  type="button"
                  className={`fmt-btn${colorTarget === 'outline_color' ? ' on' : ''}`}
                  onClick={() => setColorTarget('outline_color')}
                >
                  {current.border_style === 3 ? '底框' : '描边'}
                </button>
                <button
                  type="button"
                  className={`fmt-btn${colorTarget === 'back_color' ? ' on' : ''}`}
                  onClick={() => setColorTarget('back_color')}
                >
                  阴影
                </button>
              </div>
              <div className="color-palette-grid">
                {COLOR_SWATCHES.map((swatch) => {
                  const active = normalizeHex(current[colorTarget]) === swatch.value
                  return (
                    <button
                      key={swatch.value}
                      type="button"
                      className={`color-palette-item${active ? ' on' : ''}`}
                      style={{ background: swatch.value }}
                      title={`${swatch.label}（${swatch.value}）`}
                      aria-label={`${swatch.label} ${swatch.value}`}
                      onClick={() => onStyleChange({ [colorTarget]: swatch.value })}
                    />
                  )
                })}
              </div>
              <button
                type="button"
                className={`fmt-btn${p3Open ? ' on' : ''}`}
                style={{ width: '100%', height: 22, marginTop: 2, fontWeight: 500, fontSize: 11 }}
                onClick={() => setP3Open((prev) => !prev)}
              >
                {p3Open ? '收起 P3 调色盘' : '展开 100% Display P3 调色盘'}
              </button>
              {p3Open ? (
                <P3ColorPicker
                  value={normalizeHex(current[colorTarget])}
                  targetLabel={colorTarget === 'color' ? '填充' : colorTarget === 'outline_color' ? (current.border_style === 3 ? '底框' : '描边') : '阴影'}
                  onChange={(hex) => onStyleChange({ [colorTarget]: hex })}
                />
              ) : null}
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
