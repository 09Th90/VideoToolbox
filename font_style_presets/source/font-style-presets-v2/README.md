<!-- @version 4.26.1 -->

# font-style-presets (TypeScript · Node v24+)

包含已逐像素复核与 **60px 实测调参** 的 **24 组预设字体样式**，零运行时依赖，遵循 Node.js v24 原生 TypeScript `erasableSyntaxOnly` 规范（无需 `enum` / `namespace`，可直接 `node` 运行或被 Vite/Next.js/Electron/tsc 引用）。

## 快速运行（Node v24.22.3 / npm 11.19.1）

```bash
node examples/check.ts
```

## 使用示例

```ts
import {
  FONT_STYLE_PRESETS,
  getPresetById,
  resolvePresetAtSize,
  toCssStyle,
  toCanvasStyle,
  toAssStyleFields,
} from './src/index.ts';

const preset = getPresetById('preset_04')!; // 黄字黑边

// 1. 按任意字号获取换算后的参数（如 60px）
const metrics = resolvePresetAtSize(preset, 60);
// -> fontWeight: 800, strokeWidthOuterPx: 5.1, strokeWidthCenterPx: 10.2, strokeJoin: 'round'

// 2. HTML / React CSSProperties
const css = toCssStyle(preset, 60);

// 3. Canvas 2D（stroke-then-fill + 居中描边 2x 宽度）
const canvas = toCanvasStyle(preset, 60);

// 4. ASS / libass / FFmpeg 字幕字段（&HAABBGGRR）
const ass = toAssStyleFields(preset, 60);
```

## 为什么 v2 调参更接近原图
- **字重**：统一使用 `recommended_font_weight: 800`（原预设为粗黑体视觉，避免 `Regular` 400 过细）。
- **描边宽度（`#02`–`#14`）**：`0.085em` 外可见描边 / `0.17em` 居中描边（60px 下外描边约 `5.1px`、居中描边约 `10.2px`），搭配 `lineJoin: 'round'`。
- **投影偏移（`#20`–`#24`）**：`[0.083em, 0.083em]`（60px 下 `[5px, 5px]`），硬边 `blur: 0`。
- **背景底色框（`#15`–`#19`）**：内边距 `[0.14em, 0.28em]`，圆角 `0.18em`（60px 下 `8.4px 16.8px`、圆角 `10.8px`）。
