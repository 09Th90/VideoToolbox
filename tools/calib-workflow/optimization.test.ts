// @version 4.26.1

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  CalibWorkflow,
  isDeterministicallyCleanCues,
  proposeCacheKey,
  type CalibProposer,
  type CalibToolPort,
  type ChunkContext,
  type ProposeInput,
  type ProposedChange
} from '../../packages/calib-workflow/src/index'

/**
 * v4.26 优化门禁：0-Token 快路径 / 块级哈希缓存 / 运行级 token 预算。
 * 全部用内存伪端口驱动真实 CalibWorkflow，不依赖 Python 引擎。
 */

interface ChunkSpec {
  chunkId: string
  cues: ChunkContext['cues']
  glossary?: string[]
}

function makePort(workDir: string, chunks: ChunkSpec[], commits: Array<{ chunkId: string; changes: ProposedChange[] }>): CalibToolPort {
  const totalCues = chunks.reduce((sum, chunk) => sum + chunk.cues.length, 0)
  return {
    start: async () => undefined,
    close: async () => undefined,
    callTool: async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      if (name === 'calib_session_open') return { sessionId: 's1', cueCount: totalCues } as T
      if (name === 'calib_plan') {
        return {
          chunks: chunks.map((chunk, index) => ({
            chunkId: chunk.chunkId,
            startIndex: index * 10,
            endIndex: index * 10 + chunk.cues.length - 1,
            cueCount: chunk.cues.length
          })),
          count: chunks.length
        } as T
      }
      if (name === 'calib_chunk_context') {
        const chunk = chunks.find((item) => item.chunkId === args.chunkId)!
        return {
          sessionId: 's1',
          chunkId: chunk.chunkId,
          validationToken: `t-${chunk.chunkId}`,
          cues: chunk.cues,
          glossary: chunk.glossary ?? []
        } as T
      }
      if (name === 'calib_validate_change') {
        return { ok: true, errors: [], changes: args.changes } as T
      }
      if (name === 'calib_commit_chunk') {
        const changes = (args.changes ?? []) as ProposedChange[]
        commits.push({ chunkId: String(args.chunkId), changes })
        return {
          ok: true,
          sessionId: 's1',
          chunkId: args.chunkId,
          committed: changes.length,
          revision: commits.length
        } as T
      }
      if (name === 'calib_finalize') {
        const outPath = String(args.outPath)
        fs.mkdirSync(path.dirname(outPath), { recursive: true })
        fs.writeFileSync(outPath, '1\n00:00:01,000 --> 00:00:02,000\nok\n', 'utf8')
        return {
          outputPath: outPath,
          sha256: 'f'.repeat(64),
          cueCount: totalCues,
          changedCues: commits.reduce((sum, commit) => sum + commit.changes.length, 0)
        } as T
      }
      if (name === 'calib_verify') {
        return { ok: true, errors: [], outputPath: args.outputPath, sha256: 'f'.repeat(64) } as T
      }
      return {} as T
    }
  } as CalibToolPort
}

function makeProposer(
  handler: (input: ProposeInput) => Promise<ProposedChange[]> | ProposedChange[],
  tokensPerCall = 0
): CalibProposer & { count: () => number } {
  let calls = 0
  return {
    count: () => calls,
    async propose(input: ProposeInput) {
      calls += 1
      return handler(input)
    },
    usage: () => ({
      llm:
        tokensPerCall > 0
          ? {
              proposer: {
                requests: calls,
                promptTokens: calls * 100,
                completionTokens: calls * 10,
                errors: 0,
                retries: 0
              }
            }
          : {},
      context: { chunks: calls, tokens: 0, budget: 76_800, trimmed: [], spilled: 0 },
      toolCalls: 0
    })
  }
}

function srtSource(workDir: string): string {
  const sourcePath = path.join(workDir, 'input.srt')
  fs.writeFileSync(
    sourcePath,
    '1\n00:00:01,000 --> 00:00:02,000\n♪～～\n2\n00:00:03,000 --> 00:00:04,000\nHello world\n3\n00:00:05,000 --> 00:00:06,000\n中文一句\n',
    'utf8'
  )
  return sourcePath
}

test('快路径判定：只跳过无任何可校准文字的块', () => {
  assert.equal(
    isDeterministicallyCleanCues([
      { cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['♪～～', 'English line'] },
      { cueIndex: 1, timing: '00:00:03,000 --> 00:00:04,000', lines: ['123 ...'] }
    ]),
    true
  )
  assert.equal(
    isDeterministicallyCleanCues([{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['English line', '中文一句'] }]),
    false
  )
  assert.equal(
    isDeterministicallyCleanCues([{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['こんにちは'] }]),
    false
  )
  assert.equal(isDeterministicallyCleanCues([]), false)
})

test('缓存键：输入一致稳定，盐值/词表变化即失效', () => {
  const base: ProposeInput = {
    mode: 'pgr',
    round: 0,
    calibRound: 1,
    feedback: [],
    previousChanges: [],
    chunk: {
      sessionId: 's1',
      chunkId: 'c0',
      validationToken: 't0',
      cues: [{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['中文一句'] }],
      glossary: ['错形 → 官方名']
    }
  }
  assert.equal(proposeCacheKey(base, 'm1'), proposeCacheKey(structuredClone(base), 'm1'))
  assert.notEqual(proposeCacheKey(base, 'm1'), proposeCacheKey(base, 'm2'))
  assert.notEqual(
    proposeCacheKey(base, 'm1'),
    proposeCacheKey({ ...base, chunk: { ...base.chunk, glossary: ['错形 → 另一个官方名'] } }, 'm1')
  )
  assert.notEqual(
    proposeCacheKey(base, 'm1'),
    proposeCacheKey({ ...base, round: 1, feedback: ['canonical_lost'] }, 'm1')
  )
})

