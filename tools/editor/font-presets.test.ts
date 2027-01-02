
/**
 * 字幕样式预设库（font-presets.ts / font-name.ts）回归。
 *
 * 覆盖：
 *   - 数据包 background_box 颜色映射（background_color → outline_color，back_color 归黑）
 *   - 同源 V2 字段：em / *_at_60 / recommended_bold → ASS 描边、底框内边距、投影
 *   - v1 presets.json 读取迁移（幂等），且不误伤描边/阴影预设
 *   - 数据包字体：按 name 表解析族名；解析失败回落文件名
 *   - ASS 样式导入
 *
 * 运行：node --import tsx --test tools/editor/font-presets.test.ts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { setProgramRoot } from '../../apps/desktop/src/main/services/portable-paths'
import {
  importPack,
  listPresets,
  presetsDir
} from '../../apps/desktop/src/main/services/font-presets'
import { readFontName } from '../../apps/desktop/src/main/services/font-name'
import { scalePresetStyle } from '../../apps/desktop/src/renderer/src/features/edit/model'
import type { AssStyle } from '../../apps/desktop/src/shared/types'

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-font-presets-test-'))
}

function cleanup(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Windows 上目录可能短暂被占用 */
  }
}

/** 用 bsdtar 把若干条目打成 zip（importPack 通过 tar -xf 解包）。 */
function makeZip(workDir: string, entries: Record<string, string | Buffer>): string {
  const src = path.join(workDir, 'pack')
  fs.mkdirSync(src, { recursive: true })
  for (const [name, content] of Object.entries(entries)) {
    const target = path.join(src, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  const zip = path.join(workDir, 'pack.zip')
  execFileSync('tar', ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true })
  return zip
}

function styleOf(presets: Array<{ id: string; style?: Partial<AssStyle> }>, id: string): Partial<AssStyle> {
  const hit = presets.find((p) => p.id === id)
  assert.ok(hit, `应导入预设 ${id}`)
  assert.ok(hit!.style, `预设 ${id} 应有 style`)
  return hit!.style!
}

test('数据包 background_box：background_color 写进 outline_color（底框色），back_color 归黑', async () => {
  const root = tempRoot()
  try {
    setProgramRoot(root)
    const zip = makeZip(path.join(root, 'src'), {
      'presets.json': JSON.stringify([
        {
          id: 'preset_15',
          name: '黑底白字',
          category: 'background_box',
          text_color: '#FFFFFF',
          background_color: '#000000',
          background_padding_px: [6, 14],
          background_border_radius_px: 8
        },
        {
          id: 'preset_16',
          name: '白底黑字',
          category: 'background_box',
          text_color: '#000000',
          background_color: '#FFFFFF',
          background_padding_px: [6, 14]
        },
        {
          id: 'preset_17',
          name: '黄底黑字',
          category: 'background_box',
          text_color: '#000000',
          background_color: '#FFDE00',
          background_padding_px: [6, 14]
        },
        {
          id: 'preset_18',
          name: '豆沙红底白字',
          category: 'background_box',
          text_color: '#FFFFFF',
          background_color: '#A74F59',
          background_padding_px: [6, 14]
        },
        {
          id: 'preset_19',
          name: '黑底薄荷绿字',
          category: 'background_box',
          text_color: '#69F0AE',
          background_color: '#000000',
          background_padding_px: [6, 14]
        }
      ])
    })
    const result = await importPack(zip)
    assert.equal(result.ok, true, result.error)
    assert.equal(result.imported, 5)

    const expect: Array<[string, string, string]> = [
      ['pack::preset_15', '#FFFFFF', '#000000'],
      ['pack::preset_16', '#000000', '#FFFFFF'],
      ['pack::preset_17', '#000000', '#FFDE00'],
      ['pack::preset_18', '#FFFFFF', '#A74F59'],
      ['pack::preset_19', '#69F0AE', '#000000']
    ]
    for (const [id, text, box] of expect) {
      const style = styleOf(result.presets, id)
      assert.equal(style.color, text, `${id} 文字色`)
      assert.equal(style.outline_color, box, `${id} 底框色（outline_color）`)
      assert.equal(style.back_color, '#000000', `${id} back_color 不应再承载底框色`)
      assert.equal(style.border_style, 3, `${id} 应为不透明底框`)
      assert.equal(style.outline, 6, `${id} 框内边距取 padding[0]`)
    }

    // 落盘后读回一致（store version 2）
    const raw = JSON.parse(fs.readFileSync(path.join(presetsDir(), 'presets.json'), 'utf8')) as {
      version: number
    }
    assert.equal(raw.version, 2)
    const listed = listPresets()
    assert.equal(styleOf(listed.presets, 'pack::preset_16').outline_color, '#FFFFFF')
  } finally {
    cleanup(root)
  }
})

test('同源 V2 数据包：em / *_at_60 / recommended_bold 映射成 ASS 字段', async () => {
  const root = tempRoot()
  try {
    setProgramRoot(root)
    const zip = makeZip(path.join(root, 'src'), {
      'presets.json': JSON.stringify({
        version: 2,
        reference_font_size_px: 60,
        presets: [
          {
            id: 'preset_04',
            name: '黄字黑边',
            category: 'outline',
            text_color: '#FFDE00',
            stroke_color: '#000000',
            recommended_font_weight: 800,
            recommended_bold: true,
            stroke_width_em_outer: 0.085,
            stroke_width_px_at_60_outer: 5
          },
          {
            id: 'preset_15',
            name: '黑底白字',
            category: 'background_box',
            text_color: '#FFFFFF',
            background_color: '#000000',
            recommended_bold: true,
            background_padding_em: [0.14, 0.28],
            background_padding_px_at_60: [8, 17],
            background_border_radius_em: 0.18,
            background_border_radius_px_at_60: 11
          },
          {
            id: 'preset_20',
            name: '白字蓝色投影',
            category: 'drop_shadow',
            text_color: '#FFFFFF',
            shadow_color: '#469DF3',
            recommended_bold: true,
            shadow_offset_em: [0.083, 0.083],
            shadow_offset_px_at_60: [5, 5],
            shadow_blur_px: 0
          },
          {
            // 只有 em、基准字号 50：0.085 × 50 = 4.25 → 4
            id: 'em_only',
            name: '只有 em 的描边',
            category: 'outline',
            text_color: '#FFFFFF',
            stroke_color: '#000000',
            reference_font_size_px: 50,
            stroke_width_em_outer: 0.085
          },
          {
            id: 'preset_01',
            name: '无样式',
            category: 'none',
            text_color: '#FFFFFF',
            recommended_font_weight: 400,
            recommended_bold: false
          }
        ]
      })
    })
    const result = await importPack(zip)
    assert.equal(result.ok, true, result.error)
    assert.equal(result.imported, 5)

    const outline = styleOf(result.presets, 'pack::preset_04')
    assert.equal(outline.outline, 5, '描边取 60px 实测值')
    assert.equal(outline.bold, true, 'recommended_bold → ASS Bold')
    assert.equal(outline.outline_color, '#000000')
    assert.equal(outline.border_style, 1, '描边预设要清掉底框标记')
    assert.equal(outline.shadow, 0, '描边预设不带投影')

    const box = styleOf(result.presets, 'pack::preset_15')
    assert.equal(box.border_style, 3)
    assert.equal(box.outline_color, '#000000', '底框色仍写进 outline_color')
    assert.equal(box.outline, 8, '框内边距取 padding[0]（60px 实测 8）')
    assert.equal(box.shadow, 0, '底框预设强制不带投影')
    assert.equal(box.bold, true)
    const boxNotes = result.presets.find((p) => p.id === 'pack::preset_15')?.notes ?? []
    assert.ok(boxNotes.some((n) => n.includes('圆角')), '圆角不支持要记 notes')

    const shadow = styleOf(result.presets, 'pack::preset_20')
    assert.equal(shadow.shadow, 5, '投影取 60px 实测偏移')
    assert.equal(shadow.back_color, '#469DF3')
    assert.equal(shadow.bold, true)
    assert.equal(shadow.outline, 0, '投影预设不带描边')
    assert.equal(shadow.border_style, 1)

    const emOnly = styleOf(result.presets, 'pack::em_only')
    assert.equal(emOnly.outline, 4, '无 px 时按 reference_font_size_px 换算 em')

    const plain = styleOf(result.presets, 'pack::preset_01')
    assert.equal(plain.bold, false, '无样式预设要清掉 Bold')
    assert.equal(plain.outline, 0)
    assert.equal(plain.border_style, 1)

    assert.equal(result.presets.find((p) => p.id === 'pack::preset_04')?.basisSize, 60)
    assert.equal(result.presets.find((p) => p.id === 'pack::em_only')?.basisSize, 50, '按包内基准字号记')
  } finally {
    cleanup(root)
  }
})

test('预设按基准字号换算：60px 实测参数套到 46px 字时描边/投影同比缩小', () => {
  const style = { color: '#FFFFFF', outline: 5, shadow: 5, back_color: '#000000', border_style: 1 }
  const at46 = scalePresetStyle(style, 60, 46)
  assert.equal(at46.outline, 4, '5 × 46/60 = 3.83 → 4')
  assert.equal(at46.shadow, 4)
  assert.equal(at46.color, '#FFFFFF', '颜色等非像素键不动')
  assert.equal(at46.border_style, 1)

  assert.equal(scalePresetStyle(style, 60, 60), style, '字号等于基准时原样返回')
  assert.equal(scalePresetStyle({ outline: 2 }, undefined, 46).outline, 2, '无 basisSize 的旧预设不换算')
})

test('v1 presets.json 迁移：底框预设 back_color → outline_color，幂等且不误伤描边预设', () => {
  const root = tempRoot()
  try {
    setProgramRoot(root)
    const dir = path.join(root, 'font_style_presets')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'presets.json'),
      JSON.stringify({
        version: 1,
        presets: [
          {
            id: 'old::box',
            name: '旧版白底黑字',
            category: 'background_box',
            style: {
              color: '#000000',
              outline_color: '#000000',
              back_color: '#FFFFFF',
              outline: 6,
              shadow: 0,
              border_style: 3
            }
          },
          {
            id: 'old::outline',
            name: '旧版描边',
            category: 'outline',
            style: {
              color: '#FFFFFF',
              outline_color: '#000000',
              back_color: '#123456',
              outline: 2,
              shadow: 0,
              border_style: 1
            }
          }
        ]
      }),
      'utf8'
    )
    const first = listPresets()
    const box = styleOf(first.presets, 'old::box')
    assert.equal(box.outline_color, '#FFFFFF', '底框色迁回 outline_color')
    assert.equal(box.back_color, '#000000', 'back_color 归黑')
    const outline = styleOf(first.presets, 'old::outline')
    assert.equal(outline.outline_color, '#000000', '非底框预设不动')
    assert.equal(outline.back_color, '#123456')

    // 幂等：再读一次结果不变
    const second = listPresets()
    assert.equal(styleOf(second.presets, 'old::box').outline_color, '#FFFFFF')
    assert.equal(styleOf(second.presets, 'old::box').back_color, '#000000')
  } finally {
    cleanup(root)
  }
})

