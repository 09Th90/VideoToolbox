
import test from 'node:test'
import assert from 'node:assert/strict'
import { LlmGateway } from '@vt/agent-core'
import { AgentProposer } from '../../packages/calib/src/workflow/agent-proposer'
import { LlmProposerError } from '../../packages/calib/src/workflow/llm-proposer'
import type { CalibToolPort } from '../../packages/calib/src/workflow/mcp-client'
import type { AdjudicateInput, ProposeInput } from '../../packages/calib/src/workflow/proposer'
import { clearTermEvidenceCache } from '../../packages/calib/src/workflow/term-evidence'

/**
 * v3 W3 门禁：提议器子代理（工具循环 + 预算 + 英文行硬保护 + 失败不静默降级）。
 * 用脚本化 fetch 驱动真实 LlmGateway → AgentRuntime → AgentProposer 全链路。
 */

interface ToolCallSpec {
  id: string
  name: string
  args: Record<string, unknown>
}

function toolCallResponse(calls: ToolCallSpec[]): unknown {
  return {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: '',
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args) }
          }))
        }
      }
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 }
  }
}

function finalResponse(text: string): unknown {
  return {
    choices: [{ finish_reason: 'stop', message: { content: text } }],
    usage: { prompt_tokens: 20, completion_tokens: 8 }
  }
}

function okResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  } as unknown as Response
}

function scriptedGateway(script: unknown[], bodies: Array<Record<string, unknown>> = []) {
  let index = 0
  const gateway = new LlmGateway({
    roles: { proposer: { baseUrl: 'http://fake.local/v1', apiKey: 'test-secret-key', model: 'mock' } },
    retry: { maxAttempts: 1, baseDelayMs: 1 },
    sleep: async () => {},
    fetchImpl: (async (_url: string, init: { body?: string }) => {
      bodies.push(JSON.parse(init.body ?? '{}') as Record<string, unknown>)
      const payload = script[Math.min(index, script.length - 1)]
      index += 1
      return okResponse(payload)
    }) as unknown as typeof fetch
  })
  return gateway
}

function fakePort(calls: Array<{ name: string; args: Record<string, unknown> }>): CalibToolPort {
  return {
    async start() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'context_pack') return { glossary: ['漂泊者 → 漂泊者'], neighbors: [] }
      if (name === 'kb_lookup') return { matches: [{ term: '漂泊者', canonical: '漂泊者', confidence: 0.99 }] }
      return { ok: true }
    },
    async close() {}
  }
}

function makeInput(): ProposeInput {
  return {
    mode: 'fix',
    round: 1,
    feedback: [],
    previousChanges: [],
    chunk: {
      sessionId: 's1',
      chunkId: 'c1',
      mode: 'fix',
      validationToken: 't1',
      glossary: ['漂泊者 → 漂泊者'],
      cues: [
        { cueIndex: 0, timing: '00:00:01,000 --> 00:00:03,000', lines: ['ERROR 翻译失败', 'Hello world'] },
        { cueIndex: 1, timing: '00:00:04,000 --> 00:00:06,000', lines: ['漂泊者踏上了旅途'] }
      ]
    }
  }
}

test('AgentProposer：二校同样执行证据预检（calibRound <= 2）', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = scriptedGateway([finalResponse('["Kuro Games"]'), finalResponse('[]')])
  const proposer = new AgentProposer({ gateway, port: fakePort(calls), evidencePreflight: true })
  await proposer.propose({
    ...makeInput(),
    calibRound: 2,
    resumeFrom: 'demo.calib.srt',
    chunk: {
      ...makeInput().chunk,
      cues: [{ cueIndex: 0, timing: '00:00:01,000 --> 00:00:03,000', lines: ['Kuro Games 宣布新作', 'Kuro Games announces a new game'] }]
    }
  })
  assert.ok(calls.some((call) => call.name === 'kb_lookup'), JSON.stringify(calls))
})

test('AgentProposer：证据工具循环 → 结构化提议；英文行代码侧硬保护', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([
        { id: 't1', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } },
        { id: 't2', name: 'kb_lookup', args: { sessionId: 's1', query: '漂泊者' } }
      ]),
      finalResponse(
        '[{"cueIndex":0,"text":"修复后的文本\\nWrong translation"},{"cueIndex":1,"text":"漂泊者踏上了旅途"}]'
      )
    ],
    bodies
  )
  const proposer = new AgentProposer({ gateway, port: fakePort(calls) })
  const changes = await proposer.propose(makeInput())

  // 工具确实被调用，且 sessionId/chunkId 由代码注入。
  assert.deepEqual(
    calls.map((c) => c.name),
    ['context_pack', 'kb_lookup']
  )
  assert.equal(calls[0].args.chunkId, 'c1')
  assert.equal(calls[0].args.sessionId, 's1')

  // cue0：中文行被修复，英文行即使模型误译也回填原文；cue1 无变化被丢弃。
  assert.equal(changes.length, 1)
  assert.equal(changes[0].cueIndex, 0)
  assert.equal(changes[0].text, '修复后的文本\nHello world')

  // 网关计量：两次 LLM 请求都记在 proposer 角色上。
  assert.equal(gateway.usage().proposer.requests, 2)
  const profile = proposer.lastProfile()
  assert.ok(profile, 'propose 结束后应给出本块 profile')
  assert.equal(profile.llmCalls, 2)
  assert.equal(profile.promptTokens, 30)
  assert.equal(profile.completionTokens, 13)
  assert.ok(profile.turns >= 2)
  // 第二次请求携带工具结果（tool 消息）。
  const second = bodies[1] as { messages: Array<{ role: string }> }
  assert.ok(second.messages.some((m) => m.role === 'tool'))
})

test('AgentProposer：块上下文规则与上一轮改动直接注入，不强制 context_pack', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway([finalResponse('[]')], bodies)
  const proposer = new AgentProposer({ gateway, port: fakePort(calls), evidencePreflight: false })
  await proposer.propose({
    ...makeInput(),
    chunk: {
      ...makeInput().chunk,
      rulesText: '漂泊者 → 漂泊者（官方）',
      prevChanges: [{ cueIndex: 1, text: '漂泊者踏上了旅途（已校）' }]
    }
  })

  assert.deepEqual(calls, [], '上下文已注入时不应再调用 context_pack')
  const body = bodies[0] as { messages: Array<{ role: string; content: string }> }
  const system = body.messages.find((message) => message.role === 'system')?.content ?? ''
  const user = body.messages.find((message) => message.role === 'user')?.content ?? ''
  assert.doesNotMatch(system, /先调用 context_pack/)
  assert.match(user, /校准库参考规则/)
  assert.match(user, /漂泊者踏上了旅途（已校）/)
})

