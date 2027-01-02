/**
 * 视频切片附带文件同步切分单测：SRT / 弹幕序号 JSON / 标准化 JSONL 的裁剪与前移，
 * 发现与排除规则，格式保真，以及与 runSplitNative 的真实 ffmpeg 集成。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  CompanionFormatError,
  hhmmss,
  listCompanionCandidates,
  loadCompanionSources,
  parseDanmakuJsonDocument,
  parseSrtDocument,
  sliceCompanionsForSegment,
  sliceDanmakuJsonText,
  sliceDanmakuJsonlText,
  sliceSrtText
} from '../../apps/desktop/src/main/services/split-companions'
import { runSplitNative } from '../../apps/desktop/src/main/services/split-native'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-split-companions-'))
const FFMPEG = 'ffmpeg'
const HAS_FFMPEG =
  spawnSync(FFMPEG, ['-version'], { encoding: 'utf8', windowsHide: true }).status === 0

test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

interface CueSpec {
  i?: number
  s: string
  e: string
  lines: string[]
  suffix?: string
}

function srtText(cues: CueSpec[], eol = '\r\n'): string {
  const blocks = cues.map((cue, idx) =>
    [`${cue.i ?? idx + 1}`, `${cue.s} --> ${cue.e}${cue.suffix ?? ''}`, ...cue.lines].join(eol)
  )
  return blocks.join(eol + eol) + eol
}

function msToSrt(ms: number): string {
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  const x = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(x).padStart(3, '0')}`
}

/* ------------------------------------------------------------------ *
 * SRT
 * ------------------------------------------------------------------ */

test('SRT：全窗口裁剪保持原文字节不变（CRLF / 双语 / 序号 / 末尾单换行）', () => {
  const src = srtText([
    { s: '00:04:30,320', e: '00:04:31,240', lines: ['我们走吧。', "Let's go."] },
    { s: '00:04:31,920', e: '00:04:33,560', lines: ['好。', 'Okay.'] }
  ])
  const r = sliceSrtText(src, 0, 10 * 60 * 1000)
  assert.equal(r.text, src)
  assert.equal(r.kept, 2)
  assert.equal(r.dropped, 0)
  assert.equal(r.clamped, 0)
})

test('SRT：删段前内容、跨切点条目保留并截到段首 00:00:00,000、段边界半开', () => {
  const src = srtText([
    { s: '00:00:00,500', e: '00:00:01,000', lines: ['一'] },
    { s: '00:00:01,500', e: '00:00:03,500', lines: ['跨切点', 'cross'] },
    { s: '00:00:04,000', e: '00:00:05,000', lines: ['右边界外'] },
    { s: '00:00:05,200', e: '00:00:06,000', lines: ['后'] }
  ])
  const r = sliceSrtText(src, 2000, 4000)
  assert.equal(r.kept, 1)
  assert.equal(r.dropped, 3)
  assert.equal(r.clamped, 1)
  assert.equal(
    r.text,
    ['1', '00:00:00,000 --> 00:00:01,500', '跨切点', 'cross'].join('\r\n') + '\r\n'
  )
})

test('SRT：多段切分时跨段条目两段各留一份并各自贴边裁剪，序号从 1 重排', () => {
  const src = srtText([
    { s: '00:00:00,000', e: '00:00:01,000', lines: ['第一段'] },
    { s: '00:00:04,500', e: '00:00:06,500', lines: ['跨 5 秒', 'across 5s'] },
    { s: '00:00:08,000', e: '00:00:09,000', lines: ['第二段'] }
  ])
  const first = sliceSrtText(src, 0, 5000)
  assert.equal(first.kept, 2)
  assert.equal(first.clamped, 1)
  assert.equal(first.dropped, 1)
  assert.ok(first.text.includes('00:00:04,500 --> 00:00:05,000'))
  assert.ok(first.text.startsWith('1\r\n00:00:00,000 --> 00:00:01,000'))

  const second = sliceSrtText(src, 5000, 10000)
  assert.equal(second.kept, 2)
  assert.equal(second.clamped, 1)
  assert.equal(second.dropped, 1)
  assert.ok(second.text.startsWith('1\r\n00:00:00,000 --> 00:00:01,500\r\n跨 5 秒'))
  assert.ok(second.text.includes('\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n第二段'))
})

