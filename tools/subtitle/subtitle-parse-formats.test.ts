/**
 * 多格式字幕逐条解析单元测试：SRT / VTT（含 YouTube <c>）/ ASS（单语与双语）/ SSA / JSON。
 * 直跑：node --import tsx --test tools/subtitle/subtitle-parse-formats.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseCues } from '../../apps/desktop/src/main/services/srt'

test('SRT 逐条解析', () => {
  const srt = [
    '1',
    '00:00:01,000 --> 00:00:03,500',
    'Hello world',
    '',
    '2',
    '00:00:04,000 --> 00:00:06,200',
    'Second line'
  ].join('\n')

  const cues = parseCues(srt, '.srt')
  assert.equal(cues.length, 2)
  assert.equal(cues[0].start, '00:00:01,000')
  assert.equal(cues[0].end, '00:00:03,500')
  assert.equal(cues[0].text, 'Hello world')
  assert.equal(cues[1].no, 2)
})

test('VTT 解析跳过 WEBVTT/NOTE/STYLE 头、支持省略小时位并剥离内联标签', () => {
  const vtt = [
    'WEBVTT',
    '',
    'NOTE comment block',
    '',
    'STYLE',
    '::cue { color: yellow; }',
    '',
    'cue-1',
    '00:01.200 --> 00:03.400 align:start',
    '<b>Hello</b> <c.colorE5E5E5>world</c>',
    '',
    '00:01:02.000 --> 00:01:04.500',
    '<00:01:02.500>Second &amp; final'
  ].join('\n')

  const cues = parseCues(vtt, '.vtt')
  assert.equal(cues.length, 2)
  assert.equal(cues[0].start, '00:00:01,200')
  assert.equal(cues[0].end, '00:00:03,400')
  assert.equal(cues[0].text, 'Hello world')
  assert.equal(cues[1].start, '00:01:02,000')
  assert.equal(cues[1].text, 'Second & final')
})

test('ASS 单样式解析：剥离花括号特效并转换 \\N 换行', () => {
  const ass = [
    '[Script Info]',
    'ScriptType: v4.00+',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.23,0:00:03.45,Default,,0,0,0,,{\\an8\\pos(100,200)}Hello, world\\NLine 2'
  ].join('\n')

  const cues = parseCues(ass, '.ass')
  assert.equal(cues.length, 1)
  assert.equal(cues[0].start, '00:00:01,230')
  assert.equal(cues[0].end, '00:00:03,450')
  assert.equal(cues[0].text, 'Hello, world\nLine 2')
})

test('ASS 双样式（Default + Secondary）按时间键配对成原文/译文', () => {
  const ass = [
    '[Script Info]',
    'ScriptType: v4.00+',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:05.00,0:00:07.50,Secondary,,0,0,0,,你好，世界',
    'Dialogue: 0,0:00:05.00,0:00:07.50,Default,,0,0,0,,Hello, world'
  ].join('\n')

  const cues = parseCues(ass, '.ass')
  assert.equal(cues.length, 1)
  assert.equal(cues[0].text, 'Hello, world')
  assert.equal(cues[0].translated, '你好，世界')
})

test('SSA v4 自定义 Format 字段顺序解析', () => {
  const ssa = [
    '[Script Info]',
    'ScriptType: v4.00',
    '',
    '[Events]',
    'Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: Marked=0,0:00:02.00,0:00:04.00,Default,,0000,0000,0000,,SSA line\\htest'
  ].join('\n')

  const cues = parseCues(ssa, '.ssa')
  assert.equal(cues.length, 1)
  assert.equal(cues[0].text, 'SSA line test')
})

test('JSON 本应用 to_json 字典格式解析（含原文与译文）', () => {
  const json = JSON.stringify({
    '2': {
      start_time: 4000,
      end_time: 6000,
      original_subtitle: 'Second',
      translated_subtitle: '第二条'
    },
    '1': {
      start_time: 1000,
      end_time: 3000,
      original_subtitle: 'First',
      translated_subtitle: ''
    }
  })

  const cues = parseCues(json, '.json')
  assert.equal(cues.length, 2)
  assert.equal(cues[0].text, 'First')
  assert.equal(cues[0].translated, undefined)
  assert.equal(cues[1].text, 'Second')
  assert.equal(cues[1].translated, '第二条')
  assert.equal(cues[1].start, '00:00:04,000')
})

test('JSON 数组格式解析', () => {
  const json = JSON.stringify([
    { start: 0, end: 1500, text: 'Alpha' },
    { startMs: 1500, endMs: 3200, text: 'Beta', translated: '贝塔' }
  ])

  const cues = parseCues(json, '.json')
  assert.equal(cues.length, 2)
  assert.equal(cues[0].text, 'Alpha')
  assert.equal(cues[1].end, '00:00:03,200')
  assert.equal(cues[1].translated, '贝塔')
})
