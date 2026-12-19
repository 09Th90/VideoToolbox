// @version 4.26.1

import {
  FONT_STYLE_PRESETS,
  getPresetById,
  resolvePresetAtSize,
  toAssStyleFields,
  toCanvasStyle,
  toCssStyle,
} from '../src/index.ts';

console.log(`Loaded ${FONT_STYLE_PRESETS.length} presets.`);

const yellowOutline = getPresetById('preset_04');
if (!yellowOutline) {
  throw new Error('preset_04 missing');
}

console.log('
[#04 黄字黑边 @ 60px]');
console.log('Resolved:', resolvePresetAtSize(yellowOutline, 60));
console.log('CSS:', toCssStyle(yellowOutline, 60));
console.log('Canvas 2D:', toCanvasStyle(yellowOutline, 60));
console.log('ASS:', toAssStyleFields(yellowOutline, 60));