test('SRT：LF 换行、毫秒用点、时间轴后缀与无末尾换行都原样保留', () => {
  const a = srtText([{ s: '00:00:01.000', e: '00:00:02.500', lines: ['A'], suffix: ' align:start position:0%' }], '\n').trimEnd()
  const r = sliceSrtText(a, 0, 10000)
  assert.equal(r.text, a)
  const b = srtText([
    { s: '00:00:00,000', e: '00:00:01,000', lines: ['一'] },
    { s: '00:00:02,000', e: '00:00:03,000', lines: ['二'] }
  ], '\n').trimEnd()
  const out = sliceSrtText(b, 1000, 3000)
  assert.equal(out.text, '1\n00:00:01,000 --> 00:00:02,000\n二')
})

test('SRT：畸形结构抛 CompanionFormatError', () => {
  assert.throws(() => parseSrtDocument('这不是 SRT'), CompanionFormatError)
  assert.throws(() => parseSrtDocument('1\r\n00:00:02,000 --> 00:00:01,000\r\n倒置\r\n'), CompanionFormatError)
  assert.throws(() => sliceSrtText('', 0, 1000), CompanionFormatError)
})

/* ------------------------------------------------------------------ *
 * 序号式弹幕 JSON
 * ------------------------------------------------------------------ */

function danmakuDoc(entries: Array<Record<string, unknown>>, eol = '\r\n', trailing = false): string {
  const obj: Record<string, Record<string, unknown>> = {}
  entries.forEach((entry, idx) => {
    obj[String(idx + 1)] = entry
  })
  return JSON.stringify(obj, null, 2).replace(/\n/g, eol) + (trailing ? eol : '')
}

test('弹幕 JSON：全窗口裁剪与原文件逐字节一致（2 空格缩进 / CRLF / 无末尾换行 / emoji）', () => {
  const src = danmakuDoc([
    { start_time: 41788, end_time: 44788, original_subtitle: 'hi 🫠', translated_subtitle: '嗨 🫠' },
    { start_time: 5300000, end_time: 5303000, original_subtitle: 'x', translated_subtitle: '叉' }
  ])
  const r = sliceDanmakuJsonText(src, 0, 9000000)
  assert.equal(r.text, src)
  assert.equal(r.kept, 2)
  assert.equal(r.dropped, 0)
  assert.equal(r.clamped, 0)
})

test('弹幕 JSON：删 01:27:30 之前条目并整体前移，跨切点贴边截断，序号从 1 重排', () => {
  const src = danmakuDoc(
    [
      { start_time: 5000000, end_time: 5003000, original_subtitle: '早', translated_subtitle: '早' },
      { start_time: 5248000, end_time: 5252000, original_subtitle: '压线', translated_subtitle: '压线' },
      { start_time: 5370535, end_time: 5373535, original_subtitle: 'after', translated_subtitle: '之后', author: 'u' }
    ],
    '\r\n',
    true
  )
  const cut = 5250000
  const r = sliceDanmakuJsonText(src, cut, 9000000)
  assert.equal(r.kept, 2)
  assert.equal(r.dropped, 1)
  assert.equal(r.clamped, 1)
  assert.ok(!r.text.includes('早'))
  assert.ok(r.text.startsWith('{\r\n  "1": {\r\n    "start_time": 0,\r\n    "end_time": 2000,'))
  assert.ok(r.text.includes('"2": {\r\n    "start_time": 120535,\r\n    "end_time": 123535,'))
  assert.ok(r.text.endsWith('}\r\n'))
  assert.deepEqual(Object.keys(JSON.parse(r.text)), ['1', '2'])
  const first = JSON.parse(r.text)['1']
  assert.equal(first.translated_subtitle, '压线')
})

