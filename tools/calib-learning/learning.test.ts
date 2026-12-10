// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  acquireDreamLock,
  confidenceScore,
  consolidate,
  diffSegment,
  mergeCandidates,
  sedimentTerms,
  selectPromotable,
  type KbCandidate
} from '@vt/calib-learning'

/**
 * v3 W8.1 门禁：学习闭环纯确定性单元（沉淀游标/判据、promote 置信闸、dream 节流/聚类/衰减/锁）。
 * 铁律：候选只产出、不自动入库；promote 必须显式且过 0.85 闸。
 */

function candidate(over: Partial<KbCandidate> = {}): KbCandidate {
  return {
    term: '帕弥什',
    official: '战双帕弥什',
    mode: 'pgr',
    cue: 3,
    confidence: 'high',
    evidence: '战双帕弥什',
    source: 'sediment',
    count: 1,
    ...over
  }
}

test('W8.1 diffSegment：最小改动段、纯插入退回首缀后整段、相同返回 null', () => {
  assert.deepEqual(diffSegment('我喜欢帕弥什', '我喜欢战双帕弥什'), { oldSeg: '帕弥什', newSeg: '战双帕弥什' })
  assert.deepEqual(diffSegment('露西亚深红', '露西亚深红之渊'), { oldSeg: '露西亚深红', newSeg: '露西亚深红之渊' })
  assert.equal(diffSegment('同一行', '同一行'), null)
  assert.equal(diffSegment('帕弥什', '帕弥'), null)
  const seg = diffSegment('终结技是露西亚', '终结技是露西亚·深红之渊')
  assert.ok(seg && seg.newSeg.includes('深红之渊'))
})

test('W8.1 sediment：游标只处理新 cue、canonical 必须 literally 命中、批内计数合并', () => {
  const sourceCues = [
    { cueIndex: 1, text: '帕弥什病毒扩散' },
    { cueIndex: 2, text: '帕弥什病毒扩散' },
    { cueIndex: 3, text: '随便一句没有官方名' }
  ]
  const commits = [
    { cueIndex: 1, text: '战双帕弥什病毒扩散' },
    { cueIndex: 2, text: '战双帕弥什病毒扩散' },
    { cueIndex: 3, text: '随便一句没有官方名改动' }
  ]
  const first = sedimentTerms({ mode: 'pgr', sourceCues, commits, canonicals: ['战双帕弥什'], cursor: -1 })
  assert.equal(first.nextCursor, 3)
  assert.ok(first.candidates.length >= 1)
  const merged = first.candidates.find((c) => c.term === '帕弥什病毒扩散')
  assert.ok(merged, JSON.stringify(first.candidates))
  assert.equal(merged!.count, 2)
  assert.ok(first.candidates.every((c) => c.confidence === 'high' && c.source === 'sediment'))
  // 游标推进后重复轮尾不重复产候选
  const second = sedimentTerms({ mode: 'pgr', sourceCues, commits, canonicals: ['战双帕弥什'], cursor: first.nextCursor })
  assert.equal(second.candidates.length, 0)
  assert.equal(second.processed, 0)
  // canonical 不命中 → 不产候选（防幻觉）
  const noHit = sedimentTerms({ mode: 'pgr', sourceCues, commits, canonicals: ['完全不相关'], cursor: -1 })
  assert.equal(noHit.candidates.length, 0)
})

test('W8.1 mergeCandidates：跨轮计数累加、置信取高', () => {
  const merged = mergeCandidates([candidate({ count: 2, confidence: 'medium' })], [candidate({ count: 3 })])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].count, 5)
  assert.equal(merged[0].confidence, 'high')
  assert.equal(confidenceScore(merged[0]), 0.9)
  assert.equal(confidenceScore(candidate({ confidence: 'medium' })), 0.6)
})

test('W8.1 selectPromotable：0.85 闸（high 过 / medium 拒）、去重、空词拒', () => {
  const entries = selectPromotable([
    candidate(),
    candidate({ confidence: 'medium', term: '中置信错形' }),
    candidate({ term: '重复官方', official: '战双帕弥什' }),
    candidate({ term: '', official: '战双帕弥什' }),
    candidate({ term: '自映射', official: '自映射' })
  ])
  assert.equal(entries.length, 1)
  assert.equal(entries[0].term, '帕弥什')
  assert.equal(entries[0].confidence, 0.9)
  const lowered = selectPromotable([candidate({ confidence: 'medium' })], 0.5)
  assert.equal(lowered.length, 1)
  assert.equal(selectPromotable([candidate({ confidence: 'medium' })]).length, 0)
})

test('W8.1 dream：节流、拒绝聚类、案例合并、衰减下限与增强上限', () => {
  const now = 1_000_000_000_000
  const throttled = consolidate({ cases: [], rejections: [], now, lastDreamAt: now - 1000, minIntervalMs: 60_000, decayAfterMs: 1000 })
  assert.deepEqual(throttled, { ran: false, reason: 'throttled' })
  const result = consolidate({
    cases: [
      { key: 'a', reason: 'term', confidence: 0.5, hits: 1, lastSeen: now },
      { key: 'a', reason: 'term', confidence: 0.7, hits: 2, lastSeen: now },
      { key: 'old', reason: 'term', confidence: 0.5, hits: 1, lastSeen: now - 10_000 },
      { key: 'cap', reason: 'term', confidence: 0.98, hits: 4, lastSeen: now }
    ],
    rejections: [{ reason: '证据不足', count: 3 }, { reason: '证据不足' }, { reason: '时间轴改动', count: 1 }],
    now,
    lastDreamAt: now - 120_000,
    minIntervalMs: 60_000,
    decayAfterMs: 5_000
  })
  assert.equal(result.ran, true)
  if (!result.ran) return
  assert.deepEqual(result.clusters[0], { reason: '证据不足', count: 4 })
  assert.deepEqual(result.merged, ['a'])
  const a = result.cases.find((c) => c.key === 'a')!
  assert.equal(a.hits, 3)
  assert.ok(a.confidence >= 0.7)
  const old = result.cases.find((c) => c.key === 'old')!
  assert.ok(result.decayed.includes('old'))
  assert.ok(old.confidence <= 0.5 * 0.9 + 1e-9)
  const cap = result.cases.find((c) => c.key === 'cap')!
  assert.ok(cap.confidence <= 0.99)
  // 衰减下限 0.1
  const floor = consolidate({
    cases: [{ key: 'f', reason: 't', confidence: 0.1, hits: 1, lastSeen: now - 10_000 }],
    rejections: [],
    now,
    lastDreamAt: 0,
    minIntervalMs: 1,
    decayAfterMs: 1
  })
  assert.equal(floor.ran, true)
  if (floor.ran) assert.equal(floor.cases[0].confidence, 0.1)
})

test('W8.1 acquireDreamLock：目录原子锁互斥，释放后可再获取', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-dream-lock-'))
  const lockPath = path.join(temp, '.dream-lock')
  try {
    const release = acquireDreamLock(lockPath)
    assert.ok(release)
    assert.equal(acquireDreamLock(lockPath), null)
    release!()
    const again = acquireDreamLock(lockPath)
    assert.ok(again)
    again!()
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})