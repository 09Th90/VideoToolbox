
/**
 * W2 字幕导出：保存▾（5 格式）+ 排布▾（4 排布）序列化与配置落盘。
 *
 * 文本基准来自 Python ASRData（tools/parity/subtitle-export-parity.mjs 做逐字节差分）；
 * 本文件守住：排布四模式、ASS 厘秒与双样式行序、JSON 结构、VTT 头/点毫秒/
 * 正文逗号保留、CRLF 落盘，以及 subtitle 分区非法补丁一律拒绝且不落盘。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_SUBTITLE_LAYOUT,
  SUBTITLE_LAYOUTS,
  SUBTITLE_SAVE_FORMATS,
  cueTimeToMs,
  layoutText,
  msToAssTime,
  normalizeSaveFormat,
  normalizeSubtitleLayout,
  saveFileName,
  uniqueSaveName,
  serializeSubtitle,
  toPlatformEol
} from '../../apps/desktop/src/shared/subtitle-export'
import { getConfig, resetConfig, updateConfig } from '../../apps/desktop/src/main/services/config'
import type { CueDto } from '../../apps/desktop/src/shared/types'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-subtitle-export-'))
const original = process.cwd()
process.chdir(tmp)
resetConfig()

test.after(() => {
  process.chdir(original)
  fs.rmSync(tmp, { recursive: true, force: true })
})

const CUES: CueDto[] = [
  { no: 1, start: '00:00:00,000', end: '00:00:01,500', text: 'Hello world', translated: '你好，世界' },
  { no: 2, start: '00:00:02,000', end: '00:00:04,200', text: 'Second line\nwith break', translated: '' }
]

test('格式与排布常量顺序照 Python：srt/ass/vtt/json/txt，菜单排布四值', () => {
  assert.deepEqual([...SUBTITLE_SAVE_FORMATS], ['srt', 'ass', 'vtt', 'json', 'txt'])
  assert.deepEqual([...SUBTITLE_LAYOUTS], ['译文在上', '原文在上', '仅译文', '仅原文'])
  assert.equal(DEFAULT_SUBTITLE_LAYOUT, '译文在上', 'Python subtitle_layout 出厂 TRANSLATE_ON_TOP')
})

test('排布四模式：有译文才拼两行，仅译文缺译文时回落原文', () => {
  assert.equal(layoutText('原文', '译文', '译文在上'), '译文\n原文')
  assert.equal(layoutText('原文', '译文', '原文在上'), '原文\n译文')
  assert.equal(layoutText('原文', '译文', '仅原文'), '原文')
  assert.equal(layoutText('原文', '译文', '仅译文'), '译文')
  assert.equal(layoutText('原文', '', '译文在上'), '原文')
  assert.equal(layoutText('原文', '', '仅译文'), '原文')
})

test('时间换算：SRT 毫秒 / ASS 厘秒（H:MM:SS.cc）', () => {
  assert.equal(msToAssTime(0), '0:00:00.00')
  assert.equal(msToAssTime(1500), '0:00:01.50')
  assert.equal(msToAssTime(4_200), '0:00:04.20')
  assert.equal(msToAssTime(3_723_456), '1:02:03.45')
  assert.equal(cueTimeToMs('00:00:04,200'), 4200)
  assert.equal(cueTimeToMs('0:00:01.50'), 1500)
  assert.equal(cueTimeToMs('garbage'), 0)
})

test('SRT/ASS 导出按排布拼装，ASS 样式行序与厘秒正确', () => {
  const srt = serializeSubtitle(CUES, { format: 'srt', layout: '译文在上' })
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:01,500\n你好，世界\nHello world\n\n2\n/)
  assert.ok(srt.endsWith('Second line\nwith break\n'), '只有原文时不出现空译文行')

  const ass = serializeSubtitle(CUES, { format: 'ass', layout: '译文在上' })
  assert.match(ass, /PlayResX: 1280/)
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:01\.50,Secondary,,0,0,0,,Hello world/)
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:01\.50,Default,,0,0,0,,你好，世界/)
  assert.match(ass, /Second line\\Nwith break/, 'ASS 正文换行必须转义为 \\N')

  const originalOnTop = serializeSubtitle(CUES, { format: 'ass', layout: '原文在上' })
  assert.match(originalOnTop, /Secondary,,0,0,0,,你好，世界/, '原文在上时译文走 Secondary（渲染在下）')
})

test('JSON 结构与 Python to_json 一致：键从 1 起、毫秒整数、四字段', () => {
  const parsed = JSON.parse(serializeSubtitle(CUES, { format: 'json', layout: '仅原文' })) as Record<
    string,
    Record<string, unknown>
  >
  assert.deepEqual(Object.keys(parsed), ['1', '2'])
  assert.deepEqual(parsed['1'], {
    start_time: 0,
    end_time: 1500,
    original_subtitle: 'Hello world',
    translated_subtitle: '你好，世界'
  })
  assert.equal(parsed['2'].translated_subtitle, '')
})

test('TXT 只拼文本', () => {
  assert.equal(
    serializeSubtitle(CUES, { format: 'txt', layout: '原文在上' }),
    'Hello world\n你好，世界\nSecond line\nwith break'
  )
})

test('VTT：WEBVTT 头 + 空行、点毫秒时间戳、正文逗号不改、布局与 BOM/换行规则', () => {
  const vtt = serializeSubtitle(CUES, { format: 'vtt', layout: '译文在上' })
  assert.equal(
    vtt,
    'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\n你好，世界\nHello world\n\n' +
      '00:00:02.000 --> 00:00:04.200\nSecond line\nwith break\n'
  )
  assert.ok(!vtt.includes('\uFEFF'), 'VTT 无 BOM')
  assert.ok(!vtt.includes('\r\n'), '序列化输出恒为 LF')
  assert.ok(!/^\d{2}:\d{2}:\d{2},\d{3} -->/m.test(vtt), '时间戳行不得残留逗号')
  assert.match(vtt, /你好，世界/, '正文里的中文逗号不能被误改')
  const asciiComma = serializeSubtitle(
    [{ no: 1, start: '00:00:00,000', end: '00:00:01,000', text: 'Hello, world', translated: '' }],
    { format: 'vtt', layout: '原文在上' }
  )
  assert.match(asciiComma, /\nHello, world\n/, '正文里的英文逗号不能被误改')

  const originalOnTop = serializeSubtitle(CUES, { format: 'vtt', layout: '原文在上' })
  assert.match(originalOnTop, /^WEBVTT\n\n00:00:00\.000 --> 00:00:01\.500\nHello world\n你好，世界\n/)
  const onlyTranslated = serializeSubtitle(CUES, { format: 'vtt', layout: '仅译文' })
  assert.match(onlyTranslated, /\n你好，世界\n\n00:00:02\.000/, '缺译文条目按仅译文回落原文')
  assert.match(onlyTranslated, /\nSecond line\nwith break\n$/)
  const onlyOriginal = serializeSubtitle(CUES, { format: 'vtt', layout: '仅原文' })
  assert.match(onlyOriginal, /\nHello world\n\n00:00:02\.000/, '仅原文不出现译文行')

  assert.equal(
    toPlatformEol(vtt),
    vtt.replace(/\n/g, '\r\n'),
    '落盘层 CRLF 转换保持现有行为'
  )
})

test('保存框文件名：整条路径贴进来也只保留叶子名（Windows 不再报路径不存在）', () => {
  assert.equal(saveFileName('srt', 'D:\\字幕\\[명일방주] 第一集.ko.zh_calibrated_v2.srt'), '[명일방주] 第一集.ko.zh_calibrated_v2.srt')
  assert.equal(saveFileName('ass', 'D:/字幕/x.srt'), 'x.ass')
  assert.equal(saveFileName(undefined, 'subtitle.calib.srt'), 'subtitle.calib.srt')
  assert.equal(saveFileName('srt', 'bad\u0000name.srt'), 'badname.srt')
  assert.equal(saveFileName('srt', ''), 'subtitle.srt')
})

test('连续点压缩：`GAME....zh.srt` 不再让 Windows 把 `..` 当上级目录', () => {
  assert.equal(
    saveFileName('srt', 'THIS GACHA COMPANY TEASED A REAL GAME.....zh.srt'),
    'THIS GACHA COMPANY TEASED A REAL GAME.zh.srt'
  )
  assert.equal(saveFileName('srt', 'a..b.srt'), 'a.b.srt')
  assert.equal(saveFileName('srt', '...a.srt'), 'a.srt')
  assert.equal(saveFileName('srt', 'dot...'), 'dot.srt')
})

test('重名候选：a.srt 已存在时给 a (2).srt，不覆盖', () => {
  const taken = new Set(['a.srt', 'a (2).srt'])
  assert.equal(uniqueSaveName('a.srt', (name) => taken.has(name)), 'a (3).srt')
  assert.equal(uniqueSaveName('b.srt', () => false), 'b.srt')
  assert.equal(uniqueSaveName('noext', (name) => name === 'noext'), 'noext (2)')
})

test('归一与换行：未知排布回落「译文在上」，未知格式回落 srt，落盘 CRLF', () => {
  assert.equal(normalizeSubtitleLayout('仅译文'), '仅译文')
  assert.equal(normalizeSubtitleLayout('从上到下'), '译文在上')
  assert.equal(normalizeSaveFormat('ASS'), 'ass')
  assert.equal(normalizeSaveFormat('mkv'), 'srt')
  assert.equal(toPlatformEol('a\nb\r\nc'), 'a\r\nb\r\nc')
})

test('subtitle 分区可原子保存读回，且不冲掉 transcribe', () => {
  updateConfig({ subtitle: { layout: '原文在上' } })
  assert.equal(getConfig().subtitle.layout, '原文在上')
  assert.equal(getConfig().subtitle.customPrompt, '', '出厂 Prompt 为空')

  updateConfig({ transcribe: { outputFormat: 'VTT' } })
  updateConfig({ subtitle: { customPrompt: '机器学习->Machine Learning' } })
  assert.equal(getConfig().subtitle.layout, '原文在上', '部分补丁不得回退排布')
  assert.equal(getConfig().transcribe.outputFormat, 'VTT')
})

test('非法 subtitle 补丁一律拒绝且不落盘', () => {
  const before = JSON.stringify(getConfig())
  const bad = [
    { subtitle: { layout: '居中' } },
    { subtitle: { layout: 1 } },
    { subtitle: { customPrompt: 42 } },
    { subtitle: { unknownKey: true } },
    { subtitle: 'SRT' }
  ]
  for (const patch of bad) {
    assert.throws(
      () => updateConfig(patch as never),
      (error: unknown) => (error as { code?: string }).code === 'invalid-config',
      `应拒绝：${JSON.stringify(patch)}`
    )
  }
  assert.equal(JSON.stringify(getConfig()), before, '拒绝后配置必须完全不变')
})
