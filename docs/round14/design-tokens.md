# Round14 设计令牌（v3.4.0 基线）

> 由 `tools/visual/extract_theme.py` 从源仓常量自动抽取，只读源仓，未手工改写。

## 应用基础

- 字体族：`Microsoft YaHei UI`；基础字号：9pt
- 默认窗口：1180 × 729
- 默认主题：dark（应用默认主题）
- 默认主题色：`#45C877`
- 主题色预设：`#45C877`, `#2F8D63`, `#3B82F6`, `#06B6D4`, `#8B5CF6`, `#EC4899`, `#F59E0B`, `#EF4444`

## 尺寸 / 圆角 / 间距（UI_METRICS）

| 令牌 | 值 | 说明 |
| --- | --- | --- |
| `page_margin_x` | 22 | 页面左右边距 |
| `page_margin_top` | 16 | 页面上边距 |
| `page_margin_bottom` | 14 | 页面下边距 |
| `card_pad_x` | 14 | 卡片左右内边距 |
| `card_pad_top` | 12 | 卡片上内边距 |
| `card_pad_bottom` | 14 | 卡片下内边距 |
| `card_gap` | 10 | 卡片间距 |
| `card_radius` | 10 | 卡片圆角 |
| `control_radius` | 6 | 控件圆角 |
| `button_height` | 30 | 按钮高度 |
| `input_height` | 30 | 输入框高度 |
| `log_height` | 150 | 日志区高度 |

## 字号 / 字重

- 出现过的字号档位（px，来自 QSS/内联样式）：`9.5`, `10`, `10.5`, `11`, `12`, `13`, `13.5`, `20`

| 字重 | QFont.Weight |
| --- | --- |
| `normal` | 400 |
| `medium` | 500 |
| `semibold` | 600 |
| `bold` | 700 |

## 颜色 · 深色（默认）

| 令牌 | 值 |
| --- | --- |
| `bg` | `#14171A` |
| `nav` | `#1A1D21` |
| `card` | `#202328` |
| `card_hover` | `#262A30` |
| `card_pressed` | `#1B1E22` |
| `card_border` | `#31353B` |
| `card_border_hover` | `#40464E` |
| `input_bg` | `#1A1D21` |
| `input_bg_focus` | `#23272C` |
| `input_disabled_bg` | `#202328` |
| `border` | `#31353B` |
| `border_hover` | `#40464E` |
| `text` | `#E7E9EC` |
| `text_dim` | `#9BA0A8` |
| `check_text` | `#C9CDD3` |
| `menu_bg` | `#202328` |
| `menu_item_sel` | `#2D3238` |
| `page_base` | `[20, 23, 26]` |
| `shade` | `[8, 10, 12]` |
| `log_bg` | `#14171A` |
| `log_text` | `#D6D9DD` |
| `log_dim` | `#858B93` |

## 颜色 · 浅色

| 令牌 | 值 |
| --- | --- |
| `bg` | `#F2F4F6` |
| `nav` | `#FBFCFD` |
| `card` | `#FFFFFF` |
| `card_hover` | `#F7F9FA` |
| `card_pressed` | `#EFF2F4` |
| `card_border` | `#E2E6EA` |
| `card_border_hover` | `#C7CDD4` |
| `input_bg` | `#F6F8FA` |
| `input_bg_focus` | `#FFFFFF` |
| `input_disabled_bg` | `#F1F3F5` |
| `border` | `#E2E6EA` |
| `border_hover` | `#C4CAD2` |
| `text` | `#1F2329` |
| `text_dim` | `#697077` |
| `check_text` | `#3F444B` |
| `menu_bg` | `#FFFFFF` |
| `menu_item_sel` | `#EDF0F4` |
| `page_base` | `[242, 244, 246]` |
| `shade` | `[255, 255, 255]` |
| `log_bg` | `#F4F6F8` |
| `log_text` | `#33383E` |
| `log_dim` | `#82898F` |

## 外观参数

- 背景遮罩默认：55%（上限 100%）
- 卡片不透明度默认：50%（上限 100%）
- 背景模糊半径：24px

## vt_fluent 色板（DESIGN_TOKENS）

### 深色

