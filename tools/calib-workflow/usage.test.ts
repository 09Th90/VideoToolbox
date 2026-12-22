
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { LlmGateway } from '@vt/agent-core'
import { AgentProposer, CalibWorkflow, type CalibToolPort } from '../../packages/calib/src/workflow/index'

const stubUsage = { proposer: { requests: 1, promptTokens: 120, completionTokens: 6, errors: 0, retries: 0 } }
const stubGateway = {
  providerFor: () => ({
    name: 'stub',
    complete: async () => ({ content: '[]', toolCalls: [], usage: { promptTokens: 120, completionTokens: 6 } })
  }),
  usage: () => stubUsage
} as unknown as LlmGateway

const chunkContext = {
  sessionId: 's1',
  chunkId: 'c0',
  validationToken: 't0',
  cues: [{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['en line', '中文一句'] }],
  glossary: ['错形 → 官方名']
}

test('用量报表：AgentProposer 分解 LLM/上下文/工具调用', async () => {
  const port = { callTool: async () => ({}) } as unknown as CalibToolPort
  const proposer = new AgentProposer({ gateway: stubGateway, port })
  const changes = await proposer.propose({ mode: 'pgr', chunk: chunkContext as never, round: 0, feedback: [], previousChanges: [] })
  assert.deepEqual(changes, [])
  const usage = proposer.usage()
  assert.deepEqual(usage.llm, stubUsage)
  assert.equal(usage.context.chunks, 1)
  assert.ok(usage.context.tokens > 0)
  assert.equal(usage.context.budget, 76_800)
  assert.equal(usage.toolCalls, 0)
})

test('用量报表：run 报告携带 usage 分解', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-usage-'))
  const sourcePath = path.join(workDir, 'one.srt')
  fs.writeFileSync(sourcePath, '1\r\n00:00:01,000 --> 00:00:02,000\r\nen line\r\n中文一句\r\n', 'utf8')
  const responses: Record<string, unknown> = {
    calib_session_open: { sessionId: 's1', cueCount: 1 },
    calib_plan: { chunks: [{ chunkId: 'c0', startIndex: 0, endIndex: 0 }], count: 1 },
    calib_chunk_context: chunkContext,
    calib_validate_change: { ok: true, errors: [], changes: [] },
    calib_commit_chunk: { ok: true, sessionId: 's1', chunkId: 'c0', committed: 0, revision: 1 },
    calib_finalize: { outputPath: path.join(workDir, 'out.srt'), sha256: 'f'.repeat(64), cueCount: 1, changedCues: 0 },
    calib_verify: { ok: true, errors: [], outputPath: path.join(workDir, 'out.srt'), sha256: 'f'.repeat(64) }
  }
  const port: CalibToolPort = {
    start: async () => undefined,
    close: async () => undefined,
    callTool: async <T>(name: string) => responses[name] as T
  }
  try {
    const workflow = new CalibWorkflow({
      sourcePath,
      mode: 'pgr',
      workDir,
      proposer: {
        propose: async () => [],
        usage: () => ({ llm: stubUsage, context: { chunks: 1, tokens: 42, budget: 76_800, trimmed: [], spilled: 0 }, toolCalls: 0 })
      },
      createPort: () => port
    })
    const report = await workflow.run()
    assert.ok(report.usage)
    assert.deepEqual(report.usage.llm, {
      proposer: { ...stubUsage.proposer, cachedPromptTokens: 0, cacheObservable: false }
    })
    assert.equal(report.usage.context.tokens, 42)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})