test('AgentProposer：unresolved=0 时 single-shot 一次完成，不进入工具循环', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway([finalResponse('["漂泊者"]'), finalResponse('[]')], bodies)
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'kb_lookup') return { matches: [{ wrong: '漂泊者', right: '漂泊者', status: 'confirmed' }] }
      return {}
    },
    async close() {}
  }
  const proposer = new AgentProposer({ gateway, port, evidencePreflight: true, singleShot: true })
  const changes = await proposer.propose({ ...makeInput(), round: 0 })

  assert.deepEqual(changes, [])
  assert.deepEqual(calls.map((call) => call.name), ['kb_lookup'])
  assert.equal(bodies.length, 2, '一次抽词 + 一次 single-shot，不应再有工具轮')
  assert.equal(proposer.lastProfile()?.path, 'single-shot')
  assert.equal(proposer.lastProfile()?.turns, 0)
})

test('AgentProposer：全量投喂提示词声明全片全局编号，局部序号自动换算并计数', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [finalResponse('{"checked":2,"changes":[[1,"第一条改文"]]}')],
    bodies
  )
  const proposer = new AgentProposer({ gateway, port: fakePort([]), singleShot: true })
  const changes = await proposer.propose({
    mode: 'bi',
    round: 0,
    feedback: [],
    previousChanges: [],
    fullContext: {
      subtitleText: '【全片字幕（只读基线，紧凑格式）】\n#200 [00:01] 旧一\n#201 [00:02] 旧二',
      overviewText: '【全片总纲与分块】',
      prefixHash: 'h1'
    },
    chunk: {
      sessionId: 's1',
      chunkId: 'chunk-003',
      mode: 'bi',
      validationToken: 't1',
      glossary: [],
      cues: [
        { cueIndex: 200, timing: '00:00:01,000 --> 00:00:02,000', lines: ['旧一'] },
        { cueIndex: 201, timing: '00:00:02,000 --> 00:00:03,000', lines: ['旧二'] }
      ]
    }
  })
  assert.deepEqual(changes, [{ cueIndex: 200, text: '第一条改文' }])
  assert.equal(proposer.lastProfile()?.localIndexRemapped, 1)
  const body = bodies[0] as { messages?: Array<{ role: string; content: string }> }
  const system = body.messages?.find((message) => message.role === 'system')?.content ?? ''
  const user = body.messages?.find((message) => message.role === 'user')?.content ?? ''
  assert.match(system, /cueIndex 取输入中该条 cue 的全局编号/)
  assert.match(user, /全片编号 #200–#201/)
  assert.match(user, /不是 1\.\.2 的块内序号/)
})

test('AgentProposer：全局证据表进稳定前缀层——不同块前缀逐字节一致；块级模式也排在块字幕前', async () => {
  const evidenceText = '【全片专名证据】\n卡提希娅 → 卡提希娅（官译）\n漂泊者 → 漂泊者'
  const fullContext = {
    subtitleText: '【全片字幕（只读基线，紧凑格式）】\n#200 [00:01] 旧一\n#201 [00:02] 旧二',
    overviewText: '【全片总纲与分块】',
    prefixHash: 'h1',
    prefixTokens: 900,
    evidenceText
  }
  const bodyOf = (chunkId: string, cueIndexes: [number, number], full?: typeof fullContext) => ({
    mode: 'bi',
    round: 0,
    feedback: [],
    previousChanges: [],
    ...(full ? { fullContext: full } : {}),
    globalEvidenceText: evidenceText,
    chunk: {
      sessionId: 's1',
      chunkId,
      mode: 'bi',
      validationToken: 't1',
      glossary: [],
      cues: [
        { cueIndex: cueIndexes[0], timing: '00:00:01,000 --> 00:00:02,000', lines: ['旧一'] },
        { cueIndex: cueIndexes[1], timing: '00:00:02,000 --> 00:00:03,000', lines: ['旧二'] }
      ]
    }
  })

  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [finalResponse('{"checked":2,"changes":[]}'), finalResponse('{"checked":2,"changes":[]}')],
    bodies
  )
  const proposer = new AgentProposer({ gateway, port: fakePort([]), evidencePreflight: true, singleShot: true })
  await proposer.propose(bodyOf('chunk-003', [200, 201], fullContext))
  await proposer.propose(bodyOf('chunk-004', [202, 203], fullContext))

  const userOf = (body: Record<string, unknown>): string =>
    (body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'user')?.content ?? ''
  const user1 = userOf(bodies[0])
  const user2 = userOf(bodies[1])
  const stablePrefix = (user: string): string => user.split('【本块任务】')[0]!
  assert.equal(stablePrefix(user1), stablePrefix(user2), '不同块在动态任务段之前的前缀必须逐字节一致')
  const prefix = stablePrefix(user1)
  assert.ok(prefix.includes(evidenceText), '全局证据表应位于稳定前缀内（动态任务段之前）')
  assert.ok(
    prefix.indexOf('【全片字幕') < prefix.indexOf('【全片总纲') &&
      prefix.indexOf('【全片总纲') < prefix.indexOf('【全片专名证据】'),
    '前缀层顺序：全片字幕 → 总纲 → 全局证据表'
  )
  assert.ok(user1.indexOf('【全片专名证据】') < user1.indexOf('【本块任务】'))
  assert.equal(proposer.lastProfile()?.digestTokens, 0, '无 digest 时 digestTokens 埋点为 0')

  // 块级模式（无 fullContext）：全局证据表仍按 ORDER 2.45 排在块字幕/任务之前，跨块也能共享这段前缀。
  const blockBodies: Array<Record<string, unknown>> = []
  const blockGateway = scriptedGateway([finalResponse('{"checked":2,"changes":[]}')], blockBodies)
  const blockProposer = new AgentProposer({
    gateway: blockGateway,
    port: fakePort([]),
    evidencePreflight: true,
    singleShot: true
  })
  await blockProposer.propose(bodyOf('chunk-005', [204, 205]))
  const blockUser = userOf(blockBodies[0])
  assert.ok(blockUser.includes(evidenceText))
  assert.ok(blockUser.indexOf(evidenceText) < blockUser.indexOf('请校准以下字幕块'), '块级模式下证据表也应排在块内容之前')
})