test('弹幕 JSON：4 空格缩进保留；无 end_time 的时间点条目只看起点是否落入窗口', () => {
  const obj = {
    '1': { start_time: 1000, original_subtitle: 'a' },
    '2': { start_time: 1999, end_time: 2500, original_subtitle: 'b' },
    '3': { start_time: 3000, end_time: 4000, original_subtitle: 'c' }
  }
  const src = JSON.stringify(obj, null, 4)
  const r = sliceDanmakuJsonText(src, 2000, 3000)
  assert.equal(r.kept, 1)
  assert.equal(r.dropped, 2)
  assert.equal(r.clamped, 1)
  assert.equal(r.text, JSON.stringify({ '1': { start_time: 0, end_time: 500, original_subtitle: 'b' } }, null, 4))
  const point = sliceDanmakuJsonText(src, 1000, 2000)
  // 时间点条目 '1' 起点 1000 落在窗口内；区间条目 '2'（1999→2500）与窗口有 1ms 交集被贴边截断保留
  assert.equal(point.kept, 2)
  assert.equal(point.clamped, 1)
  assert.deepEqual(JSON.parse(point.text)['1'], { start_time: 0, end_time: 0, original_subtitle: 'a' })
  assert.deepEqual(JSON.parse(point.text)['2'], { start_time: 999, end_time: 1000, original_subtitle: 'b' })
})

test('弹幕 JSON：原始直播聊天记录（逐行 JSON）与非法结构抛 CompanionFormatError', () => {
  assert.throws(() => parseDanmakuJsonDocument('{"a":1}\n{"b":2}\n'), CompanionFormatError)
  assert.throws(() => parseDanmakuJsonDocument('[]'), CompanionFormatError)
  assert.throws(() => parseDanmakuJsonDocument('{"1": {"foo": 1}}'), CompanionFormatError)
  assert.throws(() => parseDanmakuJsonDocument('{}'), CompanionFormatError)
  assert.throws(() => parseDanmakuJsonDocument('{"1": {"start_time": "12"}}'), CompanionFormatError)
})

/* ------------------------------------------------------------------ *
 * 标准化弹幕 JSONL
 * ------------------------------------------------------------------ */

test('弹幕 JSONL：t_ms 前移、t 重算、序号以外字段原样、窗口半开', () => {
  const rows = [
    { t_ms: 500, t: '00:00:00.500', author: 'a', text: '早' },
    { t_ms: 1500, t: '00:00:01.500', author: 'b', text: '中' },
    { t_ms: 2500, t: '00:00:02.500', author: 'c', text: '尾' }
  ]
  const src = rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
  const r = sliceDanmakuJsonlText(src, 1000, 2500)
  assert.equal(r.kept, 1)
  assert.equal(r.dropped, 2)
  assert.equal(r.text, JSON.stringify({ t_ms: 500, t: '00:00:00.500', author: 'b', text: '中' }) + '\n')
  assert.equal(hhmmss(3723004), '01:02:03.004')
  assert.equal(hhmmss(0), '00:00:00.000')
  assert.throws(() => sliceDanmakuJsonlText('{"t_ms":1}\n不是 JSON\n', 0, 1000), CompanionFormatError)
})

/* ------------------------------------------------------------------ *
 * 发现、命名、编码与落盘
 * ------------------------------------------------------------------ */

