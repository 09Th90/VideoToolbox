
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibMemoryStore,
  CalibRunMemory,
  cueAnchor,
  cueKey,
  parseTiming,
  stableSubtitleId,
  textHash
} from '../../packages/calib/src/memory/index'

const SOURCE_A = 'a'.repeat(64)
const SOURCE_B = 'b'.repeat(64) // 一校产物：新 subtitleId，同 lineage
const LINEAGE = 'lineage-0001'
const TIMING = ['00:00:01,000 --> 00:00:02,000', '00:00:02,000 --> 00:00:03,000']

function seedRun(
  store: CalibMemoryStore,
  sourceSha256: string,
  runId: string,
  texts: string[],
  parentRunId?: string
) {
  const run = new CalibRunMemory(store, { sourceSha256, mode: 'pgr', runId, parentRunId, lineageId: LINEAGE })
  run.begin()
  run.recordSourceCues(texts.map((text, i) => ({ cueIndex: i + 1, timing: TIMING[i], text })))
  const binding = run.recordChunk({
    chunkId: `${runId}-chunk-1`,
    textHash: textHash(texts.join('\n')),
    startIndex: 1,
    endIndex: texts.length,
    cues: texts.map((text, i) => ({ cueIndex: i + 1, text, timing: TIMING[i] }))
  })
  return { run, binding }
}

test('parseTiming：合法拆分，非法返回 undefined', () => {
  assert.deepEqual(parseTiming('00:00:01,000 --> 00:00:02,000'), { start: '00:00:01,000', end: '00:00:02,000' })
  assert.equal(parseTiming('bad'), undefined)
  assert.equal(parseTiming(' --> '), undefined)
})

test('cueAnchor 跨文本稳定；旧 cueKey 随文本失效（双键语义）', () => {
  const anchor = cueAnchor(LINEAGE, 1, '00:00:01,000', '00:00:02,000')
  assert.equal(anchor, cueAnchor(LINEAGE, 1, '00:00:01,000', '00:00:02,000'))
  const keyOld = cueKey('sub', 1, '原文')
  const keyNew = cueKey('sub', 1, '一校定稿')
  assert.notEqual(keyOld, keyNew)
})

test('跨轮防回退：二校 subtitleId 已变，仍按 cueAnchor 命中一校定稿', () => {
  const store = new CalibMemoryStore()
  const first = seedRun(store, SOURCE_A, 'run-1', ['原文一', '原文二'])
  first.run.recordCommit({
    chunkId: 'run-1-chunk-1',
    textHash: first.binding.textHash,
    changes: [{ cueIndex: 1, text: '一校定稿' }]
  })
  assert.notEqual(stableSubtitleId(SOURCE_A, 'pgr'), stableSubtitleId(SOURCE_B, 'pgr'))

  // 二校：源 = 一校产物（文本已变），同谱系、parentRunId 指向一校
  const second = seedRun(store, SOURCE_B, 'run-2', ['一校定稿', '原文二'], 'run-1')
  const anchor = second.binding.cueAnchors?.[1]
  assert.ok(anchor)
  assert.equal(anchor, cueAnchor(LINEAGE, 1, '00:00:01,000', '00:00:02,000'))

  // 旧 cueKey 路径命中不了（文本哈希断裂）——证明锚路径的必要性
  const legacyKey = cueKey(second.run.identity.subtitleId, 1, '一校定稿')
  assert.equal(second.run.previousChanges([legacyKey]).length, 0)

  const byAnchor = second.run.previousChangesByAnchor([anchor])
  assert.equal(byAnchor.length, 1)
  assert.equal(byAnchor[0].text, '一校定稿')
  assert.equal(byAnchor[0].runId, 'run-1')

  const filtered = second.run.filterPreviousChanges([
    { cueAnchor: anchor, text: '试图回退成原文' },
    { cueAnchor: anchor, text: '一校定稿' },
    { cueAnchor: second.binding.cueAnchors?.[2], text: '二校新改' }
  ])
  assert.equal(filtered.rejected.length, 1)
  assert.equal(filtered.rejected[0].reason, 'PREV_CHANGE_CONFLICT')
  assert.equal(filtered.rejected[0].cueIndex, 1)
  assert.equal(filtered.rejected[0].expectedText, '一校定稿')
  assert.equal(filtered.allowed.length, 2)
})

