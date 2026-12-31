import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OpenAiCompatibleProvider } from '../../packages/agent-core/src/llm'
import { ContextBuilder } from '../../packages/calib/src/context/builder'
import { isValidSedimentCandidate, sedimentTerms } from '../../packages/calib/src/learning/sediment'
import { preserveSpeakerPrefix } from '../../packages/calib/src/workflow/llm-proposer'
import { CalibWorkflow, type CalibToolPort } from '../../packages/calib/src/workflow/index'
import type { CalibProposer, ChunkContext, ProposeInput, ProposedChange } from '../../packages/calib/src/workflow/proposer'

test('P0-2: ContextBuilder 将稳定共享层排在动态 chunk-cues 之前', () => {
  const builder = new ContextBuilder({ contextWindow: 128000, maxOutputTokens: 8000, safetyMargin: 2000 })
  const assembled = builder.assemble([
    { kind: 'chunk-cues', text: '[CHUNK_CUES]' },
    { kind: 'evidence', text: '[FEEDBACK]' },
    { kind: 'prev-changes', text: '[PREV_CHANGES]' },
    { kind: 'digest', text: '[DIGEST]' },
    { kind: 'term-evidence', text: '[TERM_EVIDENCE]' },
    { kind: 'official', text: '[OFFICIAL]' },
    { kind: 'hot-rules', text: '[HOT_RULES]' },
    { kind: 'system', text: '[SYSTEM]' }
  ])
  const order = [
    '[SYSTEM]',
    '[HOT_RULES]',
    '[OFFICIAL]',
    '[TERM_EVIDENCE]',
    '[DIGEST]',
    '[PREV_CHANGES]',
    '[CHUNK_CUES]',
    '[FEEDBACK]'
  ].map((marker) => assembled.text.indexOf(marker))
  for (let i = 0; i < order.length; i += 1) {
    assert.ok(order[i] >= 0, `缺少块 ${i}`)
    if (i > 0) assert.ok(order[i] > order[i - 1], `顺序错误：索引 ${i - 1} (${order[i - 1]}) 应在 ${i} (${order[i]}) 之前`)
  }
})