test('AgentProposer：上一轮改动超过 40 条时全量注入作为参考，不截断也不限制改写', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway([finalResponse('{"checked":2,"changes":[]}')], bodies)
  const proposer = new AgentProposer({ gateway, port: fakePort([]), singleShot: true })
  await proposer.propose({
    ...makeInput(),
    previousChanges: Array.from({ length: 45 }, (_, index) => ({
      cueIndex: index + 1,
      text: `上一轮第${index + 1}条确认改动`
    }))
  })
  const body = bodies[0] as { messages?: Array<{ role: string; content: string }> }
  const user = body.messages?.find((message) => message.role === 'user')?.content ?? ''
  assert.match(user, /【上一轮已保存的改动（仅供参考，可继续修改或回退）】/)
  assert.match(user, /cue 1: 上一轮第1条确认改动/)
  assert.match(user, /cue 45: 上一轮第45条确认改动/)
})

test('AgentProposer：反馈轮（round>0）也优先 single-shot JSON，不进入工具循环', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway([finalResponse('["漂泊者"]'), finalResponse('[]')], bodies)
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'kb_lookup') return { matches: [{ wrong: '漂泊者', right: '漂泊者', status: 'confirmed' }] }
      return {}
    },
    async close() {}
  }
  const proposer = new AgentProposer({ gateway, port, evidencePreflight: true, singleShot: true })
  await proposer.propose({ ...makeInput(), round: 1, feedback: ['cue 0 行宽超限'] })

  assert.equal(bodies.length, 2, '一次抽词 + 一次 single-shot，不应再进工具轮')
  assert.equal(proposer.lastProfile()?.path, 'single-shot')
  const second = bodies[1] as { tools?: unknown[] }
  assert.ok(!second.tools || second.tools.length === 0, '反馈轮首轮提交不应携带工具定义')
  clearTermEvidenceCache()
})

test('AgentProposer：unresolved=1 ≤ 默认阈值 4 时 round 0 仍走 single-shot（未决源词只记录）', async () => {
  clearTermEvidenceCache()
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway([finalResponse('["Wanderer"]'), finalResponse('{"checked":2,"changes":[]}')], bodies)
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') return { matches: [] }
      if (name === 'web_search') return { results: [] }
      return {}
    },
    async close() {}
  }
  const proposer = new AgentProposer({ gateway, port, evidencePreflight: true, singleShot: true })
  await proposer.propose({ ...makeInput(), round: 0 })
  assert.equal(bodies.length, 2)
  assert.equal(proposer.lastProfile()?.path, 'single-shot')
  assert.equal(proposer.lastProfile()?.unresolved, 1)
  assert.equal(proposer.lastProfile()?.checked, 2)
  clearTermEvidenceCache()
})

test('AgentProposer：single-shot 输出不合法时回退 agent，保留工具循环兜底', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [finalResponse('["漂泊者"]'), finalResponse('这不是 JSON'), finalResponse('[]')],
    bodies
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'kb_lookup') return { matches: [{ wrong: '漂泊者', right: '漂泊者', status: 'confirmed' }] }
      return {}
    },
    async close() {}
  }
  const proposer = new AgentProposer({ gateway, port, evidencePreflight: true, singleShot: true })
  const changes = await proposer.propose({ ...makeInput(), round: 0 })

  assert.deepEqual(changes, [])
  assert.equal(bodies.length, 3, 'single-shot 失败后应回退一次 agent 终答')
  assert.equal(proposer.lastProfile()?.path, 'single-shot-fallback')
})

test('AgentProposer：maxTurns 用尽 → 收束成一次禁工具终答，不整块判死', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([{ id: 't1', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } }]),
      finalResponse('[]')
    ],
    bodies
  )
  const proposer = new AgentProposer({ gateway, port: fakePort([]), maxTurns: 1 })
  assert.deepEqual(await proposer.propose(makeInput()), [])
  // 终答那次请求不再携带工具，模型只能直接给 JSON。
  const lastBody = bodies[bodies.length - 1] as { tools?: unknown[] }
  assert.equal((lastBody.tools ?? []).length, 0)
})

test('AgentProposer：maxTurns 收束也拿不到合法 JSON → 明确失败', async () => {
  const gateway = scriptedGateway([
    toolCallResponse([{ id: 't1', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } }]),
    finalResponse('证据还不够，我无法给出结果。')
  ])
  const proposer = new AgentProposer({ gateway, port: fakePort([]), maxTurns: 1 })
  await assert.rejects(() => proposer.propose(makeInput()), (error: unknown) => {
    assert.ok(error instanceof LlmProposerError)
    assert.match((error as Error).message, /max-turns/)
    return true
  })
})

test('AgentProposer：工具调用预算用尽 → 提示模型立即收尾', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([
        { id: 't1', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } },
        { id: 't2', name: 'kb_lookup', args: { sessionId: 's1', query: '漂泊者' } }
      ]),
      finalResponse('[]')
    ],
    bodies
  )
  const proposer = new AgentProposer({ gateway, port: fakePort(calls), maxToolCalls: 1 })
  const changes = await proposer.propose(makeInput())
  assert.deepEqual(changes, [])
  // 超预算调用由 PolicyGuard 拦截并以工具错误回给模型，第二次请求里可见预算提示。
  assert.ok(JSON.stringify(bodies[1]).includes('预算'))
  assert.equal(calls.length, 1, '超出预算的 kb_lookup 不应真正执行')
})

test('AgentProposer：evidenceTools 白名单裁剪暴露给模型的工具', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([{ id: 't1', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } }]),
      finalResponse('[]')
    ],
    bodies
  )
  const proposer = new AgentProposer({
    gateway,
    port: fakePort([]),
    evidenceTools: ['context_pack']
  })
  await proposer.propose(makeInput())
  const tools = bodies[0].tools as Array<{ function: { name: string } }>
  assert.equal(tools.length, 1)
  assert.equal(tools[0].function.name, 'context_pack')
})

test('AgentProposer：默认暴露 web_search / web_fetch，web_fetch 可带链接进入工具循环', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([{ id: 't1', name: 'web_fetch', args: { sessionId: 's1', url: 'https://prts.wiki/w/阿米娅' } }]),
      finalResponse('[]')
    ],
    bodies
  )
  const proposer = new AgentProposer({ gateway, port: fakePort(calls) })
  await proposer.propose(makeInput())
  const tools = bodies[0].tools as Array<{ function: { name: string; parameters: { required: string[] } } }>
  const names = tools.map((tool) => tool.function.name)
  assert.ok(names.includes('web_search'), names.join(','))
  const fetchTool = tools.find((tool) => tool.function.name === 'web_fetch')
  assert.ok(fetchTool, names.join(','))
  assert.deepEqual(fetchTool.function.parameters.required, ['sessionId', 'url'])
  assert.ok(calls.some((call) => call.name === 'web_fetch' && call.args.url === 'https://prts.wiki/w/阿米娅'), JSON.stringify(calls))
})

