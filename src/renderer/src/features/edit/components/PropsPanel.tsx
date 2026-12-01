/**
 * 属性面板（右栏）：预览回显 + 文字 / 位置 / 外观 三段（行为清单 §8）。
 *
 * 控件全部来自 ui/primitives（Spin / Slider / Combo）；九宫格 = ASS 小键盘
 * 对齐 1-9；POS_KEYS 语义在工作区 updateStyle 内落实（改对齐/边距清自由
 * 位置）；样式改动只标记 styleDirty，随保存 persistStyle 落盘。
 */
import { Btn, Combo, Slider, Spin } from '../../../ui/primitives'
import type { AssStyle, EditorCue } from '../types'
import { msToShortClock } from '../model'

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

const BORDER_STYLES = [
  { value: '1', label: '描边 + 阴影（1）' },
  { value: '3', label: '不透明底框（3）' }
]

const COLOR_SLOTS: Array<{ key: 'color' | 'outline_color' | 'back_color'; label: string }> = [
  { key: 'color', label: '字体颜色' },
  { key: 'outline_color', label: '描边颜色' },
  { key: 'back_color', label: '背景 / 阴影色' }
]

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
  const current = style
  const selIndex = selection.length === 1 ? selection[0] : -1
  const previewText = currentCue ? currentCue.text.replace(/\n/g, ' ') : '（当前时间点没有字幕）'

  if (!current) {
    return (
      <aside className="ed-props-panel">
        <div className="ed-props-scroll">
          <p className="field-note">样式未载入；打开或新建字幕后可编辑。</p>
        </div>
      </aside>
    )
  }

  return (
    <aside className="ed-props-panel">
      <div className="ed-props-scroll">
        <div className="ed-props-top">
          <span className="p-title">属性</span>
          <span className="p-meta">
            {stats.nCues} 条 · {msToShortClock(positionMs)}
            {selIndex >= 0 ? ` · 选中 ${selIndex + 1}/${cues.length}` : ''}
          </span>
          <Btn small icon="caretLeft" title="上一条（↑）" onClick={onSelectPrev} />
          <Btn small icon="caretRight" title="下一条（↓）" onClick={onSelectNext} />
          <Btn small onClick={onExport}>导出</Btn>
        </div>

        <div className="props-preview">{previewText}</div>

        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">文字</span>
          </div>
          <div className="ps-body">
            <Combo
              value={current.font}
              options={FONTS}
              onChange={(value) => onStyleChange({ font: value })}
            />
            <div className="hrow">
              <span className="dim nowrap ed-mini">字号</span>
              <Spin value={current.size} min={8} max={200} onChange={(size) => onStyleChange({ size })} />
              <Slider value={current.size} min={8} max={120} onChange={(size) => onStyleChange({ size })} />
            </div>
            <div className="hrow">
              <label className="ed-toggle">
                <input
                  type="checkbox"
                  checked={current.bold}
                  onChange={(event) => onStyleChange({ bold: event.target.checked })}
                />
                粗体
              </label>
              <label className="ed-toggle">
                <input
                  type="checkbox"
                  checked={current.italic}
                  onChange={(event) => onStyleChange({ italic: event.target.checked })}
                />
                斜体
              </label>
              <label className="ed-toggle">
                <input
                  type="checkbox"
                  checked={current.underline}
                  onChange={(event) => onStyleChange({ underline: event.target.checked })}
                />
                下划线
              </label>
              <label className="ed-toggle">
                <input
                  type="checkbox"
                  checked={current.strikeout}
                  onChange={(event) => onStyleChange({ strikeout: event.target.checked })}
                />
                删除线
              </label>
            </div>
            <div className="hrow">
              <span className="dim nowrap ed-mini">字间距</span>
              <Spin value={current.spacing} min={0} max={20} step={0.5} onChange={(spacing) => onStyleChange({ spacing })} />
            </div>
          </div>
        </div>

        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">位置</span>
          </div>
          <div className="ps-body">
            <div className="hrow">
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
              {current.pos_x !== null && current.pos_y !== null ? (
                <span className="field-note">自由位置生效（拖画面字幕可改；改对齐/边距将清除）</span>
              ) : (
                <span className="field-note">走对齐 + 边距定位</span>
              )}
            </div>
            <div className="props-num-grid">
              <span>底边距</span>
              <Spin value={current.margin_v} min={0} max={400} onChange={(margin_v) => onStyleChange({ margin_v })} />
              <span>左边距</span>
              <Spin value={current.margin_l} min={0} max={400} onChange={(margin_l) => onStyleChange({ margin_l })} />
              <span>右边距</span>
              <Spin value={current.margin_r} min={0} max={400} onChange={(margin_r) => onStyleChange({ margin_r })} />
              <span>横向缩放 %</span>
              <Spin value={current.scale_x} min={20} max={400} onChange={(scale_x) => onStyleChange({ scale_x })} />
              <span>纵向缩放 %</span>
              <Spin value={current.scale_y} min={20} max={400} onChange={(scale_y) => onStyleChange({ scale_y })} />
            </div>
          </div>
        </div>

        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">外观</span>
          </div>
          <div className="ps-body">
            <div className="color-row">
              {COLOR_SLOTS.map((slot) => (
                <label
                  className="color-swatch"
                  key={slot.key}
                  style={{ background: current[slot.key] }}
                  title={slot.label}
                >
                  <input
                    type="color"
                    value={normalizeHex(current[slot.key])}
                    onChange={(event) => onStyleChange({ [slot.key]: event.target.value } as Partial<AssStyle>)}
                  />
                </label>
              ))}
            </div>
            <div className="hrow">
              <span className="dim nowrap ed-mini">描边宽度</span>
              <Spin value={current.outline} min={0} max={10} step={0.5} onChange={(outline) => onStyleChange({ outline })} />
              <span className="dim nowrap ed-mini">阴影</span>
              <Spin value={current.shadow} min={0} max={10} step={0.5} onChange={(shadow) => onStyleChange({ shadow })} />
            </div>
            <Combo
              value={String(current.border_style)}
              options={BORDER_STYLES}
              onChange={(value) => onStyleChange({ border_style: Number(value) })}
            />
          </div>
        </div>

        <p className="field-note">
          画面字幕层：Phase 2 为静态 DOM 预览（透明容器 + 不透明字），拖动改 pos / 把手缩放在 Phase 3 接播放器后完善。
        </p>
      </div>
    </aside>
  )
}

function normalizeHex(value: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000'
}
