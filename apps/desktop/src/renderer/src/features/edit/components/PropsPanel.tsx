
/**
 * 属性面板（右栏）：轨道样式 / 文本 / 对齐并变换 / 外观 四组，骨架对齐
 * refs/subtitle-edit.json 的 visible 控件几何。
 *
 * 控件全部来自 ui/primitives（Combo / Spin / Slider / Btn）；九宫格 = ASS 小键盘
 * 对齐 1-9；样式改动只标记 styleDirty，随保存 persistStyle 落盘。无对应 AssStyle
 * 字段的槽位（轨道预设名 / 跟随对齐）保留本地展示态，不伪造后端通道。
 *
 * 顶部文本框可直接修改字幕：优先编辑唯一选中的一条，否则编辑播放头所在的
 * 当前条；聚焦时钉住目标条与草稿，失焦 / Enter 提交（走 onSetText，单次撤销），
 * Esc 放弃，Shift+Enter 换行；播放头切到别的条不会打断正在进行的编辑。
 */
import { useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Btn, Combo, Slider, Spin } from '../../../ui/primitives'
import type { AssStyle, EditorCue, StylePreset, StylePresetFont } from '../types'
import { DEFAULT_ASS_STYLE, scalePresetStyle } from '../model'
import { P3ColorPicker } from './P3ColorPicker'