function makeCompanionFolder(name: string): { dir: string; src: string } {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  const src = path.join(dir, 'ep.mp4')
  fs.writeFileSync(src, Buffer.alloc(16))
  const srt = srtText([
    { s: '00:00:00,500', e: '00:00:01,500', lines: ['一', 'one'] },
    { s: '00:00:01,600', e: '00:00:03,400', lines: ['跨段', 'across'] },
    { s: '00:00:03,500', e: '00:00:04,000', lines: ['尾', 'tail'] }
  ])
  fs.writeFileSync(path.join(dir, 'ep_en.zh_calibrated.srt'), Buffer.from(srt, 'utf8'))
  fs.writeFileSync(
    path.join(dir, 'ep_弹幕.live_chat.zh.json'),
    Buffer.from(
      danmakuDoc([
        { start_time: 500, end_time: 1500, original_subtitle: '一', translated_subtitle: '一' },
        { start_time: 1600, end_time: 3400, original_subtitle: '跨', translated_subtitle: '跨' },
        { start_time: 3500, end_time: 4000, original_subtitle: '尾', translated_subtitle: '尾' }
      ]),
      'utf8'
    )
  )
  fs.writeFileSync(
    path.join(dir, 'ep_弹幕.live_chat.normalized.jsonl'),
    Buffer.from(
      [{ t_ms: 500, t: '00:00:00.500', text: '一' }, { t_ms: 2500, t: '00:00:02.500', text: '跨' }]
        .map((row) => JSON.stringify(row))
        .join('\n') + '\n',
      'utf8'
    )
  )
  // 原始直播聊天记录（逐行、无 start_time）：应被跳过
  fs.writeFileSync(path.join(dir, 'ep_弹幕.live_chat.json'), '{"a":1}\n{"b":2}\n', 'utf8')
  // 不支持的 ASS
  fs.writeFileSync(path.join(dir, 'ep_en.ass'), '[Script Info]\n', 'utf8')
  // 本工具已产出的分段：不得当源附带文件
  fs.writeFileSync(path.join(dir, 'ep_part01_00-00-00-00-00-02_en.zh_calibrated.srt'), srt, 'utf8')
  // 其它视频的附带文件
  fs.writeFileSync(path.join(dir, 'other_en.srt'), srt, 'utf8')
  // 非附带扩展名
  fs.writeFileSync(path.join(dir, 'ep_note.txt'), 'hello', 'utf8')
  return { dir, src }
}

test('发现：只收同目录同名前缀的 .srt / 弹幕 JSON / JSONL，排除已产出分段与无关文件', () => {
  const { dir, src } = makeCompanionFolder('discover')
  assert.deepEqual(listCompanionCandidates(src), [
    'ep_en.ass',
    'ep_en.zh_calibrated.srt',
    'ep_弹幕.live_chat.json',
    'ep_弹幕.live_chat.normalized.jsonl',
    'ep_弹幕.live_chat.zh.json'
  ])
  const loaded = loadCompanionSources(src)
  assert.deepEqual(
    loaded.sources.map((s) => `${s.name}:${s.format}`),
    ['ep_en.zh_calibrated.srt:srt', 'ep_弹幕.live_chat.normalized.jsonl:danmaku-jsonl', 'ep_弹幕.live_chat.zh.json:danmaku-json']
  )
  assert.equal(loaded.notes.length, 2)
  assert.ok(loaded.notes.every((n) => n.level === 'dim'))
  assert.ok(loaded.notes[0].text.includes('ep_en.ass'))
  assert.ok(loaded.notes[1].text.includes('ep_弹幕.live_chat.json'))
  assert.ok(fs.existsSync(dir))
})