test('AgentProposer：LLM 持续失败 → LlmProposerError（不降级为 noop）', async () => {
  const gateway = new LlmGateway({
    roles: { proposer: { baseUrl: 'http://fake.local/v1', apiKey: 'test-secret-key', model: 'mock' } },
    retry: { maxAttempts: 1, baseDelayMs: 1 },
    sleep: async () => {},
    fetchImpl: (async () =>
      ({
        ok: false,
        status: 500,
        headers: { get: () => null },
        text: async () => 'upstream boom'
      }) as unknown as Response) as unknown as typeof fetch
  })
  const proposer = new AgentProposer({ gateway, port: fakePort([]) })
  await assert.rejects(() => proposer.propose(makeInput()), LlmProposerError)
})

test('AgentProposer：缺少 sessionId/chunkId → 输入错误', async () => {
  const proposer = new AgentProposer({ gateway: scriptedGateway([finalResponse('[]')]), port: fakePort([]) })
  const input = makeInput()
  input.chunk.sessionId = ''
  await assert.rejects(() => proposer.propose(input), LlmProposerError)
})

function adjudicateInput(): AdjudicateInput {
  return {
    mode: 'fix',
    chunk: makeInput().chunk,
    changes: [{ cueIndex: 0, text: '修复后的文本\nHello world' }],
    violations: [
      {
        cueIndex: 0,
        code: 'canonical_lost',
        severity: 'soft',
        message: 'cue 0 引擎校验拒绝：改坏了官方名（展示）'
      }
    ],
    maxOverrides: 3
  }
}

test('AgentProposer：裁断单次禁工具，只接受带理由与证据的 soft 违规', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      finalResponse(
        JSON.stringify({
          decision: 'override',
          accepted: [
            {
              cueIndex: 0,
              code: 'canonical_lost',
              justification: '该处是普通名词，不是官方名词条。',
              evidence: '源英文行：Hello world'
            }
          ],
          justification: '语义等价',
          evidence: 'Hello world → 修复后的文本'
        })
      )
    ],
    bodies
  )
  const proposer = new AgentProposer({ gateway, port: fakePort([]) })
  const decision = await proposer.adjudicate(adjudicateInput())
  assert.equal(decision.decision, 'override')
  assert.deepEqual(decision.accepted, [
    {
      cueIndex: 0,
      code: 'canonical_lost',
      justification: '该处是普通名词，不是官方名词条。',
      evidence: '源英文行：Hello world'
    }
  ])
  const body = bodies[0] as {
    tools?: unknown[]
    response_format?: { type?: string }
    messages?: Array<{ content: string }>
  }
  assert.equal((body.tools ?? []).length, 0)
  assert.equal(body.response_format?.type, 'json_object')
  // 只把被点名的 cue 交给裁断员，避免整块回写导致输出截断。
  assert.doesNotMatch(body.messages?.[1]?.content ?? '', /\[cue 1\]/)
  assert.match(body.messages?.[1]?.content ?? '', /\[cue 0\]/)
})

test('AgentProposer：hard 违规拒绝裁断（不给模型放行结构错误的入口）', async () => {
  const gateway = scriptedGateway([finalResponse('{}')])
  const proposer = new AgentProposer({ gateway, port: fakePort([]) })
  await assert.rejects(
    () =>
      proposer.adjudicate({
        ...adjudicateInput(),
        violations: [{ cueIndex: 0, code: 'line_count_changed', severity: 'hard', message: '行数变化 2 → 1' }]
      }),
    (error: unknown) => {
      assert.ok(error instanceof LlmProposerError)
      assert.match((error as Error).message, /hard/)
      return true
    }
  )
})

test('AgentProposer：同参重复工具调用被 PolicyGuard 拦截并回给模型，整块仍能收束', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = scriptedGateway([
    toolCallResponse([
      { id: 't1', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } },
      { id: 't2', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } }
    ]),
    finalResponse('[]')
  ])
  const proposer = new AgentProposer({ gateway, port: fakePort(calls), maxToolCalls: 8 })
  const changes = await proposer.propose(makeInput())
  assert.deepEqual(changes, [])
  assert.equal(calls.filter((call) => call.name === 'context_pack').length, 1, '重复的同参调用不应真正执行')
  assert.equal(proposer.usage().toolCalls, 1)
})

/** 永不返回的 fetch：只有 abort 信号能让它结束，模拟真实请求被预算计时器掐断。 */
function hangingFetch(): typeof fetch {
  return ((_url: string, init: { signal?: AbortSignal }) =>
    new Promise<Response>((_resolve, reject) => {
      const abort = () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      }
      if (init?.signal?.aborted) abort()
      else init?.signal?.addEventListener('abort', abort, { once: true })
    })) as unknown as typeof fetch
}

test('AgentProposer：预算耗尽（runtime 返回 cancelled）→ 报错为 子代理超时，而非 cancelled', async () => {
  const gateway = new LlmGateway({
    roles: { proposer: { baseUrl: 'http://fake.local/v1', apiKey: 'test-secret-key', model: 'mock' } },
    retry: { maxAttempts: 1, baseDelayMs: 1 },
    sleep: async () => {},
    fetchImpl: hangingFetch()
  })
  const proposer = new AgentProposer({
    gateway,
    port: fakePort([]),
    evidencePreflight: false,
    singleShot: false,
    budgetMs: 60
  })
  await assert.rejects(
    () => proposer.propose(makeInput()),
    (error: unknown) => {
      assert.ok(error instanceof LlmProposerError)
      assert.match((error as Error).message, /子代理超时（60ms）/)
      assert.doesNotMatch((error as Error).message, /cancelled|未正常完成/)
      return true
    }
  )
})

test('AgentProposer：用户取消（input.signal.aborted）仍报 作业已取消，不混为超时', async () => {
  const controller = new AbortController()
  const fetchImpl = ((url: string, init: { signal?: AbortSignal }) => {
    setTimeout(() => controller.abort(), 20)
    return (hangingFetch() as unknown as (u: string, i: { signal?: AbortSignal }) => Promise<Response>)(url, init)
  }) as unknown as typeof fetch
  const gateway = new LlmGateway({
    roles: { proposer: { baseUrl: 'http://fake.local/v1', apiKey: 'test-secret-key', model: 'mock' } },
    retry: { maxAttempts: 1, baseDelayMs: 1 },
    sleep: async () => {},
    fetchImpl
  })
  const proposer = new AgentProposer({
    gateway,
    port: fakePort([]),
    evidencePreflight: false,
    singleShot: false,
    budgetMs: 5000
  })
  await assert.rejects(
    () => proposer.propose({ ...makeInput(), signal: controller.signal }),
    (error: unknown) => {
      assert.ok(error instanceof LlmProposerError)
      assert.match((error as Error).message, /作业已取消/)
      return true
    }
  )
})