interface PropsPanelProps {
  /** 当前编辑轨道（样式面板只作用于这条轨道，切换轨道时面板随 key 重置）。 */
  trackName?: string
  trackKind?: 'subtitle' | 'danmaku' | null
  /** 无激活轨时禁用全部样式控件。 */
  disabled?: boolean
  /** 视频正由原生播放器出画（DOM 覆盖层不可拖动）。 */
  coveredByPlayer?: boolean
  style: AssStyle | null
  cues: EditorCue[]
  selection: number[]
  positionMs: number
  stats: { nCues: number; totalChars: number }
  /** 播放头所在 cue 下标（与时间轴 / 表格 / overlay 同源）；-1 表示空档。 */
  currentIndex: number
  /** 提交字幕文本修改（单条，压一条「改文本」撤销快照）。 */
  /** 样式预设库（edit:presets-list）；空数组时下拉只有「不使用预设」。 */
  presets: StylePreset[]
  /** 数据包附带字体（family 已从字体 name 表解析）。 */
  presetFonts: StylePresetFont[]
  /** 宿主实际读取的库目录；列表为空时显示，便于定位「目录不对」。 */
  presetDir: string
  presetBusy: boolean
  presetMessage: string | null
  onImportPresets: () => void
  /** 警告提示入口（如选了不存在的预设），由调用方接到编辑日志 + toast。 */
  onWarn?: (text: string) => void
  onSetSpeaker: (index: number, raw: string) => void
  onSelectPrev: () => void
  onSelectNext: () => void
  onExport: () => void
  onStyleChange: (patch: Partial<AssStyle>) => void
  onSetText: (index: number, text: string) => void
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

const STYLE_RESET_OPTION = '__reset__'
const STYLE_PRESETS_FALLBACK = [{ value: STYLE_RESET_OPTION, label: '重置为默认样式' }]

function clampCoord(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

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
  disabled = false,
  coveredByPlayer = false,
  style,
  cues,
  selection,
  positionMs,
  stats,
  currentIndex,
  presets,
  presetFonts,
  presetDir,
  presetBusy,
  presetMessage,
  onImportPresets,
  onWarn,
  onSetSpeaker,
  onSelectPrev,
  onSelectNext,
  onExport,
  onStyleChange,
  onSetText
}: PropsPanelProps) {
  const current = style ?? DEFAULT_ASS_STYLE
  // 编辑对象：唯一选中条优先（在时间轴 / 表格点一条即可改），否则取播放头当前条。
  const selectedIndex = selection.length === 1 ? selection[0] : -1
  const targetIndex =
    selectedIndex >= 0 && cues[selectedIndex]
      ? selectedIndex
      : currentIndex >= 0 && cues[currentIndex]
        ? currentIndex
        : -1
  const targetCue = targetIndex >= 0 ? cues[targetIndex] ?? null : null

  // 编辑态：聚焦时把目标条下标与草稿钉在 editingRef 里，渲染只认 draft。
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const editingRef = useRef<{ index: number; text: string } | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const displayText = draft !== null ? draft : targetCue ? targetCue.text : ''

  // 随内容自动撑高（上限 160px 后内部滚动），单行时保持原 23px 最小高度。
  useLayoutEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(160, Math.max(23, element.scrollHeight + 2))}px`
  }, [displayText])

  const beginEdit = (): void => {
    if (editingRef.current || !targetCue) return
    editingRef.current = { index: targetIndex, text: targetCue.text }
    setDraft(targetCue.text)
  }

  const changeText = (value: string): void => {
    const editing = editingRef.current
    if (!editing) {
      if (!targetCue) return
      editingRef.current = { index: targetIndex, text: value }
      setDraft(value)
      return
    }
    editing.text = value
    setDraft(value)
  }

  const finishEdit = (commit: boolean): void => {
    const editing = editingRef.current
    editingRef.current = null
    setDraft(null)
    if (!editing || !commit) return
    const cue = cues[editing.index]
    if (cue && cue.text !== editing.text) onSetText(editing.index, editing.text)
  }

  const onPreviewKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    // 输入法组合期（选字 / 回车确认候选）全部交给 IME，不提交也不取消。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      finishEdit(false)
      textareaRef.current?.blur()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      textareaRef.current?.blur()
    }
  }

  const [preset, setPreset] = useState('')
  const [weight, setWeight] = useState('Regular')

  /** 手动改样式：清掉预设展示为「自定义」，无激活轨时忽略。 */
  const changeStyle = (patch: Partial<AssStyle>): void => {
    if (disabled) return
    setPreset('')
    onStyleChange(patch)
  }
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
    if (disabled) return
    if (id === STYLE_RESET_OPTION) {
      setPreset('')
      onStyleChange({ ...DEFAULT_ASS_STYLE })
      return
    }
    const hit = presets.find((item) => item.id === id)
    if (!hit) {
      setPreset('')
      onWarn?.('未找到该样式预设，已切回自定义')
      return
    }
    setPreset(id)
    onStyleChange(scalePresetStyle(hit.style, hit.basisSize, current.size))
  }

  /** 自由位置初始值：按当前对齐与边距换算到 1920×1080 坐标系。 */
  const enableManualPos = (): void => {
    const col = ((current.alignment - 1) % 3) + 1
    const band = Math.ceil(current.alignment / 3)
    const x = col === 1 ? current.margin_l : col === 2 ? 960 : 1920 - current.margin_r
    const y = band === 1 ? 1080 - current.margin_v : band === 2 ? 540 : current.margin_v
    changeStyle({ pos_x: clampCoord(x, 0, 1920), pos_y: clampCoord(y, 0, 1080) })
  }

  const toggleFlag = (key: 'bold' | 'italic' | 'underline' | 'strikeout'): void => {
    changeStyle({ [key]: !current[key] } as Partial<AssStyle>)
  }

  const weightValue = current.italic ? 'Italic' : current.bold ? 'Bold' : weight
  const applyWeight = (value: string): void => {
    setWeight(value)
    if (value === 'Bold') changeStyle({ bold: true, italic: false })
    else if (value === 'Italic') changeStyle({ italic: true, bold: false })
    else changeStyle({ bold: false, italic: false })
  }

  return (
    <aside className="ed-props-panel">
      <div className="ed-props-scroll">
        <div className="ed-props-top">
          <span className="p-title">属性</span>
          <Btn small icon="caretLeft" title="上一条（↑）" disabled={disabled || cues.length === 0} onClick={onSelectPrev} />
          <Btn small icon="caretRight" title="下一条（↓）" disabled={disabled || cues.length === 0} onClick={onSelectNext} />
          <Btn small title="导出字幕 / 内嵌视频" disabled={disabled} onClick={onExport}>导出</Btn>
        </div>

        <textarea
          ref={textareaRef}
          className="props-preview"
          value={displayText}
          rows={1}
          readOnly={!targetCue || disabled}
          spellCheck={false}
          placeholder="（当前时间点没有字幕）"
          title={
            targetCue
              ? `修改字幕文本（#${targetIndex + 1}；Enter 保存，Shift+Enter 换行，Esc 取消）`
              : undefined
          }
          onFocus={beginEdit}
          onChange={(event) => changeText(event.target.value)}
          onBlur={() => finishEdit(true)}
          onKeyDown={onPreviewKeyDown}
        />

        {/* 轨道样式 */}
        <div className="props-section">
          <div className="ps-head non-collapse">
            <span className="ps-title">轨道样式</span>
            <Btn
              small
              title={presetBusy ? '正在导入…' : '导入样式数据包（zip）'}
              disabled={presetBusy || disabled}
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
            <Combo
              value={preset}
              options={presetOptions}
              onChange={applyPreset}
              disabled={disabled}
              displayText={preset ? undefined : '自定义'}
            />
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
            {selectedIndex >= 0 && targetCue ? (
              <div className="size-row">
                <span className="dim nowrap ed-mini">说话人</span>
                <input
                  key={`spk-${targetIndex}-${targetCue.speaker ?? ''}`}
                  className="input grow"
                  defaultValue={targetCue.speaker ?? ''}
                  placeholder="如 1 / 说话人2（留空清除）"
                  disabled={disabled}
                  title="说话人（Enter 提交）"
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
                  }}
                  onBlur={(event) => onSetSpeaker(targetIndex, event.target.value)}
                />
              </div>
            ) : null}
            <Combo value={current.font} options={fontOptions} disabled={disabled} onChange={(value) => changeStyle({ font: value })} />
            <Combo value={weightValue} options={WEIGHTS} disabled={disabled} onChange={applyWeight} />
            <div className="fmt-row">
              <button type="button" className={`fmt-btn${current.bold ? ' on' : ''}`} title="粗体" disabled={disabled} onClick={() => toggleFlag('bold')}>B</button>
              <button type="button" className={`fmt-btn${current.italic ? ' on' : ''}`} title="斜体" disabled={disabled} onClick={() => toggleFlag('italic')}>I</button>
              <button type="button" className={`fmt-btn${current.underline ? ' on' : ''}`} title="下划线" disabled={disabled} onClick={() => toggleFlag('underline')}>U</button>
              <button type="button" className={`fmt-btn${current.strikeout ? ' on' : ''}`} title="删除线" disabled={disabled} onClick={() => toggleFlag('strikeout')}>S</button>
            </div>
            <div className="size-row">
              <span className="dim nowrap ed-mini">字体大小</span>
              <Spin value={current.size} min={8} max={200} disabled={disabled} onChange={(size) => changeStyle({ size })} />
            </div>
            <Slider value={current.size} min={8} max={200} disabled={disabled} onChange={(size) => changeStyle({ size })} />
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
                    disabled={disabled}
                    onClick={() => changeStyle({ alignment })}
                  >
                    <i />
                  </button>
                ))}
              </div>
              <Btn small disabled={disabled} onClick={() => changeStyle({ pos_x: null, pos_y: null })}>
                回到对齐
              </Btn>
            </div>
            <div className="props-num-grid">
              <span>垂直距</span>
              <Spin value={current.margin_v} min={0} max={400} disabled={disabled} onChange={(margin_v) => changeStyle({ margin_v })} />
              <span>水平距</span>
              <Spin value={current.margin_l} min={0} max={400} disabled={disabled} onChange={(margin_l) => changeStyle({ margin_l })} />
              <span>横向</span>
              <Spin value={current.scale_x} min={20} max={400} disabled={disabled} onChange={(scale_x) => changeStyle({ scale_x })} />
              <span>纵向</span>
              <Spin value={current.scale_y} min={20} max={400} disabled={disabled} onChange={(scale_y) => changeStyle({ scale_y })} />
              <span>描边</span>
              <Spin value={current.outline} min={0} max={24} step={0.5} disabled={disabled} onChange={(outline) => changeStyle({ outline })} />
            </div>
            {current.pos_x !== null && current.pos_y !== null ? (
              <div className="props-num-grid props-pos-grid">
                <span>X</span>
                <div className="hrow">
                  <Btn
                    small
                    disabled={disabled}
                    title="左移 5px（Shift 20px）"
                    onClick={(event) => changeStyle({ pos_x: clampCoord(current.pos_x! - (event.shiftKey ? 20 : 5), 0, 1920) })}
                  >
                    ◀
                  </Btn>
                  <Spin value={Math.round(current.pos_x)} min={0} max={1920} disabled={disabled} onChange={(pos_x) => changeStyle({ pos_x })} />
                  <Btn
                    small
                    disabled={disabled}
                    title="右移 5px（Shift 20px）"
                    onClick={(event) => changeStyle({ pos_x: clampCoord(current.pos_x! + (event.shiftKey ? 20 : 5), 0, 1920) })}
                  >
                    ▶
                  </Btn>
                </div>
                <span>Y</span>
                <div className="hrow">
                  <Btn
                    small
                    disabled={disabled}
                    title="上移 5px（Shift 20px）"
                    onClick={(event) => changeStyle({ pos_y: clampCoord(current.pos_y! - (event.shiftKey ? 20 : 5), 0, 1080) })}
                  >
                    ▲
                  </Btn>
                  <Spin value={Math.round(current.pos_y)} min={0} max={1080} disabled={disabled} onChange={(pos_y) => changeStyle({ pos_y })} />
                  <Btn
                    small
                    disabled={disabled}
                    title="下移 5px（Shift 20px）"
                    onClick={(event) => changeStyle({ pos_y: clampCoord(current.pos_y! + (event.shiftKey ? 20 : 5), 0, 1080) })}
                  >
                    ▼
                  </Btn>
                </div>
              </div>
            ) : (
              <div className="hrow">
                <Btn small disabled={disabled} title="按当前对齐与边距写入初始坐标" onClick={enableManualPos}>
                  开启坐标微调
                </Btn>
              </div>
            )}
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
                disabled={disabled}
                onClick={() => changeStyle({ border_style: 1 })}
              >
                描边
              </button>
              <button
                type="button"
                className={`fmt-btn${current.border_style === 3 ? ' on' : ''}`}
                disabled={disabled}
                onClick={() => changeStyle({ border_style: 3 })}
              >
                底框
              </button>
            </div>
            <div
              className="color-row"
              title="主色为纯白且含 ≥2 位说话人时按人自动配色；改主色后统一用该颜色"
            >
              <span
                className="color-swatch"
                style={{ background: current.color }}
                title="主色为纯白且含 ≥2 位说话人时按人自动配色；改主色后统一用该颜色"
              >
                <input
                  type="color"
                  disabled={disabled}
                  value={normalizeHex(current.color)}
                  onChange={(e) => changeStyle({ color: e.target.value })}
                />
              </span>
              <Btn small disabled={disabled} onClick={() => colorInputRef.current?.click()}>
                主色
              </Btn>
              <span className="color-hex">{normalizeHex(current.color)}</span>
              <input
                ref={colorInputRef}
                type="color"
                aria-hidden="true"
                tabIndex={-1}
                style={{ display: 'none' }}
                disabled={disabled}
                value={normalizeHex(current.color)}
                onChange={(e) => changeStyle({ color: e.target.value })}
              />
            </div>
            <div className="color-row">
              <span
                className="color-swatch"
                style={{ background: current.outline_color }}
                title={current.border_style === 3 ? '底框色（OutlineColour）' : '描边色（OutlineColour）'}
              >
                <input
                  type="color"
                  disabled={disabled}
                  value={normalizeHex(current.outline_color)}
                  onChange={(e) => changeStyle({ outline_color: e.target.value })}
                />
              </span>
              <Btn small disabled={disabled} onClick={() => outlineInputRef.current?.click()}>
                {current.border_style === 3 ? '底框色' : '描边色'}
              </Btn>
              <span className="color-hex">{normalizeHex(current.outline_color)}</span>
              <input
                ref={outlineInputRef}
                type="color"
                aria-hidden="true"
                tabIndex={-1}
                style={{ display: 'none' }}
                disabled={disabled}
                value={normalizeHex(current.outline_color)}
                onChange={(e) => changeStyle({ outline_color: e.target.value })}
              />
            </div>
            <div className="color-row">
              <label className="ed-toggle">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={current.shadow > 0}
                  onChange={(e) => changeStyle({ shadow: e.target.checked ? 2 : 0 })}
                />
                阴影
              </label>
              <span className="color-swatch" style={{ background: current.back_color }} title="阴影色（BackColour）">
                <input
                  type="color"
                  disabled={disabled}
                  value={normalizeHex(current.back_color)}
                  onChange={(e) => changeStyle({ back_color: e.target.value })}
                />
              </span>
              <Btn small disabled={disabled} onClick={() => backInputRef.current?.click()}>
                阴影色
              </Btn>
              <input
                ref={backInputRef}
                type="color"
                aria-hidden="true"
                tabIndex={-1}
                style={{ display: 'none' }}
                disabled={disabled}
                value={normalizeHex(current.back_color)}
                onChange={(e) => changeStyle({ back_color: e.target.value })}
              />
              <Spin value={current.shadow} min={0} max={10} step={0.5} disabled={disabled} onChange={(shadow) => changeStyle({ shadow })} />
            </div>
            <div className="color-palette-block">
              <div className="color-palette-targets">
                <span className="dim ed-mini">常用色</span>
                <button
                  type="button"
                  className={`fmt-btn${colorTarget === 'color' ? ' on' : ''}`}
                  disabled={disabled}
                  onClick={() => setColorTarget('color')}
                >
                  填充
                </button>
                <button
                  type="button"
                  className={`fmt-btn${colorTarget === 'outline_color' ? ' on' : ''}`}
                  disabled={disabled}
                  onClick={() => setColorTarget('outline_color')}
                >
                  {current.border_style === 3 ? '底框' : '描边'}
                </button>
                <button
                  type="button"
                  className={`fmt-btn${colorTarget === 'back_color' ? ' on' : ''}`}
                  disabled={disabled}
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
                      disabled={disabled}
                      onClick={() => changeStyle({ [colorTarget]: swatch.value })}
                    />
                  )
                })}
              </div>
              <button
                type="button"
                className={`fmt-btn${p3Open ? ' on' : ''}`}
                disabled={disabled}
                style={{ width: '100%', height: 22, marginTop: 2, fontWeight: 500, fontSize: 11 }}
                onClick={() => setP3Open((prev) => !prev)}
              >
                {p3Open ? '收起 P3 调色盘' : '展开 100% Display P3 调色盘'}
              </button>
              {p3Open ? (
                <P3ColorPicker
                  value={normalizeHex(current[colorTarget])}
                  targetLabel={colorTarget === 'color' ? '填充' : colorTarget === 'outline_color' ? (current.border_style === 3 ? '底框' : '描边') : '阴影'}
                  onChange={(hex) => changeStyle({ [colorTarget]: hex })}
                />
              ) : null}
            </div>
          </div>
        </div>

        <p className="field-note">
          {coveredByPlayer
            ? '原生画面预览中，请用上方位置 / 边距 / 缩放数值调整。'
            : '画面上：点一下选中、拖动改位置、拖四角缩放。'}
        </p>
      </div>
    </aside>
  )
}