test('落盘：每段产出以视频段名为前缀的附带文件，内容前移，统计正确', () => {
  const { src } = makeCompanionFolder('write')
  const outDir = path.join(tmp, 'write-out')
  fs.mkdirSync(outDir, { recursive: true })
  const loaded = loadCompanionSources(src)

  const first = sliceCompanionsForSegment(loaded.sources, {
    index: 1,
    startSec: 0,
    endSec: 2,
    partBase: 'ep_part01_00-00-00-00-00-02',
    outDir
  })
  assert.equal(first.notes.length, 0)
  assert.deepEqual(
    first.files.map((f) => [path.basename(f.path), f.kind, f.kept, f.dropped, f.clamped]),
    [
      ['ep_part01_00-00-00-00-00-02_en.zh_calibrated.srt', 'subtitle', 2, 1, 1],
      ['ep_part01_00-00-00-00-00-02_弹幕.live_chat.normalized.jsonl', 'danmaku', 1, 1, 0],
      ['ep_part01_00-00-00-00-00-02_弹幕.live_chat.zh.json', 'danmaku', 2, 1, 1]
    ]
  )
  const srtOut = fs.readFileSync(first.files[0].path, 'utf8')
  assert.ok(srtOut.startsWith('1\r\n00:00:00,500 --> 00:00:01,500\r\n一\r\none\r\n\r\n2\r\n00:00:01,600 --> 00:00:02,000\r\n跨段\r\nacross\r\n'))
  const jsonOut = JSON.parse(fs.readFileSync(first.files[2].path, 'utf8'))
  assert.deepEqual(Object.keys(jsonOut), ['1', '2'])
  assert.equal(jsonOut['2'].start_time, 1600)
  assert.equal(jsonOut['2'].end_time, 2000)
  const jsonlOut = fs.readFileSync(first.files[1].path, 'utf8')
  assert.equal(jsonlOut, JSON.stringify({ t_ms: 500, t: '00:00:00.500', text: '一' }) + '\n')
  assert.ok(first.files.every((f) => f.index === 1 && f.size === fs.statSync(f.path).size))

  const second = sliceCompanionsForSegment(loaded.sources, {
    index: 2,
    startSec: 2,
    endSec: 4,
    partBase: 'ep_part01_00-00-00-00-00-02',
    outDir
  })
  // 同名冲突走 _2 后缀，不覆盖第一段产物
  assert.deepEqual(second.files.map((f) => path.basename(f.path)), [
    'ep_part01_00-00-00-00-00-02_en.zh_calibrated_2.srt',
    'ep_part01_00-00-00-00-00-02_弹幕.live_chat.normalized_2.jsonl',
    'ep_part01_00-00-00-00-00-02_弹幕.live_chat.zh_2.json'
  ])
  const srt2 = fs.readFileSync(second.files[0].path, 'utf8')
  assert.equal(
    srt2,
    ['1', '00:00:00,000 --> 00:00:01,400', '跨段', 'across', '', '2', '00:00:01,500 --> 00:00:02,000', '尾', 'tail']
      .join('\r\n') + '\r\n'
  )
  assert.equal(second.files[2].clamped, 1)
})

test('落盘：段内无任何条目时不产出文件，只留 dim 提示', () => {
  const { src } = makeCompanionFolder('empty')
  const outDir = path.join(tmp, 'empty-out')
  fs.mkdirSync(outDir, { recursive: true })
  const loaded = loadCompanionSources(src)
  const outcome = sliceCompanionsForSegment(loaded.sources, {
    index: 3,
    startSec: 100,
    endSec: 200,
    partBase: 'ep_part03',
    outDir
  })
  assert.equal(outcome.files.length, 0)
  assert.equal(outcome.notes.length, 3)
  assert.ok(outcome.notes.every((n) => n.level === 'dim' && n.text.includes('未产出')))
  assert.deepEqual(fs.readdirSync(outDir), [])
})

