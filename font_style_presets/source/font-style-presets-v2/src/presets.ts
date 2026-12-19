// @version 4.25.0

import type { FontStylePreset, PresetCategory } from './types.ts';

export const REFERENCE_FONT_SIZE_PX = 60 as const;

export const PRESET_CATEGORIES: Readonly<Record<PresetCategory, string>> = {
  none: '无样式',
  outline: '描边样式',
  background_box: '背景底色样式',
  drop_shadow: '硬边投影样式',
} as const;

export const FONT_STYLE_PRESETS: readonly FontStylePreset[] = [
  {
    "id": "preset_01",
    "index": 1,
    "row": 1,
    "col": 1,
    "name": "无样式",
    "name_en": "None",
    "category": "none",
    "text_color": null,
    "stroke_color": null,
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": null,
      "stroke": null,
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 400,
    "recommended_bold": false,
    "reference_font_size_px": 60
  },
  {
    "id": "preset_02",
    "index": 2,
    "row": 1,
    "col": 2,
    "name": "白字黑边",
    "name_en": "White Fill / Black Outline",
    "category": "outline",
    "text_color": "#FFFFFF",
    "stroke_color": "#000000",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        255,
        255
      ],
      "stroke": [
        0,
        0,
        0
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_03",
    "index": 3,
    "row": 1,
    "col": 3,
    "name": "黑字白边",
    "name_en": "Black Fill / White Outline",
    "category": "outline",
    "text_color": "#000000",
    "stroke_color": "#FFFFFF",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        0,
        0,
        0
      ],
      "stroke": [
        255,
        255,
        255
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_04",
    "index": 4,
    "row": 1,
    "col": 4,
    "name": "黄字黑边",
    "name_en": "Yellow Fill / Black Outline",
    "category": "outline",
    "text_color": "#FFDE00",
    "stroke_color": "#000000",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        222,
        0
      ],
      "stroke": [
        0,
        0,
        0
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "selected_in_source": true,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_05",
    "index": 5,
    "row": 1,
    "col": 5,
    "name": "白字珊瑚红边",
    "name_en": "White Fill / Coral Outline",
    "category": "outline",
    "text_color": "#FFFFFF",
    "stroke_color": "#FE8A80",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        255,
        255
      ],
      "stroke": [
        254,
        138,
        128
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_06",
    "index": 6,
    "row": 1,
    "col": 6,
    "name": "浅蓝字黑边",
    "name_en": "Sky Blue Fill / Black Outline",
    "category": "outline",
    "text_color": "#B7DCF6",
    "stroke_color": "#000000",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        183,
        220,
        246
      ],
      "stroke": [
        0,
        0,
        0
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_07",
    "index": 7,
    "row": 1,
    "col": 7,
    "name": "浅粉字桃红边",
    "name_en": "Light Pink Fill / Hot Pink Outline",
    "category": "outline",
    "text_color": "#FFD9E8",
    "stroke_color": "#FF619D",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        217,
        232
      ],
      "stroke": [
        255,
        97,
        157
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_08",
    "index": 8,
    "row": 1,
    "col": 8,
    "name": "冰蓝字亮蓝边",
    "name_en": "Ice Blue Fill / Bright Blue Outline",
    "category": "outline",
    "text_color": "#C0F1F5",
    "stroke_color": "#469DF3",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        192,
        241,
        245
      ],
      "stroke": [
        70,
        157,
        243
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_09",
    "index": 9,
    "row": 1,
    "col": 9,
    "name": "芥末绿字墨绿边",
    "name_en": "Olive Green Fill / Dark Green Outline",
    "category": "outline",
    "text_color": "#C3CF47",
    "stroke_color": "#3C5C37",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        195,
        207,
        71
      ],
      "stroke": [
        60,
        92,
        55
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_10",
    "index": 10,
    "row": 2,
    "col": 1,
    "name": "灰蓝字深蓝灰边",
    "name_en": "Muted Blue Fill / Slate Outline",
    "category": "outline",
    "text_color": "#90C2CD",
    "stroke_color": "#465773",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        144,
        194,
        205
      ],
      "stroke": [
        70,
        87,
        115
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_11",
    "index": 11,
    "row": 2,
    "col": 2,
    "name": "白字正红边",
    "name_en": "White Fill / Crimson Red Outline",
    "category": "outline",
    "text_color": "#FFFFFF",
    "stroke_color": "#FF1837",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        255,
        255
      ],
      "stroke": [
        255,
        24,
        55
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_12",
    "index": 12,
    "row": 2,
    "col": 3,
    "name": "棕红字白边",
    "name_en": "Terracotta Fill / White Outline",
    "category": "outline",
    "text_color": "#AB4A37",
    "stroke_color": "#FFFFFF",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        171,
        74,
        55
      ],
      "stroke": [
        255,
        255,
        255
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_13",
    "index": 13,
    "row": 2,
    "col": 4,
    "name": "米黄字深棕边",
    "name_en": "Cream Fill / Dark Brown Outline",
    "category": "outline",
    "text_color": "#F9F3C4",
    "stroke_color": "#4A4238",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        249,
        243,
        196
      ],
      "stroke": [
        74,
        66,
        56
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_14",
    "index": 14,
    "row": 2,
    "col": 5,
    "name": "蜜桃粉字豆沙红边",
    "name_en": "Peach Fill / Mauve Rose Outline",
    "category": "outline",
    "text_color": "#FFD9C6",
    "stroke_color": "#A74F59",
    "background_color": null,
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        217,
        198
      ],
      "stroke": [
        167,
        79,
        89
      ],
      "background": null,
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "stroke_width_em_outer": 0.085,
    "stroke_width_em_center": 0.17,
    "stroke_width_px_at_60_outer": 5.0,
    "stroke_width_px_at_60_center": 10.0,
    "stroke_join": "round",
    "paint_order": "stroke fill"
  },
  {
    "id": "preset_15",
    "index": 15,
    "row": 2,
    "col": 6,
    "name": "黑底白字",
    "name_en": "White Text / Black Box",
    "category": "background_box",
    "text_color": "#FFFFFF",
    "stroke_color": null,
    "background_color": "#000000",
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        255,
        255
      ],
      "stroke": null,
      "background": [
        0,
        0,
        0
      ],
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "background_padding_em": [
      0.14,
      0.28
    ],
    "background_padding_px_at_60": [
      8,
      17
    ],
    "background_border_radius_em": 0.18,
    "background_border_radius_px_at_60": 11
  },
  {
    "id": "preset_16",
    "index": 16,
    "row": 2,
    "col": 7,
    "name": "白底黑字",
    "name_en": "Black Text / White Box",
    "category": "background_box",
    "text_color": "#000000",
    "stroke_color": null,
    "background_color": "#FFFFFF",
    "shadow_color": null,
    "rgb": {
      "text": [
        0,
        0,
        0
      ],
      "stroke": null,
      "background": [
        255,
        255,
        255
      ],
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "background_padding_em": [
      0.14,
      0.28
    ],
    "background_padding_px_at_60": [
      8,
      17
    ],
    "background_border_radius_em": 0.18,
    "background_border_radius_px_at_60": 11
  },
  {
    "id": "preset_17",
    "index": 17,
    "row": 2,
    "col": 8,
    "name": "黄底黑字",
    "name_en": "Black Text / Yellow Box",
    "category": "background_box",
    "text_color": "#000000",
    "stroke_color": null,
    "background_color": "#FFDE00",
    "shadow_color": null,
    "rgb": {
      "text": [
        0,
        0,
        0
      ],
      "stroke": null,
      "background": [
        255,
        222,
        0
      ],
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "background_padding_em": [
      0.14,
      0.28
    ],
    "background_padding_px_at_60": [
      8,
      17
    ],
    "background_border_radius_em": 0.18,
    "background_border_radius_px_at_60": 11
  },
  {
    "id": "preset_18",
    "index": 18,
    "row": 2,
    "col": 9,
    "name": "豆沙红底白字",
    "name_en": "White Text / Mauve Rose Box",
    "category": "background_box",
    "text_color": "#FFFFFF",
    "stroke_color": null,
    "background_color": "#A74F59",
    "shadow_color": null,
    "rgb": {
      "text": [
        255,
        255,
        255
      ],
      "stroke": null,
      "background": [
        167,
        79,
        89
      ],
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "background_padding_em": [
      0.14,
      0.28
    ],
    "background_padding_px_at_60": [
      8,
      17
    ],
    "background_border_radius_em": 0.18,
    "background_border_radius_px_at_60": 11
  },
  {
    "id": "preset_19",
    "index": 19,
    "row": 3,
    "col": 1,
    "name": "黑底薄荷绿字",
    "name_en": "Mint Green Text / Black Box",
    "category": "background_box",
    "text_color": "#69F0AE",
    "stroke_color": null,
    "background_color": "#000000",
    "shadow_color": null,
    "rgb": {
      "text": [
        105,
        240,
        174
      ],
      "stroke": null,
      "background": [
        0,
        0,
        0
      ],
      "shadow": null
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "background_padding_em": [
      0.14,
      0.28
    ],
    "background_padding_px_at_60": [
      8,
      17
    ],
    "background_border_radius_em": 0.18,
    "background_border_radius_px_at_60": 11
  },
  {
    "id": "preset_20",
    "index": 20,
    "row": 3,
    "col": 2,
    "name": "白字蓝色投影",
    "name_en": "White Text / Blue Drop Shadow",
    "category": "drop_shadow",
    "text_color": "#FFFFFF",
    "stroke_color": null,
    "background_color": null,
    "shadow_color": "#469DF3",
    "rgb": {
      "text": [
        255,
        255,
        255
      ],
      "stroke": null,
      "background": null,
      "shadow": [
        70,
        157,
        243
      ]
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "shadow_offset_em": [
      0.083,
      0.083
    ],
    "shadow_offset_px_at_60": [
      5,
      5
    ],
    "shadow_blur_px": 0
  },
  {
    "id": "preset_21",
    "index": 21,
    "row": 3,
    "col": 3,
    "name": "白字粉色投影",
    "name_en": "White Text / Pink Drop Shadow",
    "category": "drop_shadow",
    "text_color": "#FFFFFF",
    "stroke_color": null,
    "background_color": null,
    "shadow_color": "#FF619D",
    "rgb": {
      "text": [
        255,
        255,
        255
      ],
      "stroke": null,
      "background": null,
      "shadow": [
        255,
        97,
        157
      ]
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "shadow_offset_em": [
      0.083,
      0.083
    ],
    "shadow_offset_px_at_60": [
      5,
      5
    ],
    "shadow_blur_px": 0
  },
  {
    "id": "preset_22",
    "index": 22,
    "row": 3,
    "col": 4,
    "name": "米黄字珊瑚粉投影",
    "name_en": "Cream Text / Coral Drop Shadow",
    "category": "drop_shadow",
    "text_color": "#F9F3C4",
    "stroke_color": null,
    "background_color": null,
    "shadow_color": "#D47971",
    "rgb": {
      "text": [
        249,
        243,
        196
      ],
      "stroke": null,
      "background": null,
      "shadow": [
        212,
        121,
        113
      ]
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "shadow_offset_em": [
      0.083,
      0.083
    ],
    "shadow_offset_px_at_60": [
      5,
      5
    ],
    "shadow_blur_px": 0
  },
  {
    "id": "preset_23",
    "index": 23,
    "row": 3,
    "col": 5,
    "name": "金黄字暗红投影",
    "name_en": "Gold Text / Dark Red Drop Shadow",
    "category": "drop_shadow",
    "text_color": "#FFBF17",
    "stroke_color": null,
    "background_color": null,
    "shadow_color": "#B71C1C",
    "rgb": {
      "text": [
        255,
        191,
        23
      ],
      "stroke": null,
      "background": null,
      "shadow": [
        183,
        28,
        28
      ]
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "shadow_offset_em": [
      0.083,
      0.083
    ],
    "shadow_offset_px_at_60": [
      5,
      5
    ],
    "shadow_blur_px": 0
  },
  {
    "id": "preset_24",
    "index": 24,
    "row": 3,
    "col": 6,
    "name": "黑字荧光绿投影",
    "name_en": "Black Text / Neon Green Drop Shadow",
    "category": "drop_shadow",
    "text_color": "#000000",
    "stroke_color": null,
    "background_color": null,
    "shadow_color": "#34EE4E",
    "rgb": {
      "text": [
        0,
        0,
        0
      ],
      "stroke": null,
      "background": null,
      "shadow": [
        52,
        238,
        78
      ]
    },
    "recommended_font_weight": 800,
    "recommended_bold": true,
    "reference_font_size_px": 60,
    "shadow_offset_em": [
      0.083,
      0.083
    ],
    "shadow_offset_px_at_60": [
      5,
      5
    ],
    "shadow_blur_px": 0
  }
] as const;

const BY_ID = new Map<string, FontStylePreset>(
  FONT_STYLE_PRESETS.map((preset) => [preset.id, preset]),
);

const BY_INDEX = new Map<number, FontStylePreset>(
  FONT_STYLE_PRESETS.map((preset) => [preset.index, preset]),
);

export function getPresetById(id: string): FontStylePreset | undefined {
  return BY_ID.get(id);
}

export function getPresetByIndex(index: number): FontStylePreset | undefined {
  return BY_INDEX.get(index);
}

export function getPresetsByCategory(category: PresetCategory): FontStylePreset[] {
  return FONT_STYLE_PRESETS.filter((preset) => preset.category === category);
}
