// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibWorkflow,
  type CalibProposer,
  type CalibToolPort,
  type ProposedChange,
  type ProposeInput
} from '../../packages/calib-workflow/src/index'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'fixture_bi.srt')

const CUES = [
  {
    cueIndex: 1,
    timing: '00:00:00,000 --> 00:00:01,000',
    lines: ['Hello.', '你好。']
  },
  {
    cueIndex: 2,
    timing: '00:00:01,000 --> 00:00:02,000',
    lines: ['A real game.', '一个真实的游戏。']
  }
]

function changed(input: ProposeInput, keepEnglish = true): ProposedChange[] {
  void input
  return [
    {
      cueIndex: 1,
      text: keepEnglish ? `Hello.\n你好呀。` : '你好呀。'
    }
  ]
}

class FakePort implements CalibToolPort {
  readonly calls: Array<{ name: string; args: Record<string, unknown> }> = []
  private readonly soft: boolean
  private revision = 0

  constructor(soft: boolean) {
    this.soft = soft
  }

  async start(): Promise<void> {}
  async close(): Promise<void> {}

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    this.calls.push({ name, args })
    if (name === 'calib_session_open') return { sessionId: 's1', cueCount: CUES.length } as T
    if (name === 'calib_plan') {
      return {
        sessionId: 's1',
        chunks: [{ chunkId: 'chunk-001', startIndex: 1, endIndex: 2, cueCount: 2 }],
        count: 1
      } as T
    }
    if (name === 'calib_chunk_context') {
      return {
        sessionId: 's1',
        chunkId: 'chunk-001',
        mode: 'test',
        cues: CUES,
        glossary: [],
        validationToken: 'token-1',
        engine: 'delegate'
      } as T
    }
    if (name === 'calib_validate_change') {
      const changes = (args.changes as unknown[] | undefined) ?? []
      if (changes.length === 0) {
        return { ok: true, errors: [], violations: [] } as T
      }
      const overrides = (args.acceptedOverrides as unknown[] | undefined)?.length ?? 0
      if (overrides > 0) {
        return { ok: true, errors: [], violations: [] } as T
      }
      if (this.soft) {
        return {
          ok: false,
          errors: ['cue 1 引擎校验拒绝：改坏了官方名（展示）'],
          violations: [
            {
              cueIndex: 1,
              code: 'canonical_lost',
              severity: 'soft',
              message: 'cue 1 引擎校验拒绝：改坏了官方名（展示）'
            }
          ]
        } as T
      }
      return {
        ok: false,
        errors: ['cue 1 行数变化：2 → 1'],
        violations: [
          {
            cueIndex: 1,
            code: 'line_count_changed',
            severity: 'hard',
            message: 'cue 1 行数变化：2 → 1'
          }
        ]
      } as T
    }
    if (name === 'calib_commit_chunk') {
      this.revision += 1
      const overrides = (args.acceptedOverrides as unknown[] | undefined)?.length ?? 0
      const changes = (args.changes as unknown[] | undefined) ?? []
      return {
        ok: true,
        sessionId: 's1',
        chunkId: 'chunk-001',
        committed: changes.length,
        revision: this.revision,
        overridden: overrides
      } as T
    }
    if (name === 'calib_finalize') {
      const outPath = path.join(String(args.outPath))
      const text = `1\n${CUES[0].timing}\nHello.\n你好呀。\n\n2\n${CUES[1].timing}\nA real game.\n一个真实的游戏。\n`
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, text, 'utf8')
      return {
        outputPath: outPath,
        sha256: createHash('sha256').update(text).digest('hex'),
        cueCount: 2,
        changedCues: 1
      } as T
    }
    if (name === 'calib_verify') {
      return { ok: true, errors: [], outputPath: String(args.outputPath), sha256: 'x' } as T
    }
    throw new Error(`unexpected tool ${name}`)
  }
}

class AdjudicatingProposer implements CalibProposer {
  adjudications = 0

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    return changed(input, true)
  }

  async adjudicate(): Promise<{
    decision: 'override'
    accepted: Array<{ cueIndex: number; code: string; justification: string; evidence: string }>
    justification: string
    evidence: string
  }> {
    this.adjudications += 1
    return {
      decision: 'override',
      accepted: [
        {
          cueIndex: 1,
          code: 'canonical_lost',
          justification: '“展示”在原句里就是 display 的名词化译法，不应按官方名词强制替换。',
          evidence: '源英文行：Hello.；中文原行：你好。'
        }
      ],
      justification: '语义等价，保留口语化译法。',
      evidence: 'Hello. → 你好呀。'
    }
  }
}

class NoAdjudicationProposer implements CalibProposer {
  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    return changed(input, false)
  }
}

class ReviseToOriginalProposer implements CalibProposer {
  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    return changed(input, true)
  }

  async adjudicate() {
    return {
      decision: 'revise' as const,
      changes: [{ cueIndex: 1, text: 'Hello.\n你好。' }],
      justification: '删掉官方常用词反而破坏句义，撤回该条改动。',
      evidence: '原句：Hello. / 你好。'
    }
  }
}

