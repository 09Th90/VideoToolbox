// @version 4.22.5

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chapterPlaceholder,
  deterministicMeta,
  deterministicSegments10,
  mergeChapterSegments,
  parseChapterOutput,
  parseSrtCues,
  sampleSegmentCues,
  validateSegments10
} from '@vt/calib-rounds'

const srt = '﻿1\r\n00:00:01,000 --> 00:00:02,000\r\nen one\r\n中文一\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nen two\r\n中文二\r\n'

test('summary：SRT 只读解析（BOM/CRLF）', () => {
  const cues = parseSrtCues(srt)
  assert.equal(cues.length, 2)
  assert.equal(cues[0].cueIndex, 0)
  assert.deepEqual(cues[1].lines, ['en two', '中文二'])
})

test('summary：章节归并 8–20 段且连续覆盖', () => {
  const few = mergeChapterSegments([{ cueIndex: 50, boundarySignal: '长时间静默', labelDraft: 'x' }], 200)
  assert.ok(few.length >= 8 && few.length <= 20)
  assert.equal(few[0].startCue, 0)
  assert.equal(few[few.length - 1].endCue, 200)
  for (let i = 1; i < few.length; i += 1) assert.equal(few[i].startCue, few[i - 1].endCue)
  assert.ok(few.some((segment) => segment.boundarySignal === '长时间静默'))

  const many = mergeChapterSegments(
    Array.from({ length: 60 }, (_, i) => ({ cueIndex: i * 3 + 1, boundarySignal: '说话人切换', labelDraft: '' })),
    200
  )
  assert.ok(many.length <= 20)
  assert.equal(many[many.length - 1].endCue, 200)
})

test('summary：段内采样确定性 + 占位降级', () => {
  const cues = Array.from({ length: 100 }, (_, i) => ({
    cueIndex: i,
    timing: '00:00:01,000 --> 00:00:02,000',
    lines: [`en ${i}`, i === 42 ? '终结技名场面' : `叙述${i}`]
  }))
  const segment = { startCue: 0, endCue: 100, boundarySignal: '片头', labelDraft: '' }
  const a = sampleSegmentCues(cues, segment, 2400, ['终结技'])
  const b = sampleSegmentCues(cues, segment, 2400, ['终结技'])
  assert.deepEqual(a, b)
  assert.ok(a.some((cue) => cue.cueIndex === 42))
  assert.ok(a.some((cue) => cue.cueIndex === 0))
  assert.ok(a.some((cue) => cue.cueIndex === 99))
  const placeholder = chapterPlaceholder(cues, segment, 0)
  assert.equal(placeholder.degraded, true)
  assert.equal(placeholder.boundary_confidence, 0)
  assert.ok(placeholder.chapter_digest.length > 0)
})

test('summary：map 产出校验与 segments10 连续覆盖', () => {
  const segment = { startCue: 0, endCue: 100, boundarySignal: '片头', labelDraft: '' }
  assert.equal(parseChapterOutput('不是 JSON', segment), undefined)
  assert.equal(parseChapterOutput('{"chapter_title":"","chapter_digest":"x"}', segment), undefined)
  const ok = parseChapterOutput('{"chapter_title":"开场","chapter_digest":"内容","key_terms":["终结技"],"boundary_confidence":0.9}', segment)
  assert.ok(ok)
  assert.equal(ok.chapter_title, '开场')
  assert.equal(ok.boundary_confidence, 0.9)

  const good = Array.from({ length: 10 }, (_, i) => ({ startCue: i * 10, endCue: i * 10 + 10, label: `段${i + 1}` }))
  assert.ok(validateSegments10(good, 100))
  assert.equal(validateSegments10(good.slice(0, 9), 100), undefined)
  const gap = good.map((item, i) => (i === 5 ? { ...item, startCue: 51 } : item))
  assert.equal(validateSegments10(gap, 100), undefined)
  const fallback = deterministicSegments10(100, [{ chapter_title: '开场', chapter_digest: '', key_terms: [], boundary_confidence: 1 }], [segment])
  assert.equal(fallback.length, 10)
  assert.equal(fallback[9].endCue, 100)
})

test('summary：确定性兜底 tags 只取字幕真实出现词（防幻觉）', () => {
  const cues = parseSrtCues(srt)
  const meta = deterministicMeta(
    cues,
    [{ chapter_title: '开场', chapter_digest: '摘要', key_terms: [], boundary_confidence: 1 }],
    [
      { wrong: '终极技能', canonical: '终结技' },
      { wrong: 'x', canonical: '中文一' }
    ]
  )
  assert.deepEqual(meta.tags, ['中文一'])
  assert.equal(meta.title, '开场')
  assert.ok(meta.synopsis.includes('摘要'))
})