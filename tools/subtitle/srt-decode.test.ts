// @version 4.22.5

/**
 * SRT 解码探测（apps/desktop/src/main/services/srt.ts 的 decodeAny）。
 *
 * 回归背景（2026-12-06 用户报障）：一份 4221 条的双语 SRT 是**合法 UTF-8**，
 * 但正文里带 5 个上游残留的 U+FFFD。旧实现拿「解出来有没有 U+FFFD」当
 * 「是不是 UTF-8」的判据，于是误判成非 UTF-8，回退 gb18030 → big5 →
 * shift_jis → latin1，整份文件被按单字节解码，界面全部变成
 * "æ¯çš„" / "[éŸ³æ¥½]"。
 *
 * 守住：合法 UTF-8 一律按 UTF-8 解，正文内的 U+FFFD 原样保留、不触发回退。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import iconv from 'iconv-lite'

import { decodeAny, parseCues } from '../../apps/desktop/src/main/services/srt'

const BILINGUAL = [
  '1',
  '00:01:10,600 --> 00:01:13,280',
  '这个表情也很好听，但[音乐]之后，',
  'この表情もいいんだけど[音楽]さ、後',
  '',
  '2',
  '00:03:05,359 --> 00:03:05,920',
  '呃，等一下。',
  'え、待って',
  ''
].join('\r\n')

test('合法 UTF-8：正文含 U+FFFD 也按 UTF-8 解码，不触发编码回退', () => {
  const damaged = BILINGUAL.replace('この表情', '\ufffd\ufffd\ufffdの表情').replace(
    '等一下',
    '等\ufffd\ufffd下'
  )
  const buf = Buffer.from(damaged, 'utf8')
  assert.equal(buf.includes(Buffer.from('\ufffd', 'utf8')), true, '样本必须真的带 U+FFFD')

  const text = decodeAny(buf)
  assert.equal(text, damaged)
  assert.ok(!text.includes('æ¯'), '不得出现 latin1 乱码')
  assert.ok(text.includes('[音楽]'))
})

test('合法 UTF-8 无坏字符：逐字还原', () => {
  assert.equal(decodeAny(Buffer.from(BILINGUAL, 'utf8')), BILINGUAL)
})

test('UTF-8 BOM：剥掉 BOM 后解码', () => {
  const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(BILINGUAL, 'utf8')])
  assert.equal(decodeAny(buf), BILINGUAL)
})

test('UTF-16LE BOM：按 UTF-16 解码', () => {
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(BILINGUAL, 'utf16le')])
  assert.equal(decodeAny(buf), BILINGUAL)
})

test('GB18030（无 BOM）：按 gb18030 解码，不出乱码', () => {
  const buf = iconv.encode(BILINGUAL, 'gb18030')
  const text = decodeAny(buf)
  assert.equal(text, BILINGUAL)
  assert.ok(!text.includes('\ufffd'))
})

test('非 UTF-8 的西欧文本：回落 latin1 仍可读', () => {
  const source = '1\r\n00:00:01,000 --> 00:00:02,000\r\nCafé déjà vu\r\n'
  const buf = Buffer.from(source, 'latin1')
  assert.equal(decodeAny(buf), source)
})

test('parseCues：坏字符文件仍解析出全部条目，且首条正文不被截断', () => {
  const damaged = BILINGUAL.replace('この表情', '\ufffd\ufffd\ufffdの表情')
  const cues = parseCues(Buffer.from(damaged, 'utf8'))
  assert.equal(cues.length, 2)
  assert.equal(cues[0].startMs, 70600)
  assert.equal(cues[0].text, '这个表情也很好听，但[音乐]之后，\n\ufffd\ufffd\ufffdの表情もいいんだけど[音楽]さ、後')
  assert.equal(cues[1].text.trimEnd(), '呃，等一下。\nえ、待って')
})