test('P0-1: CONSISTENCY 只输出参考建议，不自动重提或发起修补提交', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-opt-cons-'))
  try {
    const source = path.join(temp, 'src.srt')
    fs.writeFileSync(source, '1\n00:00:01,000 --> 00:00:02,000\n第一条\n\n2\n00:00:03,000 --> 00:00:04,000\n第二条\n', 'utf8')
    const commitModes: Array<{ chunkId: unknown; mode: unknown; reason: unknown }> = []
    let consistencyCalls = 0
    const proposer: CalibProposer = {
      async propose(input: ProposeInput): Promise<ProposedChange[]> {
        if (input.feedback.some((line) => line.includes('一致性'))) {
          return [{ cueIndex: 1, text: '修补后第二条' }]
        }
        return [{ cueIndex: 0, text: '常规第一条' }]
      }
    }
    const port: CalibToolPort = {
      async start() {},
      async close() {},
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        switch (name) {
          case 'calib_session_open':
            return { sessionId: 's1', cueCount: 2, sourcePath: source } as T
          case 'calib_plan':
            return {
              sessionId: 's1',
              chunks: [{ chunkId: 'c1', startIndex: 0, endIndex: 1, cueCount: 2, textChars: 10, textHash: 'h1' }]
            } as T
          case 'calib_chunk_context':
            return {
              sessionId: 's1',
              chunkId: 'c1',
              mode: 'test',
              validationToken: 't1',
              glossary: [],
              cues: [
                { cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['第一条'] },
                { cueIndex: 1, timing: '00:00:03,000 --> 00:00:04,000', lines: ['第二条'] }
              ]
            } as T
          case 'calib_validate_change':
            return { ok: true, errors: [] } as T
          case 'calib_commit_chunk':
            commitModes.push({ chunkId: args.chunkId, mode: args.mode, reason: args.reason })
            return { ok: true, sessionId: 's1', chunkId: args.chunkId, committed: 1, revision: 2 } as T
          case 'calib_consistency':
            consistencyCalls += 1
            return (consistencyCalls === 1
              ? { findings: [{ kind: 'book_split', nums: [1], detail: '需修补' }] }
              : { findings: [] }) as T
          case 'calib_finalize':
            return { outputPath: String(args.outPath), sha256: 'a'.repeat(64), cueCount: 2, changedCues: 2 } as T
          case 'calib_verify':
            return { ok: true, errors: [], outputPath: args.outputPath, sha256: 'a'.repeat(64) } as T
          default:
            return {} as T
        }
      }
    }
    const wf = new CalibWorkflow({
      runId: 'opt-cons',
      sourcePath: source,
      mode: 'test',
      workDir: path.join(temp, 'work'),
      outPath: path.join(temp, 'out.srt'),
      proposer,
      createPort: () => port,
      consistency: true
    })
    const report = await wf.run()
    assert.equal(report.consistency?.findings, 1)
    assert.equal(report.consistency?.repairedChunks, 0)
    assert.equal(report.consistency?.repairedCues, 0)
    assert.equal(report.consistency?.suggestions?.length, 1)
    assert.equal(consistencyCalls, 1, '只扫描一次，不再自动修补')
    const repairCommit = commitModes.find((m) => m.reason === 'consistency-repair')
    assert.equal(repairCommit, undefined, '不应发起一致性修补提交')
    assert.equal(commitModes.length, 1, '只有常规块提交')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('P1-1: 重试耗尽时剔除单条违规 cue（行数变化），保留其余合法改动提交', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-opt-drop-'))
  try {
    const source = path.join(temp, 'src.srt')
    fs.writeFileSync(
      source,
      '1\n00:00:01,000 --> 00:00:02,000\nEnglish line\n中文第一条\n\n2\n00:00:03,000 --> 00:00:04,000\n第二条\n',
      'utf8'
    )
    const committedSets: Array<Array<{ cueIndex: number; text: string }>> = []
    const proposer: CalibProposer = {
      async propose(): Promise<ProposedChange[]> {
        return [
          { cueIndex: 0, text: '只剩一行丢了英文' },
          { cueIndex: 1, text: '合法改写第二条' }
        ]
      }
    }
    const port: CalibToolPort = {
      async start() {},
      async close() {},
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        switch (name) {
          case 'calib_session_open':
            return { sessionId: 's1', cueCount: 2, sourcePath: source } as T
          case 'calib_plan':
            return {
              sessionId: 's1',
              chunks: [{ chunkId: 'c1', startIndex: 0, endIndex: 1, cueCount: 2, textChars: 20, textHash: 'h1' }]
            } as T
          case 'calib_chunk_context':
            return {
              sessionId: 's1',
              chunkId: 'c1',
              mode: 'test',
              validationToken: 't1',
              glossary: [],
              cues: [
                { cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['English line', '中文第一条'] },
                { cueIndex: 1, timing: '00:00:03,000 --> 00:00:04,000', lines: ['第二条'] }
              ]
            } as T
          case 'calib_validate_change': {
            const changes = (args.changes as Array<{ cueIndex: number; text: string }>) ?? []
            const hasBad = changes.some((c) => c.cueIndex === 0 && c.text !== 'English line\n中文第一条')
            return (hasBad
              ? { ok: false, errors: ['cue 0 行数变化：2 → 1'] }
              : { ok: true, errors: [] }) as T
          }
          case 'calib_commit_chunk':
            committedSets.push(args.changes as Array<{ cueIndex: number; text: string }>)
            return { ok: true, sessionId: 's1', chunkId: args.chunkId, committed: 1, revision: 1 } as T
          case 'calib_finalize':
            return { outputPath: String(args.outPath), sha256: 'a'.repeat(64), cueCount: 2, changedCues: 1 } as T
          case 'calib_verify':
            return { ok: true, errors: [], outputPath: args.outputPath, sha256: 'a'.repeat(64) } as T
          default:
            return {} as T
        }
      }
    }
    const wf = new CalibWorkflow({
      runId: 'opt-drop',
      sourcePath: source,
      mode: 'test',
      workDir: path.join(temp, 'work'),
      outPath: path.join(temp, 'out.srt'),
      proposer,
      createPort: () => port,
      maxRounds: 2
    })
    const report = await wf.run()
    assert.equal(report.committedChunks, 1, '不应跳过整个 chunk')
    assert.equal(committedSets.length, 1)
    assert.deepEqual(committedSets[0], [{ cueIndex: 1, text: '合法改写第二条' }])
    const events = fs.readFileSync(path.join(temp, 'work', 'run.events.jsonl'), 'utf8')
    assert.ok(events.includes('chunk.partial_drop'), '应记录 chunk.partial_drop 事件')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('P1-2: evidence.global 续跑时命中本地缓存不重复构建', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-opt-ev-'))
  try {
    const source = path.join(temp, 'src.srt')
    fs.writeFileSync(source, '1\n00:00:01,000 --> 00:00:02,000\n第一条\n', 'utf8')
    let buildCalls = 0
    const buildGlobalEvidence = async () => {
      buildCalls += 1
      return '【全局专名】卡提希娅 -> 卡提希娅'
    }
    const makePort = (): CalibToolPort => ({
      async start() {},
      async close() {},
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        switch (name) {
          case 'calib_session_open':
            return { sessionId: 's1', cueCount: 1, sourcePath: source } as T
          case 'calib_plan':
            return {
              sessionId: 's1',
              chunks: [{ chunkId: 'c1', startIndex: 0, endIndex: 0, cueCount: 1, textChars: 5, textHash: 'h1' }]
            } as T
          case 'calib_chunk_context':
            return {
              sessionId: 's1',
              chunkId: 'c1',
              mode: 'test',
              validationToken: 't1',
              glossary: [],
              cues: [{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['第一条'] }]
            } as T
          case 'calib_validate_change':
            return { ok: true, errors: [] } as T
          case 'calib_commit_chunk':
            return { ok: true, sessionId: 's1', chunkId: args.chunkId, committed: 0, revision: 1 } as T
          case 'calib_finalize':
            return { outputPath: String(args.outPath), sha256: 'a'.repeat(64), cueCount: 1, changedCues: 0 } as T
          case 'calib_verify':
            return { ok: true, errors: [], outputPath: args.outputPath, sha256: 'a'.repeat(64) } as T
          default:
            return {} as T
        }
      }
    })
    const workDir = path.join(temp, 'work')
    const proposer: CalibProposer = { async propose() { return [] } }
    await new CalibWorkflow({
      runId: 'r1',
      sourcePath: source,
      mode: 'test',
      workDir,
      outPath: path.join(temp, 'out.srt'),
      proposer,
      createPort: makePort,
      buildGlobalEvidence
    }).run()
    assert.equal(buildCalls, 1)

    await new CalibWorkflow({
      runId: 'r2',
      sourcePath: source,
      mode: 'test',
      workDir,
      outPath: path.join(temp, 'out.srt'),
      proposer,
      createPort: makePort,
      buildGlobalEvidence
    }).run()
    assert.equal(buildCalls, 1, '第二次运行相同输入应直接命中 evidence.global 本地缓存')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('P2-1: sedimentTerms 过滤 ASR 脏符号、单字停用词与过长整句', () => {
  assert.equal(isValidSedimentCandidate('用', '玩意儿，'), false)
  assert.equal(isValidSedimentCandidate('的', '浮光林'), false)
  assert.equal(isValidSedimentCandidate('>>>>我试过妮姬', '我试过妮姬'), false)
  assert.equal(isValidSedimentCandidate('Strider', '隧者'), true)
  assert.equal(isValidSedimentCandidate('Ashridge Energy', '灰岭能源'), true)

  const res = sedimentTerms({
    mode: 'ak',
    canonicals: ['浮光林', '隧者', '妮姬'],
    cursor: -1,
    sourceCues: [
      { cueIndex: 1, text: '这里的地形很复杂' },
      { cueIndex: 2, text: '>>>>我试过妮姬' },
      { cueIndex: 3, text: '前方是 Strider 区域' }
    ],
    commits: [
      { cueIndex: 1, text: '这浮光林地形很复杂' },
      { cueIndex: 2, text: '>>>>我试过妮姬了' },
      { cueIndex: 3, text: '前方是 隧者 区域' }
    ]
  })
  assert.deepEqual(
    res.candidates.map((c) => [c.term, c.official]),
    [['Strider', '隧者']]
  )
})

test('P0-2 进阶: OpenAiCompatibleProvider 透传 prompt_cache_key 并在端点不支持时自动降级', async () => {
  const seenBodies: Array<Record<string, unknown>> = []
  let callCount = 0
  const provider = new OpenAiCompatibleProvider({
    baseUrl: 'https://example.invalid/v1',
    apiKey: 'test-key',
    model: 'test-model',
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      callCount += 1
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: { message: 'Unknown parameter: prompt_cache_key' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          usage: { prompt_tokens: 10, completion_tokens: 2 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch
  })

  const first = await provider.complete({
    messages: [{ role: 'user', content: 'hello' }],
    promptCacheKey: 'vt-calib:prefix-123'
  })
  assert.equal(first.content, 'ok')
  assert.equal(seenBodies.length, 2)
  assert.equal(seenBodies[0].prompt_cache_key, 'vt-calib:prefix-123')
  assert.equal('prompt_cache_key' in seenBodies[1], false, '降级重试不应再携带 prompt_cache_key')

  await provider.complete({
    messages: [{ role: 'user', content: 'world' }],
    promptCacheKey: 'vt-calib:prefix-123'
  })
  assert.equal(seenBodies.length, 3)
  assert.equal('prompt_cache_key' in seenBodies[2], false, '后续请求应记住降级状态，不再多发 400')
})

test('P2-1 进阶: preserveSpeakerPrefix 折叠 >>>>>> 脏前缀并剥离源无标记时的连续 >', () => {
  assert.equal(
    preserveSpeakerPrefix(['>> 欢迎回来'], ['>>>>>>欢迎[音乐]回到 Roads Island，']),
    '>> 欢迎[音乐]回到 Roads Island，'
  )
  assert.equal(
    preserveSpeakerPrefix(['普通台词'], ['>>>>>>普通台词']),
    '普通台词'
  )
  assert.equal(
    preserveSpeakerPrefix(['>> 已有正确标记'], ['>> 已有正确标记']),
    '>> 已有正确标记'
  )
})
