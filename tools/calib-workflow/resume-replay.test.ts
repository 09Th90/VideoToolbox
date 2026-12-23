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
} from '../../packages/calib/src/workflow/index'

/**
 * 续跑回放回归：历史 COMMIT 事件里 adjudication 放行过的 acceptedOverrides
 * （如 cue 6 的 'Carry' latin_added）必须在 resume.replay 重新校验与提交时带回，
 * 否则 chunk-001 重放被拒，已提交块全部作废、从 chunk-001 重新 live。
 */

const CUES: Record<string, Array<{ cueIndex: number; timing: string; lines: string[] }>> = {
  'chunk-001': [{ cueIndex: 1, timing: '00:00:01,000 --> 00:00:03,000', lines: ['Hello.', '你好'] }],
  'chunk-002': [{ cueIndex: 2, timing: '00:00:04,000 --> 00:00:06,000', lines: ['Bye.', '再见'] }]
}

const OVERRIDE = {
  cueIndex: 1,
  code: 'latin_added',
  justification: '源文有 캐리（Carry），译文保留原名不算增译。',
  evidence: '源字幕：캐리'
}

class ReplayPort implements CalibToolPort {
  readonly calls: Array<{ name: string; args: Record<string, unknown> }> = []

  async start(): Promise<void> {}
  async close(): Promise<void> {}

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    this.calls.push({ name, args })
    if (name === 'calib_session_open') return { sessionId: 's1', cueCount: 2 } as T
    if (name === 'calib_plan') {
      return {
        sessionId: 's1',
        count: 2,
        chunks: [
          { chunkId: 'chunk-001', startIndex: 1, endIndex: 1, cueCount: 1 },
          { chunkId: 'chunk-002', startIndex: 2, endIndex: 2, cueCount: 1 }
        ]
      } as T
    }
    if (name === 'calib_chunk_context') {
      const chunkId = String(args.chunkId)
      return {
        sessionId: 's1',
        chunkId,
        mode: 'test',
        cues: CUES[chunkId] ?? [],
        glossary: [],
        validationToken: `tok-${chunkId}`,
        engine: 'delegate'
      } as T
    }
    if (name === 'calib_validate_change') {
      const chunkId = String(args.chunkId)
      const overrides = (args.acceptedOverrides as Array<{ cueIndex?: number; code?: string }> | undefined) ?? []
      if (chunkId === 'chunk-001') {
        const passed = overrides.some((item) => item.cueIndex === 1 && item.code === 'latin_added')
        if (!passed) {
          const message = "cue 1 引擎校验拒绝：新增了原文没有的拉丁词 'Carry'"
          return {
            ok: false,
            errors: [message],
            violations: [{ cueIndex: 1, code: 'latin_added', severity: 'soft', message }]
          } as T
        }
      }
      return { ok: true, errors: [], violations: [] } as T
    }
    if (name === 'calib_commit_chunk') {
      const chunkId = String(args.chunkId)
      const overrides = (args.acceptedOverrides as Array<{ cueIndex?: number; code?: string }> | undefined) ?? []
      if (chunkId === 'chunk-001' && !overrides.some((item) => item.cueIndex === 1 && item.code === 'latin_added')) {
        return { ok: false, errors: ["cue 1 引擎校验拒绝：新增了原文没有的拉丁词 'Carry'"] } as T
      }
      return {
        ok: true,
        sessionId: 's1',
        chunkId,
        committed: (args.changes as unknown[] | undefined)?.length ?? 0,
        revision: 1,
        overridden: overrides.length
      } as T
    }
    if (name === 'calib_finalize') {
      const outPath = path.join(String(args.outPath))
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, '1\n00:00:01,000 --> 00:00:03,000\nHello.\nCarry 来了\n', 'utf8')
      return { outputPath: outPath, sha256: 'out-sha', cueCount: 2, changedCues: 2 } as T
    }
    if (name === 'calib_verify') {
      return { ok: true, errors: [], outputPath: String(args.outputPath), sha256: 'out-sha' } as T
    }
    throw new Error(`unexpected tool ${name}`)
  }
}

class CountingProposer implements CalibProposer {
  readonly proposedChunks: string[] = []

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    this.proposedChunks.push(input.chunk.chunkId)
    if (input.chunk.chunkId === 'chunk-001') return [{ cueIndex: 1, text: '你好' }]
    return [{ cueIndex: 2, text: '再见啦' }]
  }
}

