// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibMemoryStore,
  CalibRunMemory,
  MemoryScopeError,
  ReviewGate,
  StaleContextError,
  UnknownChunkError,
  cueKey,
  stableSubtitleId,
  textHash,
  type CalibReviewer,
  type ReviewInput
} from '../../packages/calib-memory/src/index'

const SOURCE_A = 'a'.repeat(64)
const SOURCE_B = 'b'.repeat(64)

function memory(store: CalibMemoryStore, sourceSha256: string, runId: string, mode = 'test', parentRunId?: string) {
  return new CalibRunMemory(store, { sourceSha256, mode, runId, parentRunId })
}

function seedChunk(run: CalibRunMemory, chunkId = 'chunk-001', texts = ['原文一', '原文二']) {
  const cues = texts.map((text, index) => ({ cueIndex: index + 1, text }))
  const subtitleId = run.identity.subtitleId
  run.recordSourceCues(cues.map((cue) => ({ ...cue, timing: `00:00:0${cue.cueIndex},000 --> 00:00:0${cue.cueIndex},500` })))
  return run.recordChunk({
    chunkId,
    textHash: textHash(texts.join('\n')),
    startIndex: 1,
    endIndex: texts.length,
    cues
  })
}

test('身份键：subtitle_id/cue_key/text_hash 稳定且文本变化即失效', () => {
  assert.equal(stableSubtitleId(SOURCE_A, 'pgr'), stableSubtitleId(SOURCE_A, 'pgr'))
  assert.notEqual(stableSubtitleId(SOURCE_A, 'pgr'), stableSubtitleId(SOURCE_A, 'zho'))
  assert.equal(cueKey('sub', 1, 'hello'), cueKey('sub', 1, 'hello'))
  assert.notEqual(cueKey('sub', 1, 'hello'), cueKey('sub', 1, 'hello!'))
  assert.equal(textHash('hello'), textHash('hello'))
})