test('编码：带 BOM 的 UTF-8 / UTF-16LE / UTF-16BE 字幕按原编码写回', () => {
  const dir = path.join(tmp, 'enc')
  fs.mkdirSync(dir, { recursive: true })
  const base = path.join(dir, 'v.mp4')
  fs.writeFileSync(base, Buffer.alloc(8))
  const srt = ['1', '00:00:00,000 --> 00:00:02,000', '你好', ''].join('\r\n')
  fs.writeFileSync(path.join(dir, 'v_u8bom.srt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(srt, 'utf8')]))
  fs.writeFileSync(path.join(dir, 'v_u16le.srt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srt, 'utf16le')]))
  const le = Buffer.from(srt, 'utf16le')
  const be = Buffer.allocUnsafe(le.length)
  for (let i = 0; i + 1 < le.length; i += 2) {
    be[i] = le[i + 1]
    be[i + 1] = le[i]
  }
  fs.writeFileSync(path.join(dir, 'v_u16be.srt'), Buffer.concat([Buffer.from([0xfe, 0xff]), be]))
  const loaded = loadCompanionSources(base)
  assert.deepEqual(loaded.sources.map((s) => `${s.name}:${s.bom}`), ['v_u16be.srt:utf16be', 'v_u16le.srt:utf16le', 'v_u8bom.srt:utf8'])
  const outDir = path.join(tmp, 'enc-out')
  fs.mkdirSync(outDir, { recursive: true })
  const outcome = sliceCompanionsForSegment(loaded.sources, {
    index: 1,
    startSec: 0,
    endSec: 2,
    partBase: 'v_part01',
    outDir
  })
  assert.equal(outcome.files.length, 3)
  const u8 = fs.readFileSync(path.join(outDir, 'v_part01_u8bom.srt'))
  assert.deepEqual([...u8.subarray(0, 3)], [0xef, 0xbb, 0xbf])
  assert.equal(u8.subarray(3).toString('utf8'), srt)
  const u16le = fs.readFileSync(path.join(outDir, 'v_part01_u16le.srt'))
  assert.deepEqual([...u16le.subarray(0, 2)], [0xff, 0xfe])
  assert.equal(u16le.subarray(2).toString('utf16le'), srt)
  const u16be = fs.readFileSync(path.join(outDir, 'v_part01_u16be.srt'))
  assert.deepEqual([...u16be.subarray(0, 2)], [0xfe, 0xff])
  const body = u16be.subarray(2)
  let decoded = ''
  for (let i = 0; i + 1 < body.length; i += 2) decoded += String.fromCharCode((body[i] << 8) | body[i + 1])
  assert.equal(decoded, srt)
})

/* ------------------------------------------------------------------ *
 * 与 runSplitNative 的集成（真实 ffmpeg）
 * ------------------------------------------------------------------ */

function makeVideoWithCompanions(name: string): { dir: string; src: string } {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  const src = path.join(dir, 'ep.mp4')
  const r = spawnSync(
    FFMPEG,
    [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=4:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '24',
      '-c:a', 'aac', '-shortest', src
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal(r.status, 0, `ffmpeg 生成素材失败：${(r.stderr || '').slice(-400)}`)
  fs.writeFileSync(
    path.join(dir, 'ep_en.zh_calibrated.srt'),
    Buffer.from(
      srtText([
        { s: '00:00:00,500', e: '00:00:01,500', lines: ['第一段字幕', 'part one'] },
        { s: '00:00:01,800', e: '00:00:02,600', lines: ['跨两秒切点', 'across 2s'] },
        { s: '00:00:03,000', e: '00:00:03,800', lines: ['第二段字幕', 'part two'] }
      ]),
      'utf8'
    )
  )
  fs.writeFileSync(
    path.join(dir, 'ep_弹幕.live_chat.zh.json'),
    Buffer.from(
      danmakuDoc([
        { start_time: 500, end_time: 1500, original_subtitle: 'first', translated_subtitle: '第一' },
        { start_time: 1800, end_time: 2600, original_subtitle: 'across', translated_subtitle: '跨点' },
        { start_time: 3000, end_time: 3800, original_subtitle: 'second', translated_subtitle: '第二' }
      ]),
      'utf8'
    )
  )
  return { dir, src }
}

test('集成：真实切片默认同步切分同名字幕与弹幕，产出落在同一输出目录', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const { src } = makeVideoWithCompanions('native-on')
  const outDir = path.join(tmp, 'native-on-out')
  const logs: string[] = []
  const res = await runSplitNative(
    { file: src, points: '00:00:02', mode: 'auto', out: outDir },
    { ffmpeg: FFMPEG, ffprobe: 'ffprobe', onLog: (_s, text) => logs.push(text) }
  )
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.error))
  assert.ok(res.result)
  const plan = res.result
  assert.equal(plan.outputs.length, 2)
  const companions = plan.companions ?? []
  assert.equal(companions.length, 4)
  assert.deepEqual(companions.map((c) => [c.index, c.kind]), [
    [1, 'subtitle'],
    [1, 'danmaku'],
    [2, 'subtitle'],
    [2, 'danmaku']
  ])
  for (const [i, output] of plan.outputs.entries()) {
    const base = path.basename(output.path, path.extname(output.path))
    const seg = companions.filter((c) => c.index === output.index)
    for (const c of seg) {
      assert.equal(path.dirname(c.path), outDir)
      assert.ok(path.basename(c.path).startsWith(base), `${path.basename(c.path)} 应以 ${base} 开头`)
      assert.ok(fs.existsSync(c.path))
    }
    assert.equal(seg.length, 2, `第 ${i + 1} 段应有字幕与弹幕两个附带文件`)
  }
  const seg2srt = fs.readFileSync(companions[2].path, 'utf8')
  assert.ok(seg2srt.startsWith('1\r\n00:00:00,000 --> 00:00:00,600\r\n跨两秒切点\r\nacross 2s\r\n\r\n2\r\n00:00:01,000 --> 00:00:01,800\r\n第二段字幕\r\npart two\r\n'))
  assert.equal(companions[2].clamped, 1)
  assert.equal(companions[2].kept, 2)
  assert.equal(companions[2].dropped, 1)
  const seg2json = JSON.parse(fs.readFileSync(companions[3].path, 'utf8'))
  assert.deepEqual(Object.keys(seg2json), ['1', '2'])
  assert.equal(seg2json['1'].start_time, 0)
  assert.equal(seg2json['1'].end_time, 600)
  assert.equal(seg2json['2'].start_time, 1000)
  assert.equal(seg2json['2'].translated_subtitle, '第二')
  assert.ok(logs.some((line) => line.includes('[附带] 发现 2 个同名字幕/弹幕')))
  assert.ok(logs.some((line) => line.includes('[附带] 第 1/2 段 → ')))
  assert.ok(logs.some((line) => line.includes('[附带] 第 2/2 段 → ')))
})

test('集成：withCompanions=false 只切视频，不扫描也不产出附带文件', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const { src } = makeVideoWithCompanions('native-off')
  const outDir = path.join(tmp, 'native-off-out')
  const logs: string[] = []
  const res = await runSplitNative(
    { file: src, points: '00:00:02', mode: 'auto', out: outDir, withCompanions: false },
    { ffmpeg: FFMPEG, ffprobe: 'ffprobe', onLog: (_s, text) => logs.push(text) }
  )
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.error))
  assert.ok(res.result)
  assert.deepEqual(res.result.companions, [])
  assert.ok(logs.every((line) => !line.includes('[附带]')))
  const names = fs.readdirSync(outDir)
  assert.ok(names.every((n) => /\.(mp4|mkv)$/.test(n)), `输出目录不应有附带文件：${names.join(', ')}`)
})

test('集成：视频源没有同名字幕 / 弹幕时正常切片，附带清单为空数组并给出提示', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const dir = path.join(tmp, 'native-none')
  fs.mkdirSync(dir, { recursive: true })
  const src = path.join(dir, 'solo.mp4')
  const r = spawnSync(
    FFMPEG,
    [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=160x120:d=3:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '24',
      '-c:a', 'aac', '-shortest', src
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal(r.status, 0)
  const logs: string[] = []
  const res = await runSplitNative(
    { file: src, points: '00:00:01', mode: 'auto', out: path.join(tmp, 'native-none-out') },
    { ffmpeg: FFMPEG, ffprobe: 'ffprobe', onLog: (_s, text) => logs.push(text) }
  )
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.error))
  assert.ok(res.result)
  assert.deepEqual(res.result.companions, [])
  assert.ok(logs.some((line) => line.includes('未发现可同步切分的同名字幕')))
  assert.ok(msToSrt(1500) === '00:00:01,500')
})