test('AgentProposer：连续两轮工具全失败触发 stalled 提前止损并记录 profile', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = scriptedGateway([
    toolCallResponse([{ id: 't1', name: 'delete_everything', args: {} }]),
    toolCallResponse([{ id: 't2', name: 'delete_everything', args: {} }]),
    finalResponse('[]')
  ])
  const proposer = new AgentProposer({
    gateway,
    port: fakePort(calls),
    evidencePreflight: false,
    singleShot: false,
    maxTurns: 5,
    maxStalledTurns: 2
  })
  await assert.rejects(
    () => proposer.propose(makeInput()),
    (error: unknown) => {
      assert.ok(error instanceof LlmProposerError)
      assert.match((error as Error).message, /stalled/)
      return true
    }
  )
  assert.deepEqual(calls, [], '越权工具不应真正执行')
  const profile = proposer.lastProfile()
  assert.ok(profile)
  assert.equal(profile.llmCalls, 2)
  assert.equal(profile.toolCalls, 2)
  assert.equal(profile.toolFailures, 2)
  assert.equal(profile.stalledTurns, 2)
})

test('AgentProposer：verifyJsonPatch 在无工具收答时拦截畸形 JSON 并追加反馈重试', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [finalResponse('not valid json'), finalResponse('{"checked":2,"changes":[]}')],
    bodies
  )
  const proposer = new AgentProposer({
    gateway,
    port: fakePort([]),
    evidencePreflight: false,
    singleShot: false,
    verifyJsonPatch: true,
    maxVerifyRetries: 2,
    maxTurns: 4
  })
  const changes = await proposer.propose(makeInput())
  assert.deepEqual(changes, [])
  assert.equal(bodies.length, 2)
  const secondMessages = (bodies[1] as { messages: Array<{ role: string; content: string }> }).messages
  assert.match(secondMessages.at(-1)?.content ?? '', /输出未通过 JSON 补丁校验/)
  const profile = proposer.lastProfile()
  assert.ok(profile)
  assert.equal(profile.verifyAttempts, 2)
})

test('AgentProposer：lastProfile 透传工具统计与缓存命中率', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const cachedToolResp = {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: '',
          tool_calls: [
            {
              id: 't1',
              type: 'function',
              function: { name: 'kb_lookup', arguments: JSON.stringify({ sessionId: 's1', query: '漂泊者' }) }
            }
          ]
        }
      }
    ],
    usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 75 } }
  }
  const cachedFinalResp = {
    choices: [{ finish_reason: 'stop', message: { content: '{"checked":2,"changes":[]}' } }],
    usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 75 } }
  }
  const gateway = scriptedGateway([cachedToolResp, cachedFinalResp])
  const proposer = new AgentProposer({
    gateway,
    port: fakePort(calls),
    evidencePreflight: false,
    singleShot: false,
    verifyJsonPatch: true,
    maxTurns: 4
  })
  const changes = await proposer.propose(makeInput())
  assert.deepEqual(changes, [])
  const profile = proposer.lastProfile()
  assert.ok(profile)
  assert.equal(profile.toolCalls, 1)
  assert.equal(profile.toolFailures, 0)
  assert.equal(profile.stalledTurns, 0)
  assert.equal(profile.verifyAttempts, 1)
  assert.equal(profile.cacheObservable, true)
  assert.equal(profile.cachedTokens, 150)
  assert.equal(profile.cacheHitRate, 0.75)
})

test('AgentProposer：预热探针 / 提议 / 裁断共用同一 system + 稳定前缀字节，单发上限自适应≥32k', async () => {
  const evidenceText = '【全片专名证据】\n卡提希娅 → 卡提希娅（官译）'
  const fullContext = {
    subtitleText: '【全片字幕（只读基线，紧凑格式）】\n#0 [00:01] 旧一\n#1 [00:02] 旧二',
    knowledgeGlossary: '【全片校准库命中规则（只读，必须遵守；错形 → 官方名）】\n展示 → 展示（官方）',
    overviewText: '【全片总纲与分块】',
    prefixHash: 'shared-hash',
    prefixTokens: 1200,
    evidenceText
  }
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      finalResponse('OK'),
      finalResponse('{"checked":2,"changes":[]}'),
      finalResponse(
        JSON.stringify({
          decision: 'override',
          accepted: [
            {
              cueIndex: 0,
              code: 'canonical_lost',
              justification: '普通名词用法',
              evidence: '源英文行：Hello world'
            }
          ],
          justification: '语义等价',
          evidence: 'Hello world'
        })
      )
    ],
    bodies
  )
  const proposer = new AgentProposer({
    gateway,
    port: fakePort([]),
    evidencePreflight: false,
    singleShot: true,
    singleShotMaxTokens: 65536
  })
  const warm = await proposer.warmPrefix({ fullContext, globalEvidenceText: evidenceText })
  assert.equal(warm.ok, true)
  await proposer.propose({
    mode: 'fix',
    round: 0,
    feedback: [],
    previousChanges: [],
    fullContext,
    globalEvidenceText: evidenceText,
    chunk: { ...makeInput().chunk, rulesText: '展示 → 展示（官方）' }
  })
  await proposer.adjudicate({ ...adjudicateInput(), fullContext, globalEvidenceText: evidenceText })

  const systemOf = (body: Record<string, unknown>): string =>
    (body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'system')?.content ?? ''
  const userOf = (body: Record<string, unknown>): string =>
    (body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'user')?.content ?? ''
  assert.equal(systemOf(bodies[0]), systemOf(bodies[1]), '预热探针与提议 system 必须逐字节一致')
  assert.equal(systemOf(bodies[1]), systemOf(bodies[2]), '裁断与提议 system 必须逐字节一致')
  const stable = userOf(bodies[0]).split('\n\n只回复 OK')[0]!
  assert.ok(stable.includes(evidenceText))
  assert.ok(stable.includes(fullContext.knowledgeGlossary))
  assert.equal(userOf(bodies[1]).split('\n【本块任务】')[0], stable, '提议 user 开头必须与探针稳定前缀逐字节一致')
  assert.equal(userOf(bodies[2]).split('\n\n【校验裁断】')[0], stable, '裁断 user 开头必须与探针稳定前缀逐字节一致')
  // 全局规则已在稳定前缀里，块内 rulesText 不再重复进动态尾。
  assert.doesNotMatch(userOf(bodies[1]), /校准库命中规则（本块已筛好/)
  // 单发输出上限：2 cue 自适应到 49152（原 32768 在长块上撞截断），不再固定 16000。
  assert.equal(bodies[1].max_tokens, 49152)
  assert.equal(proposer.lastProfile()?.singleShotMaxTokens, 49152)
  assert.equal(proposer.lastProfile()?.singleShotAttempts, 1)
  assert.ok((proposer.lastProfile()?.singleShotMs ?? -1) >= 0)
})