class ReviseThenOverrideProposer implements CalibProposer {
  calls = 0

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    return changed(input, true)
  }

  async adjudicate(input: Parameters<NonNullable<CalibProposer['adjudicate']>>[0]) {
    this.calls += 1
    if (this.calls === 1) {
      return {
        decision: 'revise' as const,
        changes: [{ cueIndex: 1, text: 'Hello.\n你好啊。' }],
        justification: '先尝试最小改写',
        evidence: '原句'
      }
    }
    if (!input.previousAttempt) throw new Error('第二次裁断必须携带上次失败原因')
    return {
      decision: 'override' as const,
      accepted: [
        {
          cueIndex: 1,
          code: 'canonical_lost',
          justification: '“展示”是普通动词，不是专名。',
          evidence: '源英文行：Hello.'
        }
      ],
      justification: '误报，保留口语译法',
      evidence: 'Hello. → 你好。'
    }
  }
}

test('裁断：soft 违规由模型带证接受，重校验后提交并写入报告', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-adjudicate-soft-'))
  try {
    const port = new FakePort(true)
    const proposer = new AdjudicatingProposer()
    const report = await new CalibWorkflow({
      sourcePath: FIXTURE,
      mode: 'test',
      workDir: temp,
      maxCues: 25,
      maxChars: 3000,
      adjudication: true,
      maxOverridesPerChunk: 3,
      proposer,
      createPort: () => port
    }).run()

    assert.equal(report.verify.ok, true)
    assert.equal(proposer.adjudications, 1)
    assert.equal(report.adjudications?.length, 1)
    assert.equal(report.adjudications?.[0]?.decision, 'override')
    assert.deepEqual(report.adjudications?.[0]?.accepted, [{ cueIndex: 1, code: 'canonical_lost' }])
    assert.equal(report.committedChunks, 1)

    const commit = port.calls.find((call) => call.name === 'calib_commit_chunk')
    assert.ok(commit)
    assert.equal((commit.args.acceptedOverrides as unknown[]).length, 1)
    assert.match(String(commit.args.idempotencyKey), /:[a-f0-9]{16}$/)
    const events = fs
      .readFileSync(path.join(temp, 'run.events.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    assert.ok(events.some((event) => event.type === 'validation.adjudicated' && event.data?.decision === 'override'))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('裁断：revise 回原文 = 撤回该条，空改动通过校验并提交 0 条', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-adjudicate-drop-'))
  try {
    const port = new FakePort(true)
    const report = await new CalibWorkflow({
      sourcePath: FIXTURE,
      mode: 'test',
      workDir: temp,
      maxCues: 25,
      maxChars: 3000,
      adjudication: true,
      maxOverridesPerChunk: 3,
      proposer: new ReviseToOriginalProposer(),
      createPort: () => port
    }).run()

    assert.equal(report.verify.ok, true)
    assert.equal(report.adjudications?.length, 1)
    assert.equal(report.adjudications?.[0]?.decision, 'revise')
    const commit = port.calls.find((call) => call.name === 'calib_commit_chunk')
    assert.ok(commit)
    assert.deepEqual(commit.args.changes, [])
    assert.equal(commit.args.acceptedOverrides, undefined)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('裁断：revise 后仍被拒 → 第二次裁断带纠偏并 override', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-adjudicate-retry-'))
  try {
    const port = new FakePort(true)
    const proposer = new ReviseThenOverrideProposer()
    const report = await new CalibWorkflow({
      sourcePath: FIXTURE,
      mode: 'test',
      workDir: temp,
      maxCues: 25,
      maxChars: 3000,
      adjudication: true,
      maxOverridesPerChunk: 3,
      proposer,
      createPort: () => port
    }).run()

    assert.equal(report.verify.ok, true)
    assert.equal(proposer.calls, 2)
    assert.deepEqual(report.adjudications?.map((item) => item.decision), ['revise', 'override'])
    const commit = port.calls.find((call) => call.name === 'calib_commit_chunk')
    assert.ok(commit)
    assert.equal((commit.args.acceptedOverrides as unknown[]).length, 1)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('裁断边界：hard 违规不触发裁断，块降级跳过且报告不伪造裁断', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-adjudicate-hard-'))
  try {
    const port = new FakePort(false)
    const report = await new CalibWorkflow({
      sourcePath: FIXTURE,
      mode: 'test',
      workDir: temp,
      maxCues: 25,
      maxChars: 3000,
      adjudication: true,
      maxOverridesPerChunk: 3,
      proposer: new NoAdjudicationProposer(),
      createPort: () => port
    }).run()

    assert.equal(report.verify.ok, true)
    assert.equal(report.adjudications, undefined)
    assert.equal(report.skippedChunks?.[0]?.chunkId, 'chunk-001')
    const commit = port.calls.find((call) => call.name === 'calib_commit_chunk')
    assert.equal(commit, undefined)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
