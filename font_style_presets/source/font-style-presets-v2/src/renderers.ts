// @version 4.26.0

import type {
  AssPresetStyleFields,
  CanvasPresetStyle,
  CssPresetStyle,
  FontStylePreset,
  ResolvedPresetMetrics,
} from './types.ts';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Convert #RRGGBB hex to ASS &HAABBGGRR format (AA=00 opaque, FF transparent).
 */
export function hexToAssColor(hex: string | null, alphaHex = '00'): string {
  if (!hex) return '&HFF000000';
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '&HFF000000';
  const rr = clean.slice(0, 2).toUpperCase();
  const gg = clean.slice(2, 4).toUpperCase();
  const bb = clean.slice(4, 6).toUpperCase();
  return `&H${alphaHex.toUpperCase()}${bb}${gg}${rr}`;
}

/**
 * Scale a preset's measured em-ratios to any target font size (defaults to 60px).
 */
export function resolvePresetAtSize(
  preset: FontStylePreset,
  fontSizePx = preset.reference_font_size_px,
): ResolvedPresetMetrics {
  const strokeWidthOuterPx = preset.stroke_width_em_outer
    ? round2(fontSizePx * preset.stroke_width_em_outer)
    : 0;
  const strokeWidthCenterPx = preset.stroke_width_em_center
    ? round2(fontSizePx * preset.stroke_width_em_center)
    : 0;

  const padY = preset.background_padding_em ? round2(fontSizePx * preset.background_padding_em[0]) : 0;
  const padX = preset.background_padding_em ? round2(fontSizePx * preset.background_padding_em[1]) : 0;
  const radius = preset.background_border_radius_em
    ? round2(fontSizePx * preset.background_border_radius_em)
    : 0;

  const dx = preset.shadow_offset_em ? round2(fontSizePx * preset.shadow_offset_em[0]) : 0;
  const dy = preset.shadow_offset_em ? round2(fontSizePx * preset.shadow_offset_em[1]) : 0;

  return {
    id: preset.id,
    name: preset.name,
    category: preset.category,
    fontSizePx,
    fontWeight: preset.recommended_font_weight,
    bold: preset.recommended_bold,
    textColor: preset.text_color,
    strokeColor: preset.stroke_color,
    strokeWidthOuterPx,
    strokeWidthCenterPx,
    strokeJoin: 'round',
    backgroundColor: preset.background_color,
    backgroundPaddingPx: [padY, padX],
    backgroundBorderRadiusPx: radius,
    shadowColor: preset.shadow_color,
    shadowOffsetPx: [dx, dy],
    shadowBlurPx: preset.shadow_blur_px ?? 0,
  };
}

/**
 * Generate React / HTML inline CSSProperties object.
 * Uses em units by default so scaling is automatic; pass fontSizePx for pixel values.
 */
export function toCssStyle(
  preset: FontStylePreset,
  fontSizePx?: number,
): CssPresetStyle {
  if (preset.category === 'none') {
    return { fontWeight: 400, color: 'inherit', lineHeight: 1.25 };
  }

  if (preset.category === 'outline') {
    const strokeVal = fontSizePx
      ? `${resolvePresetAtSize(preset, fontSizePx).strokeWidthCenterPx}px`
      : `${preset.stroke_width_em_center ?? 0.17}em`;
    return {
      fontWeight: preset.recommended_font_weight,
      color: preset.text_color ?? '#FFFFFF',
      lineHeight: 1.25,
      WebkitTextStroke: `${strokeVal} ${preset.stroke_color ?? '#000000'}`,
      paintOrder: 'stroke fill',
      strokeLinejoin: 'round',
      strokeLinecap: 'round',
    };
  }

  if (preset.category === 'background_box') {
    const resolved = fontSizePx ? resolvePresetAtSize(preset, fontSizePx) : null;
    const padding = resolved
      ? `${resolved.backgroundPaddingPx[0]}px ${resolved.backgroundPaddingPx[1]}px`
      : `${preset.background_padding_em?.[0] ?? 0.14}em ${preset.background_padding_em?.[1] ?? 0.28}em`;
    const borderRadius = resolved
      ? `${resolved.backgroundBorderRadiusPx}px`
      : `${preset.background_border_radius_em ?? 0.18}em`;
    return {
      fontWeight: preset.recommended_font_weight,
      color: preset.text_color ?? '#FFFFFF',
      lineHeight: 1.25,
      backgroundColor: preset.background_color ?? '#000000',
      padding,
      borderRadius,
      boxDecorationBreak: 'clone',
      WebkitBoxDecorationBreak: 'clone',
    };
  }

  // drop_shadow
  const resolved = fontSizePx ? resolvePresetAtSize(preset, fontSizePx) : null;
  const dx = resolved ? `${resolved.shadowOffsetPx[0]}px` : `${preset.shadow_offset_em?.[0] ?? 0.083}em`;
  const dy = resolved ? `${resolved.shadowOffsetPx[1]}px` : `${preset.shadow_offset_em?.[1] ?? 0.083}em`;
  return {
    fontWeight: preset.recommended_font_weight,
    color: preset.text_color ?? '#FFFFFF',
    lineHeight: 1.25,
    textShadow: `${dx} ${dy} 0 ${preset.shadow_color ?? '#000000'}`,
  };
}