test('AgentProposer：single-shot 截断时先提额重试一次，成功则保持单发路径并如实计量截断请求用量', async () => {
  const truncated = {
    choices: [{ finish_reason: 'length', message: { content: '' } }],
    usage: { prompt_tokens: 14000, completion_tokens: 16000, prompt_tokens_details: { cached_tokens: 0 } }
  }
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway([truncated, finalResponse('{"checked":2,"changes":[]}')], bodies)
  const proposer = new AgentProposer({ gateway, port: fakePort([]), evidencePreflight: false, singleShot: true })
  const changes = await proposer.propose(makeInput())
  assert.deepEqual(changes, [])
  const profile = proposer.lastProfile()
  assert.equal(profile?.path, 'single-shot')
  assert.equal(profile?.singleShotAttempts, 2)
  assert.equal(profile?.singleShotMaxTokens, 65536)
  assert.equal(profile?.singleShotError, undefined)
  assert.equal(bodies[0]?.max_tokens, 49152)
  assert.equal(bodies[1]?.max_tokens, 65536)
  const usage = gateway.usage().proposer
  assert.equal(usage.promptTokens, 14020, '截断请求的 prompt 用量也必须计入（含 14000 冷缓存写入）')
  assert.equal(usage.errors, 1)
})

test('AgentProposer：single-shot 两次都截断才回退工具循环，并记录 attempts 与真实错误', async () => {
  const truncated = {
    choices: [{ finish_reason: 'length', message: { content: '' } }],
    usage: { prompt_tokens: 14000, completion_tokens: 16000, prompt_tokens_details: { cached_tokens: 0 } }
  }
  const gateway = scriptedGateway([truncated, truncated, finalResponse('[]')])
  const proposer = new AgentProposer({ gateway, port: fakePort([]), evidencePreflight: false, singleShot: true })
  const changes = await proposer.propose(makeInput())
  assert.deepEqual(changes, [])
  const profile = proposer.lastProfile()
  assert.equal(profile?.path, 'single-shot-fallback')
  assert.equal(profile?.singleShotAttempts, 2)
  assert.equal(profile?.singleShotMaxTokens, 65536)
  assert.match(profile?.singleShotError ?? '', /截断|truncated/i)
  assert.ok((profile?.singleShotMs ?? -1) >= 0)
  assert.equal(gateway.usage().proposer.errors, 2)
})

test('AgentProposer：音画证据开启时强制工具循环，并把模型调用映射为 MCP 媒体工具参数', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([
        { id: 'm1', name: 'extract_audio', args: { sessionId: 's1', start: '00:00:10.000', end: '00:00:15.000' } }
      ]),
      finalResponse('{"checked":2,"changes":[]}')
    ],
    bodies
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'media_audio_evidence') return { text: '听到 Hello world' }
      if (name === 'media_frame_evidence') return { text: '画面字幕：Hello world' }
      return {}
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_audio', 'extract_frames']
  })
  const changes = await proposer.propose({ ...makeInput(), round: 0 })

  assert.deepEqual(changes, [])
  assert.equal(proposer.lastProfile()?.path, 'agent', '有源媒体时不得走 single-shot 绕过媒体工具')
  assert.deepEqual(calls.map((call) => call.name), ['media_audio_evidence'])
  assert.deepEqual(calls[0]?.args, { path: '/tmp/source.mp4', startSeconds: 10, durationSeconds: 5 })
  const system = ((bodies[0] as { messages?: Array<{ role: string; content: string }> }).messages ?? [])
    .find((message) => message.role === 'system')?.content ?? ''
  assert.match(system, /extract_audio/)
  assert.match(system, /extract_frames/)
  // 音画规则只说明“可用、是否调用由模型自行判断”，不得加触发条件的强制引导。
  assert.match(system, /完全由你判断/)
  const mediaProfile = proposer.lastProfile()?.mediaCalls
  assert.equal(mediaProfile?.length, 1)
  assert.deepEqual(
    mediaProfile?.map((call) => [call.tool, call.available, call.startSeconds ?? call.times]),
    [['extract_audio', true, 10]]
  )
  const mediaUsage = proposer.usage().media
  assert.equal(mediaUsage?.calls, 1)
  assert.equal(mediaUsage?.available, 1)
  assert.equal(mediaUsage?.unavailable, 0)
  assert.equal(mediaUsage?.byTool.media_audio_evidence, undefined)
  assert.equal(mediaUsage?.byTool.extract_audio?.calls, 1)
})

test('AgentProposer：extract_audio 起止时间写反或相等时自动归一化，并逐次回调 onMediaCall', async () => {
  clearTermEvidenceCache()
  const runCase = async (start: string, end: string) => {
    const mediaArgs: Array<Record<string, unknown>> = []
    const gateway = scriptedGateway(
      [
        toolCallResponse([
          { id: 'm1', name: 'extract_audio', args: { sessionId: 's1', start, end } }
        ]),
        finalResponse('{"checked":2,"changes":[]}')
      ],
      []
    )
    const port: CalibToolPort = {
      async start() {},
      async callTool(_name: string, args: Record<string, unknown>) {
        mediaArgs.push(args)
        return { text: '听到 Hello world', available: true }
      },
      async close() {}
    }
    const callbacks: Array<{ chunkId: string; tool: string; startSeconds?: number; durationSeconds?: number }> = []
    const proposer = new AgentProposer({
      gateway,
      port,
      evidencePreflight: false,
      singleShot: true,
      mediaPath: '/tmp/source.mp4',
      evidenceTools: ['extract_audio'],
      onMediaCall: (chunkId, call) => {
        callbacks.push({ chunkId, tool: call.tool, startSeconds: call.startSeconds, durationSeconds: call.durationSeconds })
      }
    })
    const input = makeInput()
    await proposer.propose({ ...input, round: 0 })
    assert.equal(proposer.usage().media?.calls, 1)
    assert.equal(proposer.usage().media?.available, 1)
    assert.equal(proposer.usage().media?.unavailable, 0)
    return { mediaArgs, callbacks, chunkId: input.chunk.chunkId }
  }
  const reversed = await runCase('00:00:15.000', '00:00:10.000')
  assert.deepEqual(reversed.mediaArgs, [{ path: '/tmp/source.mp4', startSeconds: 10, durationSeconds: 5 }])
  assert.equal(reversed.callbacks.length, 1)
  assert.deepEqual(reversed.callbacks[0], {
    chunkId: reversed.chunkId,
    tool: 'extract_audio',
    startSeconds: 10,
    durationSeconds: 5
  })
  const equal = await runCase('00:00:20.000', '00:00:20.000')
  assert.deepEqual(equal.mediaArgs, [{ path: '/tmp/source.mp4', startSeconds: 20, durationSeconds: 5 }])
  assert.equal(equal.callbacks.length, 1)
  assert.deepEqual(equal.callbacks[0], {
    chunkId: equal.chunkId,
    tool: 'extract_audio',
    startSeconds: 20,
    durationSeconds: 5
  })
})