test('数据包字体：族名取自字体 name 表（不是文件名）；无法解析回落文件名', async (t) => {
  const sysFont = ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/msyh.ttc'].find((p) =>
    fs.existsSync(p)
  )
  if (!sysFont) {
    t.skip('本机没有可用的系统字体样本')
    return
  }
  const info = readFontName(sysFont)
  assert.ok(info, `应能解析 ${sysFont}`)
  assert.ok((info!.family || '').length > 0)
  assert.ok(!/\.(ttf|ttc|otf)$/i.test(info!.family), '族名不应带扩展名')

  const root = tempRoot()
  try {
    setProgramRoot(root)
    const zip = makeZip(path.join(root, 'src'), {
      'presets.json': JSON.stringify([
        { id: 'p1', name: '描边', category: 'outline', text_color: '#FFFFFF', stroke_color: '#000000', stroke_width_px: 3 }
      ]),
      // 文件名故意与真实族名不同：必须从 name 表解析
      'fonts/SourceHanSansSC-Bold.ttf': fs.readFileSync(sysFont),
      'fonts/NotAFont.ttf': Buffer.from('this is not a font file')
    })
    const result = await importPack(zip)
    assert.equal(result.ok, true, result.error)
    const listed = listPresets()
    const byFile = new Map(listed.fonts.map((f) => [f.file, f]))
    const real = byFile.get('SourceHanSansSC-Bold.ttf')
    assert.ok(real, '字体文件应入库并出现在列表')
    assert.equal(real!.family, info!.family, 'family 取名字体表，而非文件名')
    const fake = byFile.get('NotAFont.ttf')
    assert.ok(fake)
    assert.equal(fake!.family, 'NotAFont', '解析失败回落去扩展名文件名')

    // 描边预设照常导入
    const stroke = styleOf(result.presets, 'pack::p1')
    assert.equal(stroke.outline_color, '#000000')
    assert.equal(stroke.outline, 3)
  } finally {
    cleanup(root)
  }
})

test('ASS 数据包导入：保留底框/描边关键字段', async () => {
  const root = tempRoot()
  try {
    setProgramRoot(root)
    const ass = [
      '[Script Info]',
      'ScriptType: v4.00+',
      'PlayResX: 1920',
      'PlayResY: 1080',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Box,Source Han Sans SC,52,&H00FFFFFF,&H000000FF,&H00112233,&H00000000,-1,0,0,0,100,100,0,0,3,8,0,2,10,10,40,1',
      ''
    ].join('\n')
    const zip = makeZip(path.join(root, 'src'), { 'styles.ass': ass })
    const result = await importPack(zip)
    assert.equal(result.ok, true, result.error)
    const style = result.presets[0].style ?? {}
    assert.equal(result.presets[0].category, 'background_box')
    assert.equal(style.font, 'Source Han Sans SC')
    assert.equal(style.color, '#FFFFFF')
    assert.equal(style.outline_color, '#332211', 'ASS BGR → RGB')
    assert.equal(style.border_style, 3)
    assert.equal(style.outline, 8)
    assert.equal(style.alignment, 2)
    assert.equal(style.bold, true)
  } finally {
    cleanup(root)
  }
})