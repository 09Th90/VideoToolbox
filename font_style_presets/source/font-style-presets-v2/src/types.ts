// @version 4.26.1

export type PresetCategory = 'none' | 'outline' | 'background_box' | 'drop_shadow';

export type RGB = readonly [r: number, g: number, b: number];

export interface PresetRgbMap {
  readonly text: RGB | null;
  readonly stroke: RGB | null;
  readonly background: RGB | null;
  readonly shadow: RGB | null;
}

export interface FontStylePreset {
  readonly id: string;
  readonly index: number;
  readonly row: number;
  readonly col: number;
  readonly name: string;
  readonly name_en: string;
  readonly category: PresetCategory;
  readonly text_color: string | null;
  readonly stroke_color: string | null;
  readonly background_color: string | null;
  readonly shadow_color: string | null;
  readonly rgb: PresetRgbMap;
  readonly recommended_font_weight: number;
  readonly recommended_bold: boolean;
  readonly reference_font_size_px: number;
  readonly selected_in_source?: boolean;
  readonly stroke_width_em_outer?: number;
  readonly stroke_width_em_center?: number;
  readonly stroke_width_px_at_60_outer?: number;
  readonly stroke_width_px_at_60_center?: number;
  readonly stroke_join?: 'round';
  readonly paint_order?: 'stroke fill';
  readonly background_padding_em?: readonly [y: number, x: number];
  readonly background_padding_px_at_60?: readonly [y: number, x: number];
  readonly background_border_radius_em?: number;
  readonly background_border_radius_px_at_60?: number;
  readonly shadow_offset_em?: readonly [dx: number, dy: number];
  readonly shadow_offset_px_at_60?: readonly [dx: number, dy: number];
  readonly shadow_blur_px?: number;
}

export interface ResolvedPresetMetrics {
  readonly id: string;
  readonly name: string;
  readonly category: PresetCategory;
  readonly fontSizePx: number;
  readonly fontWeight: number;
  readonly bold: boolean;
  readonly textColor: string | null;
  readonly strokeColor: string | null;
  readonly strokeWidthOuterPx: number;
  readonly strokeWidthCenterPx: number;
  readonly strokeJoin: 'round';
  readonly backgroundColor: string | null;
  readonly backgroundPaddingPx: readonly [y: number, x: number];
  readonly backgroundBorderRadiusPx: number;
  readonly shadowColor: string | null;
  readonly shadowOffsetPx: readonly [dx: number, dy: number];
  readonly shadowBlurPx: number;
}

export interface CssPresetStyle {
  fontWeight: number;
  color: string;
  lineHeight: number;
  WebkitTextStroke?: string;
  paintOrder?: 'stroke fill';
  strokeLinejoin?: 'round';
  strokeLinecap?: 'round';
  backgroundColor?: string;
  padding?: string;
  borderRadius?: string;
  boxDecorationBreak?: 'clone';
  WebkitBoxDecorationBreak?: 'clone';
  textShadow?: string;
}

export interface CanvasPresetStyle {
  fontWeight: number;
  fillStyle: string | null;
  strokeStyle: string | null;
  /** Center-aligned stroke width (2x visible outer stroke) so Canvas strokeText matches preset thickness. */
  lineWidth: number;
  lineJoin: 'round';
  lineCap: 'round';
  drawOrder: 'stroke-then-fill' | 'box-then-fill' | 'shadow-then-fill' | 'fill-only';
  backgroundColor: string | null;
  paddingY: number;
  paddingX: number;
  borderRadius: number;
  shadowColor: string | null;
  shadowOffsetX: number;
  shadowOffsetY: number;
  shadowBlur: number;
}

export interface AssPresetStyleFields {
  PrimaryColour: string;
  OutlineColour: string;
  BackColour: string;
  Bold: -1 | 0;
  BorderStyle: 1 | 3;
  Outline: number;
  Shadow: number;
}