test('续跑回放：带 acceptedOverrides 重新校验/提交，chunk-001 不再作废，live 从 chunk-002 继续', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-resume-replay-'))
  try {
    const sourcePath = path.join(temp, 'source.srt')
    const sourceText = '1\n00:00:01,000 --> 00:00:03,000\nHello.\n你好\n\n2\n00:00:04,000 --> 00:00:06,000\nBye.\n再见\n'
    fs.writeFileSync(sourcePath, sourceText, 'utf8')
    const sourceSha256 = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')

    // 预置上一轮（已中断）的事件日志：chunk-001 COMMIT 带着 adjudication 放行记录。
    const oldRunId = 'lineage:R1:oldrun01'
    const eventsPath = path.join(temp, 'run.events.jsonl')
    const seed = [
      {
        type: 'run.started',
        at: '2026-12-22T02:00:00.000Z',
        runId: oldRunId,
        data: { sourcePath, sourceSha256, subtitleId: 'sub-old', workDir: temp }
      },
      {
        type: 'step.finished',
        at: '2026-12-22T02:05:00.000Z',
        runId: oldRunId,
        state: 'COMMIT',
        chunkId: 'chunk-001',
        data: {
          subtitleId: 'sub-old',
          runId: oldRunId,
          textHash: 'hash-chunk-001',
          changes: [{ cueIndex: 1, text: 'Carry 来了' }],
          idempotencyKey: `${oldRunId}:chunk-001:seedkey:abc`,
          revision: 1,
          committed: 1,
          overridden: 1,
          acceptedOverrides: [OVERRIDE]
        }
      }
    ]
    fs.writeFileSync(eventsPath, `${seed.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8')

    const port = new ReplayPort()
    const proposer = new CountingProposer()
    const report = await new CalibWorkflow({
      sourcePath,
      mode: 'test',
      workDir: temp,
      maxCues: 1,
      maxChars: 1000,
      proposer,
      createPort: () => port
    }).run()

    assert.equal(report.verify.ok, true)
    assert.equal(report.replayedCommits, 1)
    // chunk-001 回放成功，没有被重新提议；live 只处理 chunk-002。
    assert.deepEqual(proposer.proposedChunks, ['chunk-002'])

    const validateCalls = port.calls.filter((call) => call.name === 'calib_validate_change')
    const commitCalls = port.calls.filter((call) => call.name === 'calib_commit_chunk')
    const replayValidate = validateCalls.find((call) => call.args.chunkId === 'chunk-001')
    const replayCommit = commitCalls.find((call) => call.args.chunkId === 'chunk-001')
    assert.ok(replayValidate, '应重放校验 chunk-001')
    assert.ok(replayCommit, '应重放提交 chunk-001')
    assert.deepEqual(replayValidate.args.acceptedOverrides, [OVERRIDE])
    assert.deepEqual(replayCommit.args.acceptedOverrides, [OVERRIDE])
    assert.equal(replayCommit.args.idempotencyKey, `${oldRunId}:chunk-001:seedkey:abc`)

    const liveValidate = validateCalls.find((call) => call.args.chunkId === 'chunk-002')
    assert.ok(liveValidate)
    assert.equal(liveValidate.args.acceptedOverrides, undefined)

    const events = fs
      .readFileSync(eventsPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; chunkId?: string; data?: Record<string, unknown> })
    assert.ok(events.some((event) => event.type === 'run.resumed'))
    const replay = events.find((event) => event.type === 'resume.replay' && event.chunkId === 'chunk-001')
    assert.ok(replay, '应有 chunk-001 的 resume.replay 事件')
    assert.equal(replay?.data?.changes, 1)
    assert.equal(replay?.data?.overrides, 1)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('续跑 P0-1：retrySkipped 遇到 skipped 块不再 break，其后已提交块直接重放不重跑', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-resume-p01-'))
  try {
    const sourcePath = path.join(temp, 'source.srt')
    const sourceText =
      '1\n00:00:01,000 --> 00:00:03,000\nOne.\n一\n\n' +
      '2\n00:00:04,000 --> 00:00:06,000\nTwo.\n二\n\n' +
      '3\n00:00:07,000 --> 00:00:09,000\nThree.\n三\n'
    fs.writeFileSync(sourcePath, sourceText, 'utf8')
    const sourceSha256 = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex')

    const oldRunId = 'lineage:R1:oldrun02'
    const eventsPath = path.join(temp, 'run.events.jsonl')
    const seed = [
      {
        type: 'run.started',
        at: '2026-12-22T02:00:00.000Z',
        runId: oldRunId,
        data: { sourcePath, sourceSha256, subtitleId: 'sub-old', workDir: temp }
      },
      {
        type: 'chunk.skipped',
        at: '2026-12-22T02:02:00.000Z',
        runId: oldRunId,
        chunkId: 'chunk-001',
        data: { reason: '上次超时跳过' }
      },
      {
        type: 'step.finished',
        at: '2026-12-22T02:04:00.000Z',
        runId: oldRunId,
        state: 'COMMIT',
        chunkId: 'chunk-002',
        data: {
          subtitleId: 'sub-old',
          runId: oldRunId,
          textHash: 'hash-chunk-002',
          changes: [{ cueIndex: 2, text: '二（已提交）' }],
          idempotencyKey: `${oldRunId}:chunk-002:seedkey:def`,
          revision: 1,
          committed: 1
        }
      }
    ]
    fs.writeFileSync(eventsPath, `${seed.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8')

    const cuesMap: Record<string, Array<{ cueIndex: number; timing: string; lines: string[] }>> = {
      'chunk-001': [{ cueIndex: 1, timing: '00:00:01,000 --> 00:00:03,000', lines: ['One.', '一'] }],
      'chunk-002': [{ cueIndex: 2, timing: '00:00:04,000 --> 00:00:06,000', lines: ['Two.', '二'] }],
      'chunk-003': [{ cueIndex: 3, timing: '00:00:07,000 --> 00:00:09,000', lines: ['Three.', '三'] }]
    }
    const port: CalibToolPort = {
      async start() {},
      async close() {},
      async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
        if (name === 'calib_session_open') return { sessionId: 's2', cueCount: 3 } as T
        if (name === 'calib_plan') {
          return {
            sessionId: 's2',
            count: 3,
            chunks: [
              { chunkId: 'chunk-001', startIndex: 1, endIndex: 1, cueCount: 1 },
              { chunkId: 'chunk-002', startIndex: 2, endIndex: 2, cueCount: 1 },
              { chunkId: 'chunk-003', startIndex: 3, endIndex: 3, cueCount: 1 }
            ]
          } as T
        }
        if (name === 'calib_chunk_context') {
          const chunkId = String(args.chunkId)
          return {
            sessionId: 's2',
            chunkId,
            mode: 'test',
            cues: cuesMap[chunkId] ?? [],
            glossary: [],
            validationToken: `tok-${chunkId}`,
            engine: 'delegate'
          } as T
        }
        if (name === 'calib_validate_change') return { ok: true, errors: [], violations: [] } as T
        if (name === 'calib_commit_chunk') {
          return {
            ok: true,
            sessionId: 's2',
            chunkId: String(args.chunkId),
            committed: (args.changes as unknown[] | undefined)?.length ?? 0,
            revision: 1
          } as T
        }
        if (name === 'calib_finalize') {
          const outPath = path.join(String(args.outPath))
          fs.mkdirSync(path.dirname(outPath), { recursive: true })
          fs.writeFileSync(outPath, sourceText, 'utf8')
          return { outputPath: outPath, sha256: 'out-sha', cueCount: 3, changedCues: 2 } as T
        }
        if (name === 'calib_verify') {
          return { ok: true, errors: [], outputPath: String(args.outputPath), sha256: 'out-sha' } as T
        }
        throw new Error(`unexpected tool ${name}`)
      }
    }

    const proposed: string[] = []
    const proposer: CalibProposer = {
      async propose(input: ProposeInput): Promise<ProposedChange[]> {
        proposed.push(input.chunk.chunkId)
        return []
      }
    }

    const report = await new CalibWorkflow({
      sourcePath,
      mode: 'test',
      workDir: temp,
      maxCues: 1,
      maxChars: 1000,
      retrySkipped: true,
      proposer,
      createPort: () => port
    }).run()

    assert.equal(report.verify.ok, true)
    assert.equal(report.replayedCommits, 1)
    assert.deepEqual(proposed, ['chunk-001', 'chunk-003'], 'chunk-002 已提交必须跳过，不得被重跑覆盖')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})