test('0-Token 快路径：纯英文/符号块不调提议器，零改动提交并计入报告', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-fastpath-'))
  try {
    const sourcePath = srtSource(workDir)
    const chunks: ChunkSpec[] = [
      {
        chunkId: 'c0',
        cues: [
          { cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['♪～～'] },
          { cueIndex: 1, timing: '00:00:03,000 --> 00:00:04,000', lines: ['Hello world'] }
        ]
      },
      {
        chunkId: 'c1',
        cues: [{ cueIndex: 2, timing: '00:00:05,000 --> 00:00:06,000', lines: ['中文一句'] }]
      }
    ]
    const commits: Array<{ chunkId: string; changes: ProposedChange[] }> = []
    const seen: string[] = []
    const proposer = makeProposer((input) => {
      seen.push(input.chunk.chunkId)
      return []
    })
    const report = await new CalibWorkflow({
      sourcePath,
      mode: 'pgr',
      workDir,
      proposer,
      chunkConcurrency: 2,
      createProposer: () => makeProposer((input) => {
        seen.push(input.chunk.chunkId)
        return []
      }),
      createPort: () => makePort(workDir, chunks, commits),
      proposeCache: false
    }).run()

    assert.deepEqual(seen, ['c1'], '纯英文/符号块 c0 不应调用 LLM')
    assert.deepEqual(report.fastPath, { chunks: 1, cues: 2 })
    assert.equal(report.committedChunks, 2)
    assert.equal(report.verify.ok, true)
    assert.equal(commits.find((commit) => commit.chunkId === 'c0')?.changes.length, 0)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('块级缓存：同上下文重跑命中缓存跳过 LLM，词表变化后失效重提', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cache-'))
  try {
    const sourcePath = srtSource(workDir)
    const chunks: ChunkSpec[] = [
      {
        chunkId: 'c0',
        cues: [{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['中文一句'] }],
        glossary: ['错形 → 官方名']
      }
    ]
    const eventsPath = path.join(workDir, 'run.events.jsonl')
    const reportPath = path.join(workDir, 'workflow-report.json')
    const runOnce = async (proposer: CalibProposer, glossary: string[]) => {
      const commits: Array<{ chunkId: string; changes: ProposedChange[] }> = []
      const port = makePort(workDir, [{ ...chunks[0]!, glossary }], commits)
      return new CalibWorkflow({
        sourcePath,
        mode: 'pgr',
        workDir,
        proposer,
        createPort: () => port,
        proposeCacheSalt: 'mock-model-v1'
      }).run()
    }

    const first = makeProposer(() => [{ cueIndex: 0, text: '官方译名' }])
    const report1 = await runOnce(first, chunks[0]!.glossary!)
    assert.equal(first.count(), 1)
    assert.equal(report1.proposeCache?.misses, 1)
    assert.equal(report1.proposeCache?.writes, 1)

    // 清掉运行检查点与报告，模拟同上下文重跑/续跑：应由哈希缓存直接命中。
    fs.rmSync(eventsPath, { force: true })
    fs.rmSync(reportPath, { force: true })
    const second = makeProposer(() => {
      throw new Error('缓存命中时不应再调用 LLM')
    })
    const report2 = await runOnce(second, chunks[0]!.glossary!)
    assert.equal(second.count(), 0)
    assert.equal(report2.proposeCache?.hits, 1)
    assert.equal(report2.verify.ok, true)

    // 词表变化：键随之变化，缓存失效，重新调用 LLM。
    fs.rmSync(eventsPath, { force: true })
    fs.rmSync(reportPath, { force: true })
    const third = makeProposer(() => [{ cueIndex: 0, text: '新官方译名' }])
    const report3 = await runOnce(third, ['错形 → 新官方译名'])
    assert.equal(third.count(), 1)
    assert.equal(report3.proposeCache?.hits, 0)
    assert.equal(report3.proposeCache?.misses, 1)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('运行级预算：累计 token 触及上限后停止剩余块，产出部分结果与预算报告', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-budget-'))
  try {
    const sourcePath = srtSource(workDir)
    const chunks: ChunkSpec[] = ['c0', 'c1', 'c2'].map((chunkId, index) => ({
      chunkId,
      cues: [{ cueIndex: index, timing: '00:00:01,000 --> 00:00:02,000', lines: ['中文一句'] }]
    }))
    const commits: Array<{ chunkId: string; changes: ProposedChange[] }> = []
    const proposer = makeProposer(() => [], 110)
    const report = await new CalibWorkflow({
      sourcePath,
      mode: 'pgr',
      workDir,
      proposer,
      maxTotalTokens: 150,
      proposeCache: false,
      createPort: () => makePort(workDir, chunks, commits)
    }).run()

    assert.equal(proposer.count(), 2, '前两块用掉 220 token 后应停止第三块')
    assert.equal(report.verify.ok, true)
    assert.equal(report.committedChunks, 2)
    assert.deepEqual(report.budget, {
      maxTotalTokens: 150,
      usedTokens: 220,
      exhausted: true,
      skippedChunks: ['c2']
    })
    assert.equal(report.coverage.checkedChunks, 2)
    assert.equal(report.coverage.checkedCues, 2)
    assert.deepEqual(commits.map((commit) => commit.chunkId), ['c0', 'c1'])
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})