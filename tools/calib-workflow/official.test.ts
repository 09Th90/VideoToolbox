// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { officialForChunk, parseOfficialSrt } from '../../packages/calib-workflow/src/official'

test('官方中文：解析 CRLF/BOM，按序号优先对齐', () => {
  const text = '\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\n官方第一条\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n官方第二条\r\n'
  const parsed = parseOfficialSrt(text)
  assert.equal(parsed.length, 2)
  assert.deepEqual(parsed[1].lines, ['官方第二条'])
  const matched = officialForChunk(
    { path: 'official.srt', cues: parsed, unmatched: 0 },
    [
      { cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000' },
      { cueIndex: 1, timing: '00:00:03,000 --> 00:00:04,000' }
    ]
  )
  assert.deepEqual(matched, [
    { cueIndex: 0, text: '官方第一条' },
    { cueIndex: 1, text: '官方第二条' }
  ])
})

test('官方中文：序号对不上时按时间重叠 ≥80% 对齐，不足不注入', () => {
  const reference = {
    path: 'official.srt',
    cues: [{ cueIndex: 99, startMs: 1000, endMs: 3000, lines: ['时间对齐'] }],
    unmatched: 0
  }
  assert.deepEqual(
    officialForChunk(reference, [{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,900' }]),
    [{ cueIndex: 0, text: '时间对齐' }]
  )
  assert.deepEqual(
    officialForChunk(reference, [{ cueIndex: 0, timing: '00:00:08,000 --> 00:00:09,000' }]),
    []
  )
})