test('旧尝试的记忆文本与当前基线不一致时视为过期，不再触发 PREV_CHANGE_CONFLICT', () => {
  const store = new CalibMemoryStore()
  const first = seedRun(store, SOURCE_A, 'run-1', ['原文一', '原文二'])
  first.run.recordCommit({
    chunkId: 'run-1-chunk-1',
    textHash: first.binding.textHash,
    changes: [{ cueIndex: 1, text: '一校定稿' }]
  })
  const second = seedRun(store, SOURCE_B, 'run-2', ['当前基线', '原文二'], 'run-1')
  const anchor = second.binding.cueAnchors?.[1]
  assert.ok(anchor)
  const stale = second.run.filterPreviousChanges(
    [{ cueIndex: 1, cueAnchor: anchor, text: '二校正常修正' }],
    new Map([[1, '当前基线']])
  )
  assert.equal(stale.rejected.length, 0)
  assert.equal(stale.allowed.length, 1)
  const authoritative = second.run.filterPreviousChanges(
    [{ cueIndex: 1, cueAnchor: anchor, text: '二校正常修正' }],
    new Map([[1, '一校定稿']])
  )
  assert.equal(authoritative.rejected.length, 1)
  assert.equal(authoritative.rejected[0].cueIndex, 1)
})

test('无 lineageId 的旧记忆：锚查询为空，旧 cueKey 语义不变；落盘重载兼容', () => {
  const store = new CalibMemoryStore()
  const run = new CalibRunMemory(store, { sourceSha256: SOURCE_A, mode: 'pgr', runId: 'legacy-run' })
  run.begin()
  run.recordSourceCues([{ cueIndex: 1, timing: TIMING[0], text: '原文' }])
  const binding = run.recordChunk({
    chunkId: 'c1',
    textHash: textHash('原文'),
    startIndex: 1,
    endIndex: 1,
    cues: [{ cueIndex: 1, text: '原文', timing: TIMING[0] }]
  })
  assert.equal(binding.cueAnchors, undefined)
  assert.deepEqual(run.previousChangesByAnchor(), [])
  run.recordCommit({ chunkId: 'c1', textHash: binding.textHash, changes: [{ cueIndex: 1, text: '改后' }] })

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-anchor-'))
  try {
    const file = path.join(dir, 'memory.jsonl')
    store.save(file)
    const loaded = new CalibMemoryStore()
    loaded.load(file)
    const reloaded = new CalibRunMemory(loaded, { sourceSha256: SOURCE_A, mode: 'pgr', runId: 'legacy-run' })
    assert.equal(reloaded.runDigest(), run.runDigest())
    assert.equal(reloaded.previousChanges().length, 0) // 同 run 不算历史
    const other = new CalibRunMemory(loaded, { sourceSha256: SOURCE_A, mode: 'pgr', runId: 'legacy-run-2', parentRunId: 'legacy-run' })
    const key = cueKey(other.identity.subtitleId, 1, '原文')
    assert.equal(other.previousChanges([key])[0]?.text, '改后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('contextPackage：有 lineage 时 previousChanges 走锚路径', () => {
  const store = new CalibMemoryStore()
  const first = seedRun(store, SOURCE_A, 'run-1', ['原文一', '原文二'])
  first.run.recordCommit({
    chunkId: 'run-1-chunk-1',
    textHash: first.binding.textHash,
    changes: [{ cueIndex: 2, text: '一校定稿二' }]
  })
  const second = seedRun(store, SOURCE_B, 'run-2', ['原文一', '一校定稿二'], 'run-1')
  const context = second.run.contextPackage()
  assert.equal(context.lineageId, LINEAGE)
  assert.equal(context.previousChanges.length, 1)
  assert.equal(context.previousChanges[0].text, '一校定稿二')
  assert.ok(context.previousChanges[0].cueAnchor)
})