/**
 * Generate Canvas 2D drawing configuration (center-aligned lineWidth + stroke-then-fill).
 */
export function toCanvasStyle(
  preset: FontStylePreset,
  fontSizePx = preset.reference_font_size_px,
): CanvasPresetStyle {
  const m = resolvePresetAtSize(preset, fontSizePx);
  const drawOrder =
    preset.category === 'outline'
      ? 'stroke-then-fill'
      : preset.category === 'background_box'
        ? 'box-then-fill'
        : preset.category === 'drop_shadow'
          ? 'shadow-then-fill'
          : 'fill-only';

  return {
    fontWeight: m.fontWeight,
    fillStyle: m.textColor,
    strokeStyle: m.strokeColor,
    lineWidth: m.strokeWidthCenterPx,
    lineJoin: 'round',
    lineCap: 'round',
    drawOrder,
    backgroundColor: m.backgroundColor,
    paddingY: m.backgroundPaddingPx[0],
    paddingX: m.backgroundPaddingPx[1],
    borderRadius: m.backgroundBorderRadiusPx,
    shadowColor: m.shadowColor,
    shadowOffsetX: m.shadowOffsetPx[0],
    shadowOffsetY: m.shadowOffsetPx[1],
    shadowBlur: m.shadowBlurPx,
  };
}

/**
 * Generate ASS / libass / FFmpeg subtitle style fields.
 */
export function toAssStyleFields(
  preset: FontStylePreset,
  fontSizePx = preset.reference_font_size_px,
): AssPresetStyleFields {
  const m = resolvePresetAtSize(preset, fontSizePx);
  if (preset.category === 'background_box') {
    return {
      PrimaryColour: hexToAssColor(m.textColor),
      OutlineColour: hexToAssColor(m.backgroundColor),
      BackColour: hexToAssColor(m.backgroundColor),
      Bold: -1,
      BorderStyle: 3,
      Outline: m.backgroundPaddingPx[0],
      Shadow: 0,
    };
  }
  if (preset.category === 'drop_shadow') {
    return {
      PrimaryColour: hexToAssColor(m.textColor),
      OutlineColour: '&HFF000000',
      BackColour: hexToAssColor(m.shadowColor),
      Bold: -1,
      BorderStyle: 1,
      Outline: 0,
      Shadow: m.shadowOffsetPx[0],
    };
  }
  if (preset.category === 'outline') {
    return {
      PrimaryColour: hexToAssColor(m.textColor),
      OutlineColour: hexToAssColor(m.strokeColor),
      BackColour: '&HFF000000',
      Bold: -1,
      BorderStyle: 1,
      Outline: m.strokeWidthOuterPx,
      Shadow: 0,
    };
  }
  return {
    PrimaryColour: '&H00FFFFFF',
    OutlineColour: '&HFF000000',
    BackColour: '&HFF000000',
    Bold: 0,
    BorderStyle: 1,
    Outline: 0,
    Shadow: 0,
  };
}