test('AgentProposer：音画证据返回不可用时仍回给模型，并在 usage/profile 记失败审计', async () => {
  clearTermEvidenceCache()
  const gateway = scriptedGateway(
    [
      toolCallResponse([
        { id: 'm1', name: 'extract_audio', args: { sessionId: 's1', start: '00:00:10.000', end: '00:00:15.000' } }
      ]),
      finalResponse('{"checked":2,"changes":[]}')
    ],
    []
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool() {
      return { available: false, text: '证据获取失败：ASR 401 Unauthorized' }
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_audio']
  })
  await proposer.propose({ ...makeInput(), round: 0 })
  const mediaUsage = proposer.usage().media
  assert.equal(mediaUsage?.calls, 1)
  assert.equal(mediaUsage?.available, 0)
  assert.equal(mediaUsage?.unavailable, 1)
  assert.match(mediaUsage?.lastError ?? '', /ASR 401/)
  assert.equal(proposer.lastProfile()?.mediaCalls?.[0]?.available, false)
})

test('AgentProposer：媒体模式预热与正式 agent 请求使用相同 system、tools 与稳定前缀', async () => {
  const evidenceText = '【全片专名证据】\n卡提希娅 → 卡提希娅（官译）'
  const fullContext = {
    subtitleText: '【全片字幕（只读基线，紧凑格式）】\n#0 [00:01] 旧一\n#1 [00:02] 旧二',
    knowledgeGlossary: '【全片校准库命中规则（只读，必须遵守；错形 → 官方名）】\n展示 → 展示（官方）',
    overviewText: '【全片总纲与分块】',
    prefixHash: 'media-shared-hash',
    prefixTokens: 1200,
    evidenceText
  }
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      finalResponse('OK'),
      toolCallResponse([
        { id: 'm1', name: 'extract_audio', args: { sessionId: 's1', start: '00:00:10.000', end: '00:00:15.000' } }
      ]),
      finalResponse('{"checked":2,"changes":[]}')
    ],
    bodies
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string) {
      return name === 'media_audio_evidence' ? { kind: 'audio', available: true, text: '听到 Hello world' } : {}
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_audio', 'extract_frames']
  })
  const warm = await proposer.warmPrefix({ fullContext, globalEvidenceText: evidenceText })
  assert.equal(warm.ok, true)
  await proposer.propose({
    mode: 'fix',
    round: 0,
    feedback: [],
    previousChanges: [],
    fullContext,
    globalEvidenceText: evidenceText,
    chunk: { ...makeInput().chunk, rulesText: '展示 → 展示（官方）' }
  })

  const systemOf = (body: Record<string, unknown>): string =>
    (body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'system')?.content ?? ''
  const userOf = (body: Record<string, unknown>): string =>
    (body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'user')?.content ?? ''
  const toolNames = (body: Record<string, unknown>): string[] =>
    ((body.tools as Array<{ function?: { name?: string } }>) ?? []).map((tool) => tool.function?.name ?? '')

  assert.equal(systemOf(bodies[0]), systemOf(bodies[1]), '媒体模式预热与正式 agent 请求 system 必须逐字节一致')
  assert.deepEqual(toolNames(bodies[0]), ['extract_audio', 'extract_frames'])
  assert.deepEqual(bodies[0].tools, bodies[1].tools, '预热与正式请求 tools 定义必须完全一致')
  const stable = userOf(bodies[0]).split('\n\n只回复 OK')[0]!
  assert.ok(stable.includes(evidenceText))
  assert.equal(userOf(bodies[1]).split('\n【本块任务】')[0], stable, '正式请求 user 开头必须与预热稳定前缀逐字节一致')
})

test('AgentProposer：媒体模式允许模型不调用音画工具直接结束，不强制纠偏', async () => {
  clearTermEvidenceCache()
  const bodies: Array<Record<string, unknown>> = []
  const mediaCalls: string[] = []
  const gateway = scriptedGateway(
    [
      finalResponse('{"checked":2,"changes":[]}')
    ],
    bodies
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string) {
      mediaCalls.push(name)
      return { kind: 'audio', available: true, text: '听到 Hello world' }
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_audio']
  })
  const changes = await proposer.propose({ ...makeInput(), round: 0 })
  assert.deepEqual(changes, [])
  assert.deepEqual(mediaCalls, [], '模型决定不看音画时不强制调用')
  assert.equal(bodies.length, 1, '模型给出最终结果即结束，不再追加纠偏轮')
  assert.equal(proposer.usage().media?.calls ?? 0, 0)
})

test('AgentProposer：媒体模式不拦截 kb/web 等非媒体工具，模型可自由决定调用顺序', async () => {
  clearTermEvidenceCache()
  const portCalls: string[] = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([{ id: 'k1', name: 'kb_lookup', args: { sessionId: 's1', query: '鸣潮' } }]),
      toolCallResponse([
        { id: 'm1', name: 'extract_audio', args: { sessionId: 's1', start: '00:00:04.000', end: '00:00:09.000' } }
      ]),
      finalResponse('{"checked":2,"changes":[]}')
    ],
    []
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string) {
      portCalls.push(name)
      return { kind: 'audio', available: true, text: '听到 Hello world' }
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_audio', 'kb_lookup']
  })
  const changes = await proposer.propose({ ...makeInput(), round: 0 })
  assert.deepEqual(changes, [])
  assert.deepEqual(portCalls, ['kb_lookup', 'media_audio_evidence'])
  assert.equal(proposer.usage().media?.calls, 1)
})