test('L0–L4 读写：ContextPackage 可重建，落盘后 digest 不变', () => {
  const store = new CalibMemoryStore()
  const run = memory(store, SOURCE_A, 'run-1')
  run.begin()
  const binding = seedChunk(run)
  run.recordProposal('chunk-001', 0, [{ cueIndex: 1, text: '原文一（改）' }])
  assert.equal(run.recordCommit({ chunkId: 'chunk-001', textHash: binding.textHash, changes: [{ cueIndex: 1, text: '原文一（改）' }] }), 1)
  store.write({
    key: 'L4:global:term:罗孚',
    layer: 'L4',
    subtitleId: run.identity.subtitleId,
    payload: { term: '罗孚', translation: 'Rover' }
  })

  const context = run.contextPackage()
  assert.equal(context.sourceCues.length, 2)
  assert.equal(context.chunks.length, 1)
  assert.equal(context.chunks[0].chunkId, 'chunk-001')
  assert.equal(store.layers().L0, 2)
  assert.equal(store.layers().L1, 1)
  assert.equal(store.layers().L2, 2)
  assert.equal(store.layers().L3, 1)
  assert.equal(store.layers().L4, 1)

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-memory-'))
  try {
    const file = path.join(temp, 'memory.jsonl')
    store.save(file)
    const loaded = new CalibMemoryStore()
    loaded.load(file)
    const reloaded = memory(loaded, SOURCE_A, 'run-1')
    assert.equal(reloaded.runDigest(), run.runDigest())
    assert.equal(reloaded.contextPackage().sourceCues.length, 2)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('prev_changes：第二轮不得回退已采纳文本', () => {
  const store = new CalibMemoryStore()
  const first = memory(store, SOURCE_A, 'run-1')
  first.begin()
  const binding = seedChunk(first)
  const key = binding.cueKeys[1]
  first.recordCommit({ chunkId: binding.chunkId, textHash: binding.textHash, changes: [{ cueIndex: 1, text: '第一轮定稿' }] })

  const second = memory(store, SOURCE_A, 'run-2', 'test', 'run-1')
  second.begin()
  const previous = second.previousChanges([key])
  assert.equal(previous.length, 1)
  assert.equal(previous[0].text, '第一轮定稿')

  const filtered = second.filterPreviousChanges([
    { cueKey: key, text: '想回退到原文' },
    { cueKey: key, text: '第一轮定稿' }
  ])
  assert.equal(filtered.allowed.length, 1)
  assert.equal(filtered.rejected.length, 1)
  assert.equal(filtered.rejected[0].reason, 'PREV_CHANGE_CONFLICT')
})

test('prev_changes：全新一轮校准不受历史定稿约束', () => {
  const store = new CalibMemoryStore()
  const first = memory(store, SOURCE_A, 'run-fresh-1')
  first.begin()
  const binding = seedChunk(first)
  const key = binding.cueKeys[1]
  first.recordCommit({ chunkId: binding.chunkId, textHash: binding.textHash, changes: [{ cueIndex: 1, text: '旧定稿' }] })

  const fresh = memory(store, SOURCE_A, 'run-fresh-2')
  fresh.begin()
  const filtered = fresh.filterPreviousChanges([{ cueKey: key, text: '新译法' }])
  assert.equal(filtered.allowed.length, 1)
  assert.equal(filtered.rejected.length, 0)
})

test('隔离：交错 A/B 零串扰，跨 run/旧 text_hash/旧 chunk_id 全部拒绝', () => {
  const store = new CalibMemoryStore()
  const a = memory(store, SOURCE_A, 'run-a')
  const b = memory(store, SOURCE_B, 'run-b')
  a.begin()
  b.begin()
  const bindingA = seedChunk(a, 'chunk-001', ['A 原文'])
  const bindingB = seedChunk(b, 'chunk-001', ['B 原文'])
  a.recordCommit({ chunkId: 'chunk-001', textHash: bindingA.textHash, changes: [{ cueIndex: 1, text: 'A 定稿' }] })
  b.recordCommit({ chunkId: 'chunk-001', textHash: bindingB.textHash, changes: [{ cueIndex: 1, text: 'B 定稿' }] })

  const aCommits = store.query({ layer: 'L3', subtitleId: a.identity.subtitleId })
  const bCommits = store.query({ layer: 'L3', subtitleId: b.identity.subtitleId })
  assert.equal(aCommits.length, 1)
  assert.equal(bCommits.length, 1)
  assert.equal((aCommits[0].payload as { text: string }).text, 'A 定稿')
  assert.equal((bCommits[0].payload as { text: string }).text, 'B 定稿')

  assert.throws(
    () => a.assertCommit({ subtitleId: b.identity.subtitleId, runId: b.identity.runId, chunkId: 'chunk-001', textHash: bindingB.textHash }),
    MemoryScopeError
  )
  assert.throws(
    () => a.assertCommit({ ...a.identity, chunkId: 'chunk-001', textHash: 'deadbeef' }),
    StaleContextError
  )
  assert.throws(
    () => a.assertCommit({ ...a.identity, chunkId: 'chunk-999', textHash: bindingA.textHash }),
    UnknownChunkError
  )

  const second = memory(store, SOURCE_A, 'run-a2', 'test', 'run-a')
  second.begin()
  assert.throws(
    () => second.assertCommit({ ...second.identity, chunkId: 'chunk-001', textHash: bindingA.textHash }),
    UnknownChunkError
  )
  const fresh = seedChunk(second, 'chunk-001', ['A 原文（新版）'])
  assert.throws(
    () => second.assertCommit({ ...second.identity, chunkId: 'chunk-001', textHash: bindingA.textHash }),
    StaleContextError
  )
  assert.doesNotThrow(() =>
    second.assertCommit({ ...second.identity, chunkId: 'chunk-001', textHash: fresh.textHash })
  )
})

test('reviewer/arbiter：异常降级不阻断，分歧才启用 arbiter', async () => {
  const input: ReviewInput = {
    subtitleId: 'sub',
    runId: 'run',
    chunkId: 'chunk-001',
    mode: 'test',
    sourceCues: [{ cueIndex: 1, lines: ['原文'] }],
    proposedChanges: [{ cueIndex: 1, text: '改文' }]
  }
  const accept: CalibReviewer = { review: async () => ({ decision: 'accept', reasons: [] }) }
  assert.equal((await new ReviewGate(accept).evaluate(input)).decision, 'accept')

  const reject: CalibReviewer = { review: async () => ({ decision: 'reject', reasons: ['术语不符'] }) }
  const rejected = await new ReviewGate(reject).evaluate(input)
  assert.equal(rejected.decision, 'reject')
  assert.equal(rejected.degraded, false)

  const broken: CalibReviewer = {
    review: async () => {
      throw new Error('模型超时')
    }
  }
  const degraded = await new ReviewGate(broken).evaluate(input)
  assert.equal(degraded.decision, 'accept')
  assert.equal(degraded.degraded, true)

  const diverge: CalibReviewer = { review: async () => ({ decision: 'diverge', reasons: ['两种译法'] }) }
  let arbiterCalls = 0
  const arbitrated = await new ReviewGate(diverge, {
    arbitrate: async () => {
      arbiterCalls += 1
      return { decision: 'accept', reasons: ['采用 A'] }
    }
  }).evaluate(input)
  assert.equal(arbitrated.decision, 'accept')
  assert.equal(arbitrated.arbiterUsed, true)
  assert.equal(arbiterCalls, 1)

  const noArbiter = await new ReviewGate(diverge).evaluate(input)
  assert.equal(noArbiter.degraded, true)
  assert.equal(noArbiter.arbiterUsed, false)
})
