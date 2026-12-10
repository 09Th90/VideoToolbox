// @version 4.22.5

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ContextBuilder, SpillStore, blockBudget, type ContextPart } from '@vt/calib-context'
import { emptyDigest, updateDigest } from '@vt/calib-memory'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-context-'))
const zh = (n: number): string => '中文叙述句子用于估算token体积'.repeat(n)

test('context：预算公式 min(W*0.6, W-O-B)', () => {
  assert.equal(blockBudget({ windowTokens: 10_000 }), 6000)
  assert.equal(blockBudget({ windowTokens: 4000 }), 928)
  assert.equal(blockBudget({ windowTokens: 8000, outputReserve: 500, safetyMargin: 200 }), 4800)
})

test('context：组装顺序与裁剪顺序（社区证据→低相关规则→spill→microcompact→二分）', () => {
  const spill = new SpillStore(tmp)
  const builder = new ContextBuilder({ windowTokens: 3000, outputReserve: 200, safetyMargin: 100, spill, maxInlineTokens: 300 })
  const parts: ContextPart[] = [
    { kind: 'evidence', relevance: 0.9, text: `高相关证据 ${zh(10)}` },
    { kind: 'chunk-cues', text: `本块cue ${zh(30)}` },
    { kind: 'evidence', relevance: 0.2, text: `社区证据 ${zh(60)}` },
    { kind: 'system', text: 'system 铁律' },
    { kind: 'hot-rules', relevance: 0.3, text: `低相关规则 ${zh(50)}` }
  ]
  const result = builder.assemble(parts)
  assert.ok(result.text.indexOf('system 铁律') < result.text.indexOf('本块cue'))
  assert.ok(result.text.indexOf('本块cue') < result.text.indexOf('高相关证据'))
  assert.deepEqual(result.trimmed, ['evidence:community'])
  assert.equal(result.needsBisect, false)
  assert.ok(result.tokens <= result.budget)

  // 低相关规则裁剪。
  const onlyRules = builder.assemble([
    { kind: 'chunk-cues', text: `本块cue ${zh(90)}` },
    { kind: 'hot-rules', relevance: 0.3, text: `低相关规则 ${zh(50)}` }
  ])
  assert.deepEqual(onlyRules.trimmed, ['rules:low-relevance'])

  // 大证据 spill：预览 + 取回。
  const big = `超大工具结果 ${zh(60)}`
  const spilled = builder.assemble([
    { kind: 'chunk-cues', text: `本块cue ${zh(28)}` },
    { kind: 'evidence', relevance: 0.9, text: big, spillRef: { tool: 'web_search', argsHash: 'abc123' } }
  ])
  assert.equal(spilled.spilled.length, 1)
  assert.ok(spilled.text.includes('完整结果已 spill'))
  assert.equal(spill.get(spilled.spilled[0].artifactPath), big)
  assert.throws(() => spill.get(path.join(tmp, '..', 'evil.txt')))

  // microcompact：digest 保真 + 铁律提醒重注入。
  let digest = emptyDigest(1)
  digest = updateDigest(digest, {
    chunkId: 'c0',
    cues: [{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['en', '终极技能一句'] }],
    accepted: [{ cueIndex: 0, text: 'en\n终结技一句' }],
    rejected: [],
    glossary: ['终极技能 → 终结技']
  })
  digest.chapterCandidates = Array.from({ length: 200 }, (_, i) => ({ cueIndex: i, boundarySignal: '静默', labelDraft: '很长草稿'.repeat(6) }))
  const compacted = builder.assemble(
    [
      { kind: 'chunk-cues', text: `本块cue ${zh(28)}` },
      { kind: 'digest', text: JSON.stringify(digest) }
    ],
    digest
  )
  assert.ok(compacted.trimmed.includes('digest:microcompact'))
  assert.ok(compacted.text.includes('终极技能'))
  assert.ok(compacted.text.includes('终结技'))
  assert.equal(compacted.reminders.length, 4)
  assert.ok(compacted.text.includes('只改中文行'))

  // 裁剪穷尽 ⇒ 二分块信号，不静默截断。
  const bisect = builder.assemble([{ kind: 'chunk-cues', text: `本块cue ${zh(140)}` }])
  assert.equal(bisect.needsBisect, true)
  assert.ok(bisect.trimmed.includes('chunk:bisect-required'))
})

test('context：spill TTL 复用与重复调用 guard', () => {
  const spill = new SpillStore(tmp, 60_000)
  const content = `结果 ${zh(50)}`
  const first = spill.put('kb_lookup', 'h1', content)
  const second = spill.put('kb_lookup', 'h1', content)
  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(second.artifactPath, first.artifactPath)
  assert.equal(spill.reuse('kb_lookup', 'h1'), content)
  assert.equal(spill.reuse('kb_lookup', 'other'), undefined)
})