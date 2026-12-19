<!-- @version 4.24.0 -->

# font_style_presets（字幕样式预设库）

字幕编辑「轨道样式」下拉的数据源。24 组预设已于 v2 按 **60px 实测调参**（同源
`font-style-presets` 2.0.0），参数比 v1 更接近原图：粗黑体字重、1.7 倍描边、
硬边 5px 投影、8px 底框内边距。

## 目录结构

| 路径 | 用途 |
| --- | --- |
| `presets.json` | 运行库（归一化后的 ASS 预设，原子写）；`presetsDir()` 读取的就是它 |
| `fonts/` | 数据包附带字体（只入库，不装系统）；`compose` 烧录时会追加 `fontsdir` |
| `source/font-style-presets-v2/` | 同源 V2 参数包（TS，em + 60px 两套实测值，零依赖） |
| `source/font_style_presets_datapack/presets.json` | 由 V2 导出的 JSON 数据包（可再次导入） |
| `source/font_style_presets_datapack.zip` | 可直接用「轨道样式 → +」导入的数据包（source 名不变，按 id 覆盖） |
| `source/presets.v1.json` | 升级前的 v1 运行库备份 |

## V2 → ASS 的映射口径

V1 是绝对像素（描边 2 / 底框 6 / 投影 3），V2 改成 em 比例并给出 60px 实测值。
导入器优先取 `*_px_at_60`，没有则按 `reference_font_size_px`（缺省 60）把 em 换算成
ASS 单位；ASS 表达不了的圆角/模糊记进 `notes`。

| 类型 | V2 参数（60px） | 运行库 ASS 字段 |
| --- | --- | --- |
| 描边 `#02`–`#14` | `stroke_width_em_outer` 0.085 → 5px | `outline: 5`、`bold: true`，并清底框/投影 |
| 底框 `#15`–`#19` | `background_padding_em` 0.14/0.28 → 8/17px；圆角 0.18em → 11px | `border_style: 3`、`outline: 8`（取 padding[0]）、`outline_color` = 底色、`shadow: 0`；圆角记 notes |
| 投影 `#20`–`#24` | `shadow_offset_em` 0.083 → 5px；`shadow_blur_px` 0 | `shadow: 5`、`back_color` = 投影色 |
| 字重 | `recommended_font_weight` 800 / `recommended_bold` true | `bold: true` |

运行库里的像素值保持 60px 基准不变，并记 `basisSize: 60`；套用到某条字幕时，
`scalePresetStyle()` 按 `当前字号 / 60` 换算 `outline` / `shadow`（46px 字下
5px 描边 → 4）。老数据包与 ASS 导入没有 `basisSize`，按绝对像素直接套用。

## 重新生成 / 导入

```bash
# 1) 由 V2 TS 包重新导出 JSON 数据包
node --import tsx tools/editor/font-presets-v2-pack.mts

# 2) 压缩后导入：字幕编辑 → 轨道样式 → +（选 source/font_style_presets_datapack.zip）
#    或直接调 importPack(zipPath)，id 不变、按 id 覆盖
```

运行库修改走 `edit:presets-import` / `importPack()` 的原子写，不要手改
`presets.json`；换新参数包时保持 zip 名 `font_style_presets_datapack.zip`，否则
`<source>::<id>` 会变，导入会追加重复项而不是覆盖。