| 令牌 | 值 |
| --- | --- |
| `TextPrimary` | `rgb(231, 233, 236)` |
| `TextSecondary` | `rgb(155, 160, 168)` |
| `TextPlaceholder` | `rgba(231, 233, 236, 0.55)` |
| `TextPressed` | `rgba(231, 233, 236, 0.78)` |
| `TextDisabled` | `rgba(231, 233, 236, 0.36)` |
| `TextDisabledWeak` | `rgba(231, 233, 236, 0.36)` |
| `TextOnAccentDisabled` | `rgba(255, 255, 255, 0.43)` |
| `CtrlFill` | `rgba(255, 255, 255, 0.0605)` |
| `CtrlFillHover` | `rgba(255, 255, 255, 0.0837)` |
| `CtrlFillPressed` | `rgba(255, 255, 255, 0.0326)` |
| `CtrlFillDisabled` | `rgba(255, 255, 255, 0.0419)` |
| `AccentFillDisabled` | `rgb(52, 52, 52)` |
| `InputFillFocus` | `rgb(35, 39, 44)` |
| `StrokeCtrl` | `rgba(255, 255, 255, 0.062)` |
| `StrokeCtrlBottom` | `rgba(255, 255, 255, 0.062)` |
| `StrokeCtrlTop` | `rgba(255, 255, 255, 0.08)` |
| `StrokeDisabled` | `rgba(255, 255, 255, 0.0698)` |
| `StrokeInput` | `rgba(255, 255, 255, 0.08)` |
| `StrokeInputBottom` | `rgba(255, 255, 255, 0.5442)` |
| `StrokeMenu` | `rgba(255, 255, 255, 0.1)` |
| `StrokeToolTip` | `rgb(28, 28, 28)` |
| `StrokeTable` | `rgba(255, 255, 255, 0.09)` |
| `StrokeSolidWeak` | `rgb(49, 53, 59)` |
| `FillSubtle` | `rgba(255, 255, 255, 0.08)` |
| `FillSubtleActive` | `rgba(255, 255, 255, 0.06)` |
| `FillSubtleHover` | `rgba(255, 255, 255, 0.10)` |
| `FillSubtlePressed` | `rgba(255, 255, 255, 0.13)` |
| `SegmentedFill` | `rgba(0, 0, 0, 0.16)` |
| `SegmentedStroke` | `rgba(255, 255, 255, 0.08)` |
| `SurfaceSolid` | `rgb(26, 29, 33)` |
| `DialogFill` | `rgb(32, 35, 40)` |
| `DialogFooterFill` | `rgb(20, 23, 26)` |
| `SliderGroove` | `rgb(158, 159, 159)` |
| `ScrollHandle` | `rgba(255, 255, 255, 0.35)` |
| `ScrollHandleHover` | `rgba(255, 255, 255, 0.5)` |
| `TrackFill` | `rgba(255, 255, 255, 0.0837)` |
| `SplitterFill` | `transparent` |

### 浅色

| 令牌 | 值 |
| --- | --- |
| `TextPrimary` | `rgb(31, 35, 41)` |
| `TextSecondary` | `rgb(105, 112, 119)` |
| `TextPlaceholder` | `rgba(31, 35, 41, 0.55)` |
| `TextPressed` | `rgba(31, 35, 41, 0.78)` |
| `TextDisabled` | `rgba(31, 35, 41, 0.36)` |
| `TextDisabledWeak` | `rgba(31, 35, 41, 0.36)` |
| `TextOnAccentDisabled` | `rgba(255, 255, 255, 0.43)` |
| `CtrlFill` | `rgba(255, 255, 255, 0.7)` |
| `CtrlFillHover` | `rgba(247, 249, 250, 0.7)` |
| `CtrlFillPressed` | `rgba(239, 242, 244, 0.5)` |
| `CtrlFillDisabled` | `rgba(241, 243, 245, 0.5)` |
| `AccentFillDisabled` | `rgb(52, 52, 52)` |
| `InputFillFocus` | `white` |
| `StrokeCtrl` | `rgba(31, 35, 41, 0.073)` |
| `StrokeCtrlBottom` | `rgba(31, 35, 41, 0.183)` |
| `StrokeCtrlTop` | `rgba(31, 35, 41, 0.073)` |
| `StrokeDisabled` | `rgba(31, 35, 41, 0.06)` |
| `StrokeInput` | `rgba(31, 35, 41, 0.09)` |
| `StrokeInputBottom` | `rgba(31, 35, 41, 0.35)` |
| `StrokeMenu` | `rgba(31, 35, 41, 0.1)` |
| `StrokeToolTip` | `rgba(31, 35, 41, 0.06)` |
| `StrokeTable` | `rgba(31, 35, 41, 0.08)` |
| `StrokeSolidWeak` | `rgb(226, 230, 234)` |
| `FillSubtle` | `rgba(31, 35, 41, 0.0373)` |
| `FillSubtleActive` | `rgba(31, 35, 41, 0.0241)` |
| `FillSubtleHover` | `rgba(31, 35, 41, 0.055)` |
| `FillSubtlePressed` | `rgba(31, 35, 41, 0.07)` |
| `SegmentedFill` | `rgba(31, 35, 41, 0.0241)` |
| `SegmentedStroke` | `rgba(31, 35, 41, 0.0578)` |
| `SurfaceSolid` | `rgb(251, 252, 253)` |
| `DialogFill` | `white` |
| `DialogFooterFill` | `rgb(247, 249, 250)` |
| `SliderGroove` | `rgba(31, 35, 41, 0.22)` |
| `ScrollHandle` | `rgba(31, 35, 41, 0.28)` |
| `ScrollHandleHover` | `rgba(31, 35, 41, 0.45)` |
| `TrackFill` | `rgba(31, 35, 41, 0.0837)` |
| `SplitterFill` | `transparent` |
