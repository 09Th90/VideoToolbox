// @version 4.22.5

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CalibMemoryStore,
  CalibRunMemory,
  chapterSignals,
  digestReminders,
  emptyDigest,
  handoffDigest,
  microcompact,
  updateDigest
} from '@vt/calib-memory'

const cues = [
  { cueIndex: 0, timing: '00:00:01,000 --> 00:00:03,000', lines: ['PGR reference', '这是终极技能释放瞬间'] },
  { cueIndex: 1, timing: '00:00:03,500 --> 00:00:05,000', lines: ['line two', '普通叙述一句'] },
  { cueIndex: 2, timing: '00:00:12,000 --> 00:00:14,000', lines: ['>> 主播', '换个话题聊聊'] }
]

test('digest：滚动更新 confirmed/unresolved/stats 与章节信号', () => {
  let digest = emptyDigest(3)
  digest = updateDigest(digest, {
    chunkId: 'c0',
    cues,
    accepted: [{ cueIndex: 0, text: 'PGR reference\n这是终结技释放瞬间' }],
    rejected: [{ cueIndex: 1, reason: 'TERM_GATE：无据替换' }],
    glossary: ['终极技能 → 终结技', 'PGR → 战双帕弥什'],
    cueAnchors: { 0: 'anchor-0' }
  })
  assert.deepEqual(digest.confirmedTerms, [
    { wrong: '终极技能', canonical: '终结技', tier: 'official', cueAnchor: 'anchor-0' }
  ])
  assert.equal(digest.unresolved.length, 1)
  assert.equal(digest.unresolved[0].lastSeenCue, 1)
  assert.deepEqual(digest.unresolved[0].rejectReasons, ['TERM_GATE：无据替换'])
  assert.equal(digest.stats.chunksDone, 1)
  assert.equal(digest.stats.accepted, 1)
  assert.equal(digest.stats.rejected, 1)
  // 章节信号：cue1→cue2 静默 7s > 4s。
  const signals = chapterSignals(cues)
  assert.ok(signals.some((s) => s.cueIndex === 2 && s.boundarySignal === '长时间静默'))
  assert.ok(digest.chapterCandidates.some((c) => c.cueIndex === 2))
  // 重复拒绝聚类计数。
  digest = updateDigest(digest, {
    chunkId: 'c1',
    cues,
    accepted: [],
    rejected: [{ cueIndex: 1, reason: 'TERM_GATE：另一条' }],
    glossary: []
  })
  assert.equal(digest.recurringErrors[0].count, 2)
  assert.equal(digest.unresolved[0].rejectReasons.length, 2)
})

test('digest：microcompact 只压叙述，confirmed/unresolved 保真', () => {
  let digest = emptyDigest(10)
  digest = updateDigest(digest, {
    chunkId: 'c0',
    cues,
    accepted: [{ cueIndex: 0, text: 'PGR reference\n这是终结技释放瞬间' }],
    rejected: [{ cueIndex: 1, reason: 'TERM_GATE：无据替换' }],
    glossary: ['终极技能 → 终结技']
  })
  digest.chapterCandidates = Array.from({ length: 300 }, (_, i) => ({
    cueIndex: i,
    boundarySignal: '长时间静默',
    labelDraft: '一段很长的章节草稿标题用于撑大叙述层体积'
  }))
  digest.styleNotes = Array.from({ length: 30 }, (_, i) => `风格注记 ${i}`)
  const compacted = microcompact(digest, 400)
  assert.deepEqual(compacted.confirmedTerms, digest.confirmedTerms)
  assert.deepEqual(compacted.unresolved, digest.unresolved)
  assert.ok(compacted.chapterCandidates.length <= 40)
  assert.ok(compacted.styleNotes.length <= 4)
  assert.equal(digestReminders().length, 4)
})

test('digest：跨轮交接 R2 保真表 / SUMMARY 章节图', () => {
  let digest = emptyDigest(2)
  digest = updateDigest(digest, {
    chunkId: 'c0',
    cues,
    accepted: [{ cueIndex: 0, text: 'PGR reference\n这是终结技释放瞬间' }],
    rejected: [{ cueIndex: 1, reason: 'TERM_GATE：无据替换' }],
    glossary: ['终极技能 → 终结技']
  })
  const r2 = handoffDigest(digest, 'R2')
  assert.deepEqual(r2.confirmedTerms, digest.confirmedTerms)
  assert.deepEqual(r2.unresolved, digest.unresolved)
  assert.equal(r2.chapterCandidates.length, 0)
  assert.equal(r2.stats.chunksDone, 0)
  const summary = handoffDigest(digest, 'SUMMARY')
  assert.equal(summary.unresolved.length, 0)
  assert.ok(summary.chapterCandidates.length >= 1)
})

test('digest：run-memory 落盘与跨 run 交接', () => {
  const store = new CalibMemoryStore()
  const run1 = new CalibRunMemory(store, { sourceSha256: 'a'.repeat(64), mode: 'pgr', runId: 'run-1', lineageId: 'lin-1' })
  run1.begin()
  let digest = emptyDigest(1)
  digest = updateDigest(digest, {
    chunkId: 'c0',
    cues,
    accepted: [{ cueIndex: 0, text: 'PGR reference\n这是终结技释放瞬间' }],
    rejected: [],
    glossary: ['终极技能 → 终结技']
  })
  run1.recordDigest(digest)
  assert.deepEqual(run1.semanticDigest().confirmedTerms, digest.confirmedTerms)
  const run2 = new CalibRunMemory(store, {
    sourceSha256: 'a'.repeat(64),
    mode: 'pgr',
    runId: 'run-2',
    parentRunId: 'run-1',
    lineageId: 'lin-1'
  })
  run2.begin()
  const handoff = run2.lineageDigest('R2')
  assert.ok(handoff)
  assert.deepEqual(handoff.confirmedTerms, digest.confirmedTerms)
  assert.equal(run2.contextPackage().semanticDigest.confirmedTerms.length, 0)
})