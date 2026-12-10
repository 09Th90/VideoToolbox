// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clusterReasons, runAb, runEval, writeRuleCandidates } from './harness'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const FIXTURES = ['mode_pgr.srt', 'fixture_fixen.srt', 'mode_zho.srt'].map((name) => path.join(ROOT, 'tools', 'fixtures', name))

test('P7 评测 harness：首轮有采纳/拒绝，次轮返修指标归零，输出 hash 可复现', async () => {
  const report = await runEval(FIXTURES, { mode: 'eval-test' })
  assert.equal(report.sources, 3)
  assert.equal(report.totalCues, 251 + 30 + 3)
  assert.ok(report.accepted > 0)
  assert.ok(report.rejected > 0)
  assert.equal(report.acceptedSecond, 0)
  assert.equal(report.rejectedSecond, 0)
  assert.ok(report.rejected > report.rejectedSecond)
  assert.ok(report.samples.every((sample) => /^[a-f0-9]{64}$/.test(sample.outputHash)))
  const clusters = clusterReasons(report.samples.flatMap((sample) => sample.errors))
  assert.ok(clusters.some((cluster) => cluster.reason === 'ENGLISH_LINE_LOCKED'))
})

test('P7 规则候选只进入人工审核队列，不自动生效', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-eval-rules-'))
  try {
    const report = await runEval([FIXTURES[0]], { mode: 'eval-rules' })
    const output = path.join(temp, 'rules.json')
    writeRuleCandidates(report, output)
    const payload = JSON.parse(fs.readFileSync(output, 'utf8'))
    assert.ok(payload.candidates.length > 0)
    assert.equal(payload.candidates.every((candidate: any) => candidate.status === 'pending-human-review'), true)
    assert.equal(payload.candidates.every((candidate: any) => /不得自动生效/.test(candidate.action)), true)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('P7 A/B mock：两套策略可比较，明确标记无真实 LLM', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-eval-ab-'))
  try {
    const ab = (await runAb(FIXTURES.slice(0, 2), temp)) as any
    assert.equal(ab.provider, 'mock')
    assert.match(ab.note, /无真实 LLM key/)
    assert.equal(ab.variants.length, 2)
    assert.deepEqual(ab.variants.map((variant: any) => variant.id), ['A-accept-reject', 'B-marker'])
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