test('AgentProposer：音画证据可多次调用，重复媒体调用不被拦截', async () => {
  clearTermEvidenceCache()
  const portCalls: string[] = []
  const auditCalls: string[] = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([
        { id: 'm1', name: 'extract_audio', args: { sessionId: 's1', start: '00:00:10.000', end: '00:00:15.000' } }
      ]),
      toolCallResponse([
        { id: 'm2', name: 'extract_audio', args: { sessionId: 's1', start: '00:00:20.000', end: '00:00:25.000' } }
      ]),
      finalResponse('{"checked":2,"changes":[]}')
    ],
    []
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string) {
      portCalls.push(name)
      return { kind: 'audio', available: true, text: '听到 Hello world' }
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_audio'],
    onMediaCall: (_chunkId, call) => {
      auditCalls.push(call.tool)
    }
  })
  await proposer.propose({ ...makeInput(), round: 0 })
  assert.deepEqual(portCalls, ['media_audio_evidence', 'media_audio_evidence'])
  assert.deepEqual(auditCalls, ['extract_audio', 'extract_audio'])
  assert.equal(proposer.lastProfile()?.mediaCalls?.length, 2)
  assert.equal(proposer.usage().media?.calls, 2)
})

test('AgentProposer：extract_frames 时间列表映射为多次画面证据调用', async () => {
  clearTermEvidenceCache()
  const frameArgs: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([
        {
          id: 'm1',
          name: 'extract_frames',
          args: { sessionId: 's1', times: ['00:00:10.000', '00:00:12.500'] }
        }
      ]),
      finalResponse('{"checked":2,"changes":[]}')
    ],
    []
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool(name: string, args: Record<string, unknown>) {
      if (name === 'media_frame_evidence') frameArgs.push(args)
      return { kind: 'frame', available: true, text: '画面字幕：Hello world' }
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_frames']
  })
  await proposer.propose({ ...makeInput(), round: 0 })
  assert.deepEqual(frameArgs, [
    { path: '/tmp/source.mp4', startSeconds: 10 },
    { path: '/tmp/source.mp4', startSeconds: 12.5 }
  ])
  assert.equal(proposer.usage().media?.byTool.extract_frames?.calls, 1)
  assert.equal(proposer.usage().media?.byTool.extract_frames?.available, 1)
})

test('AgentProposer：音画结果回传前去掉本地源路径与多余元数据并截断长正文', async () => {
  clearTermEvidenceCache()
  const bodies: Array<Record<string, unknown>> = []
  const gateway = scriptedGateway(
    [
      toolCallResponse([
        { id: 'm1', name: 'extract_audio', args: { sessionId: 's1', start: '00:00:10.000', end: '00:00:15.000' } }
      ]),
      finalResponse('{"checked":2,"changes":[]}')
    ],
    bodies
  )
  const port: CalibToolPort = {
    async start() {},
    async callTool() {
      return {
        kind: 'audio',
        source: '/secret/local/source.mp4',
        startSeconds: 10,
        endSeconds: 15,
        available: true,
        text: `【音频证据】\n${'听'.repeat(2000)}`,
        provider: { mode: 'service', protocol: 'dashscope_native', model: 'qwen-audio', apiKey: 'should-not-leak' }
      }
    },
    async close() {}
  }
  const proposer = new AgentProposer({
    gateway,
    port,
    evidencePreflight: false,
    singleShot: true,
    mediaPath: '/tmp/source.mp4',
    evidenceTools: ['extract_audio']
  })
  await proposer.propose({ ...makeInput(), round: 0 })
  const secondMessages = (bodies[1] as { messages?: Array<{ role: string; content: string }> }).messages ?? []
  const toolMessage = secondMessages.find((message) => message.role === 'tool')?.content ?? ''
  assert.doesNotMatch(toolMessage, /secret\/local\/source/)
  assert.doesNotMatch(toolMessage, /should-not-leak/)
  assert.match(toolMessage, /"truncated":true/)
  assert.match(toolMessage, /"model":"qwen-audio"/)
  assert.ok(toolMessage.length < 2000, `瘦身后工具结果应明显变小，实际 ${toolMessage.length}`)
})


test('AgentProposer：全局证据 stats 接续 + singleShotMaxUnresolved 默认 4 门禁', async () => {
  // unresolved=3 <= 默认阈值 4：走快速 single-shot，且 evidenceStats() 返回真实 stats
  const g1 = scriptedGateway([finalResponse('{"checked":2,"changes":[]}')], [])
  const port: CalibToolPort = { async start() {}, async close() {}, async callTool() { return {} } }
  const p1 = new AgentProposer({ gateway: g1, port, evidencePreflight: true, singleShot: true })
  await p1.propose({
    ...makeInput(), round: 0, calibRound: 2,
    globalEvidenceText: '专名证据表\n- Foo → 未查证',
    globalEvidenceStats: { candidates: 10, kbHits: 6, webHits: 1, unresolved: 3 }
  })
  assert.equal(p1.lastProfile()?.path, 'single-shot')
  assert.deepEqual(p1.evidenceStats(), { candidates: 10, kbHits: 6, webHits: 1, unresolved: 3 })
  assert.equal(p1.lastProfile()?.unresolved, 3)

  // unresolved=5 > 4：不走 single-shot，进入带工具 agent 循环
  const bodies2: Array<Record<string, unknown>> = []
  const g2 = scriptedGateway([finalResponse('[]')], bodies2)
  const p2 = new AgentProposer({ gateway: g2, port, evidencePreflight: true, singleShot: true })
  await p2.propose({
    ...makeInput(), round: 0, calibRound: 2,
    globalEvidenceText: '专名证据表\n- Foo → 未查证',
    globalEvidenceStats: { candidates: 12, kbHits: 6, webHits: 1, unresolved: 5 }
  })
  assert.equal(p2.lastProfile()?.path, 'agent')
  assert.equal(p2.lastProfile()?.singleShotSkipped, 'unresolved_above_threshold')
})

test('AgentProposer：工具循环 web_search 的 maxResults 归一为 MCP limit 参数', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = scriptedGateway([
    toolCallResponse([{ id: 'w1', name: 'web_search', args: { sessionId: 's1', query: 'Foo', maxResults: 3 } }]),
    finalResponse('[]')
  ])
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      return { results: [] }
    }
  }
  const proposer = new AgentProposer({
    gateway, port, evidencePreflight: true, evidenceTools: ['web_search'], singleShot: false, maxTurns: 3
  })
  await proposer.propose(makeInput())
  const webCall = calls.find((c) => c.name === 'web_search')
  assert.ok(webCall, JSON.stringify(calls))
  assert.equal(webCall.args.limit, 3)
  assert.equal('maxResults' in webCall.args, false)
})
