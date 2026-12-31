
/**
 * 翻译产物排布：Python `translate` 命令固定「原文在上」，TS 壳按 config.subtitle.layout 重排。
 * 守住：译文在上 / 仅译文 / 仅原文 / 原文在上（不重写）/ JSON（分字段存放，不适用）/ 非 .srt（跳过）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { applySubtitleLayoutToOutput } from '../../apps/desktop/src/main/services/subtitle-python'
import type { SubtitleLayout } from '../../apps/desktop/src/shared/subtitle-export'
import type { CueDto } from '../../apps/desktop/src/shared/types'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-translate-layout-'))
const CUES: CueDto[] = [
  { no: 1, start: '00:00:01,000', end: '00:00:02,000', text: 'Hello world', translated: '你好，世界' },
  { no: 2, start: '00:00:03,400', end: '00:00:04,500', text: 'Only original' }
]

const ENGINE_OUTPUT = '1\r\n00:00:01,000 --> 00:00:02,000\r\nHello world\r\n你好，世界\r\n\r\n2\r\n00:00:03,400 --> 00:00:04,500\r\nOnly original\r\n'

function probe(layout: SubtitleLayout) {
  const file = path.join(tmp, `probe-${layout}.srt`)
  fs.writeFileSync(file, ENGINE_OUTPUT, 'utf8')
  const issue = applySubtitleLayoutToOutput(file, CUES, layout)
  return { issue, text: fs.readFileSync(file, 'utf8') }
}

test('译文在上：重写为译文行在前，且 CRLF', () => {
  const { issue, text } = probe('译文在上')
  assert.equal(issue, null)
  assert.match(text, /1\r\n00:00:01,000 --> 00:00:02,000\r\n你好，世界\r\nHello world\r\n/)
  assert.match(text, /2\r\n00:00:03,400 --> 00:00:04,500\r\nOnly original\r\n/)
})

test('仅译文：只留译文，未译出条目回落原文', () => {
  const { text } = probe('仅译文')
  assert.ok(text.includes('你好，世界'))
  assert.ok(!text.includes('Hello world'))
  assert.ok(text.includes('Only original'))
})

test('仅原文：不写译文', () => {
  const { text } = probe('仅原文')
  assert.ok(text.includes('Hello world'))
  assert.ok(!text.includes('你好，世界'))
})

test('原文在上：与引擎原稿一致，不重写文件', () => {
  const file = path.join(tmp, 'probe-original.srt')
  fs.writeFileSync(file, 'ENGINE RAW', 'utf8')
  assert.equal(applySubtitleLayoutToOutput(file, CUES, '原文在上'), null)
  assert.equal(fs.readFileSync(file, 'utf8'), 'ENGINE RAW')
})

test('JSON 输出：原文/译文分字段存放，排布不适用，不报原因', () => {
  const file = path.join(tmp, 'probe.json')
  fs.writeFileSync(file, '{"1": {}}', 'utf8')
  assert.equal(applySubtitleLayoutToOutput(file, CUES, '译文在上'), null)
  assert.equal(fs.readFileSync(file, 'utf8'), '{"1": {}}')
})

test('非 .srt 输出：跳过并给出原因', () => {
  const file = path.join(tmp, 'probe.ass')
  fs.writeFileSync(file, 'ASS RAW', 'utf8')
  const issue = applySubtitleLayoutToOutput(file, CUES, '译文在上')
  assert.ok(issue && issue.includes('.ass'))
  assert.equal(fs.readFileSync(file, 'utf8'), 'ASS RAW')
})

test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})
