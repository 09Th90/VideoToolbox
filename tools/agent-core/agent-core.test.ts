
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AgentRuntime,
  EventStore,
  LlmError,
  McpHub,
  MockProvider,
  OpenAiCompatibleProvider,
  PolicyGuard,
  PolicyError,
  Telemetry,
  ToolRegistry,
  ToolScheduler,
  defineTool
} from '../../packages/agent-core/src/index'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('EventStore：JSONL 追加、按 run 回放、索引可从 JSONL 重建', () => {
  const dir = tempDir('vt-events-')
  const store = new EventStore(path.join(dir, 'events'))
  try {
    store.append({ runId: 'r1', type: 'run.started' })
    store.append({ runId: 'r1', type: 'turn.started', data: { turn: 1 } })
    store.append({ runId: 'r2', type: 'run.started' })
    assert.deepEqual(store.list('r1').map((event) => event.seq), [1, 2])
    assert.equal(store.list('r2').length, 1)

    fs.appendFileSync(path.join(dir, 'events.jsonl'), 'bad-json\n')
    const rebuilt = store.rebuildIndex()
    assert.equal(rebuilt.events, 3)
    assert.equal(rebuilt.badLines, 1)
    assert.equal(store.list('r1').length, 2)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ToolRegistry：JSON Schema 必填/类型/未知工具/未知参数拒绝', async () => {
  const tools = new ToolRegistry()
  tools.register(
    defineTool({
      name: 'echo',
      description: 'echo',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' }, n: { type: 'integer' } },
        required: ['text'],
        additionalProperties: false
      },
      handler: (args) => args
    })
  )
  const ctx = { runId: 'r', signal: new AbortController().signal }
  assert.equal((await tools.invoke('echo', { text: 'hi' }, ctx)).ok, true)

  const missing = await tools.invoke('echo', {}, ctx)
  assert.equal(missing.ok, false)
  assert.match(missing.error ?? '', /invalid_params.*text 必填/)

  const wrong = await tools.invoke('echo', { text: 1 }, ctx)
  assert.equal(wrong.ok, false)

  const extra = await tools.invoke('echo', { text: 'x', other: 1 }, ctx)
  assert.equal(extra.ok, false)

  const unknown = await tools.invoke('nope', {}, ctx)
  assert.equal(unknown.ok, false)
  assert.match(unknown.error ?? '', /未知工具/)
})

test('ToolScheduler：并行保序、串行、超时、重试、外部取消', async () => {
  const scheduler = new ToolScheduler()
  const parallel = await scheduler.schedule(
    [30, 10, 20].map((ms, index) => ({
      id: `t${index}`,
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, ms))
        return index
      }
    })),
    { concurrency: 3 }
  )
  assert.deepEqual(parallel.map((item) => item.value), [0, 1, 2])

  let active = 0
  let maxActive = 0
  await scheduler.schedule(
    [0, 1, 2, 3].map((index) => ({
      id: `s${index}`,
      run: async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 10))
        active -= 1
        return index
      }
    })),
    { mode: 'serial' }
  )
  assert.equal(maxActive, 1)

  const timeout = await scheduler.schedule([{ id: 'slow', run: () => new Promise(() => undefined) }], { timeoutMs: 30 })
  assert.equal(timeout[0].ok, false)
  assert.match(timeout[0].error ?? '', /超时/)

  let attempts = 0
  const retried = await scheduler.schedule(
    [
      {
        id: 'retry',
        run: async () => {
          attempts += 1
          if (attempts < 3) throw new Error('boom')
          return 'ok'
        }
      }
    ],
    { retries: 2 }
  )
  assert.equal(retried[0].ok, true)
  assert.equal(retried[0].attempts, 3)

  const controller = new AbortController()
  controller.abort()
  const cancelled = await scheduler.schedule([{ id: 'c', run: async () => 1 }], { signal: controller.signal })
  assert.equal(cancelled[0].ok, false)
  assert.equal(cancelled[0].error, 'cancelled')
})

test('PolicyGuard：allowlist / 调用预算 / 重复调用 / token 预算', () => {
  const guard = new PolicyGuard({ allowedTools: ['a'], maxToolCalls: 2, maxSameCall: 1, maxTokens: 10 })
  guard.checkTool('a', { x: 1 })
  assert.throws(() => guard.checkTool('a', { x: 1 }), (error: unknown) => (error as PolicyError).code === 'duplicate_call')
  guard.checkTool('a', { x: 2 })
  assert.throws(() => guard.checkTool('a', { x: 3 }), (error: unknown) => (error as PolicyError).code === 'tool_budget_exceeded')
  assert.throws(() => new PolicyGuard({ allowedTools: ['a'] }).checkTool('b', {}), /allowlist/)
  guard.recordTokens(5)
  assert.throws(() => guard.recordTokens(6), /token 预算/)
})

test('OpenAiCompatibleProvider：请求映射与 tool_calls 解析；HTTP 错误映射', async () => {
  let captured: { url: string; body: Record<string, unknown> } | null = null
  const fakeFetch = (async (url: string, init: RequestInit) => {
    captured = { url: String(url), body: JSON.parse(String(init.body)) as Record<string, unknown> }
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: 'thinking',
              tool_calls: [{ id: 'c1', function: { name: 'web_search', arguments: '{"query":"PGR"}' } }]
            }
          }
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4 }
      })
    }
  }) as unknown as typeof fetch
  const provider = new OpenAiCompatibleProvider({
    baseUrl: 'https://llm.example/v1/',
    apiKey: 'k',
    model: 'm',
    fetchImpl: fakeFetch
  })
  const response = await provider.complete({
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'x', name: 'web_search', arguments: { q: 1 } }] },
      { role: 'tool', toolCallId: 'x', content: 'result' }
    ],
    tools: [{ name: 'web_search', description: 'search', parameters: { type: 'object' } }]
  })
  assert.equal(captured?.url, 'https://llm.example/v1/chat/completions')
  assert.equal((captured?.body.messages as unknown[]).length, 3)
  assert.equal(response.toolCalls[0].name, 'web_search')
  assert.deepEqual(response.toolCalls[0].arguments, { query: 'PGR' })
  assert.deepEqual(response.usage, { promptTokens: 3, completionTokens: 4, cacheObservable: false })

  const failing = new OpenAiCompatibleProvider({
    baseUrl: 'https://llm.example/v1',
    apiKey: 'k',
    model: 'm',
    fetchImpl: (async () => ({ ok: false, status: 401, text: async () => 'unauthorized' })) as unknown as typeof fetch
  })
  await assert.rejects(() => failing.complete({ messages: [] }), (error: unknown) => (error as LlmError).code === 'http')
})

test('MockProvider：脚本耗尽后明确报错', async () => {
  const provider = new MockProvider([{ content: 'ok', toolCalls: [] }])
  assert.equal((await provider.complete({ messages: [] })).content, 'ok')
  await assert.rejects(() => provider.complete({ messages: [] }), /脚本已用完/)
})

test('McpHub：命名空间工具、调用、断线快照', async () => {
  const hub = new McpHub()
  let disconnected = false
  const client = {
    listTools: async () => [{ name: 'search', description: 's' }],
    callTool: async (name: string, args: unknown) => {
      if (disconnected) throw new Error('pipe closed')
      return { name, args }
    }
  }
  const snapshot = await hub.register('kb', client)
  assert.equal(snapshot.connected, true)
  assert.deepEqual(hub.toolNames(), ['kb.search'])
  assert.deepEqual(await hub.call('kb.search', { q: 'x' }), { name: 'search', args: { q: 'x' } })

  disconnected = true
  await assert.rejects(() => hub.call('kb.search', {}), /pipe closed/)
  assert.equal(hub.servers()[0].connected, false)
  assert.match(hub.servers()[0].lastError ?? '', /pipe closed/)
  await hub.close()
})

test('AgentRuntime：web_search → 结构化结果，事件与 tool 消息完整', async () => {
  const tools = new ToolRegistry()
  tools.register(
    defineTool({
      name: 'web_search',
      description: 'search',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      handler: async (args) => ({ query: (args as { query: string }).query, results: [{ title: 'PGR', url: 'https://example.com' }] })
    })
  )
  const provider = new MockProvider([
    { content: '', toolCalls: [{ id: 'c1', name: 'web_search', arguments: { query: 'PGR' } }] },
    { content: JSON.stringify({ summary: 'found 1' }), toolCalls: [] }
  ])
  const telemetry = new Telemetry()
  const runtime = new AgentRuntime({ provider, tools, telemetry, policy: new PolicyGuard({ maxToolCalls: 2 }) })
  const result = await runtime.run({ runId: 'run-1', messages: [{ role: 'user', content: '查 PGR' }] })

  assert.equal(result.status, 'completed')
  const toolMessage = result.messages.find((message) => message.role === 'tool')
  assert.ok(toolMessage)
  assert.equal(JSON.parse(toolMessage!.content).output.results[0].title, 'PGR')
  assert.deepEqual(
    result.events.map((event) => event.type),
    ['run.started', 'turn.started', 'assistant.message', 'tool.called', 'tool.result', 'turn.finished', 'turn.started', 'assistant.message', 'turn.finished', 'run.finished']
  )
  assert.equal(result.events[0].seq, 1)
  assert.equal(result.events.at(-1)?.seq, result.events.length)
  assert.equal(telemetry.snapshot().counters['tool.calls'], 1)
})

test('AgentRuntime：外部取消 → cancelled 且不发下一 turn', async () => {
  const tools = new ToolRegistry()
  const controller = new AbortController()
  const provider = new MockProvider([
    (request) =>
      new Promise((_, reject) => {
        request.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        controller.abort()
      })
  ])
  const runtime = new AgentRuntime({ provider, tools })
  const result = await runtime.run({ runId: 'run-cancel', messages: [{ role: 'user', content: 'x' }], signal: controller.signal })
  assert.equal(result.status, 'cancelled')
  assert.equal(result.events.at(-1)?.type, 'run.cancelled')
})

test('AgentRuntime：超过最大轮次返回 max-turns', async () => {
  const tools = new ToolRegistry()
  tools.register(
    defineTool({
      name: 'noop',
      description: 'noop',
      parameters: { type: 'object' },
      handler: async () => 'ok'
    })
  )
  const provider = new MockProvider(
    Array.from({ length: 3 }, (_, index) => ({
      content: '',
      toolCalls: [{ id: `c${index}`, name: 'noop', arguments: {} }]
    }))
  )
  const runtime = new AgentRuntime({ provider, tools, maxTurns: 2 })
  const result = await runtime.run({ runId: 'run-max', messages: [] })
  assert.equal(result.status, 'max-turns')
  assert.equal(result.events.at(-1)?.type, 'run.finished')
})

test('AgentRuntime：最后一轮强制禁工具收答，不再把预算花光判 max-turns', async () => {
  const tools = new ToolRegistry()
  tools.register(
    defineTool({
      name: 'noop',
      description: 'noop',
      parameters: { type: 'object' },
      handler: async () => 'ok'
    })
  )
  const seenToolCounts: number[] = []
  const provider = new MockProvider([
    { content: '', toolCalls: [{ id: 'c1', name: 'noop', arguments: {} }] },
    (request) => {
      seenToolCounts.push(request.tools.length)
      return { content: '最终答案', toolCalls: [] }
    }
  ])
  const runtime = new AgentRuntime({ provider, tools, maxTurns: 2 })
  const result = await runtime.run({ runId: 'run-final-turn', messages: [] })

  assert.equal(result.status, 'completed')
  assert.deepEqual(seenToolCounts, [0], '最后一轮必须不暴露任何工具')
  assert.equal(result.messages.at(-1)?.content, '最终答案')
})

test('AgentRuntime：cacheStablePrefix 末轮保留同一 tools 清单且不清理历史 tool 输出', async () => {
  const tools = new ToolRegistry()
  tools.register(
    defineTool({
      name: 'read_blob',
      description: 'read big blob',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: async (args) => ({ id: (args as { id: string }).id, text: 'A'.repeat(400) })
    })
  )
  const seenToolCounts: number[] = []
  const seenToolContents: string[][] = []
  const provider = new MockProvider([
    { content: '', toolCalls: [{ id: 'c1', name: 'read_blob', arguments: { id: '1' } }] },
    { content: '', toolCalls: [{ id: 'c2', name: 'read_blob', arguments: { id: '2' } }] },
    (request) => {
      seenToolCounts.push(request.tools?.length ?? 0)
      seenToolContents.push(request.messages.filter((m) => m.role === 'tool').map((m) => m.content))
      return { content: '完成', toolCalls: [] }
    }
  ])
  const runtime = new AgentRuntime({
    provider,
    tools,
    maxTurns: 3,
    cacheStablePrefix: true,
    context: { maxToolOutputChars: 240, compactThresholdChars: 300, keepRecentToolTurns: 1 }
  })
  const result = await runtime.run({
    runId: 'run-cache-stable',
    messages: [
      { role: 'system', content: 'SYSTEM_PREFIX' },
      { role: 'user', content: '读取两段内容' }
    ]
  })

  assert.equal(result.status, 'completed')
  assert.deepEqual(seenToolCounts, [1], '末轮必须保留与前面一致的 tools 清单')
  assert.equal(result.events.some((e) => e.type === 'context.pruned'), false, '缓存安全模式不得清理历史 tool 输出')
  assert.ok(seenToolContents[0]?.every((content) => !content.includes('已清理历史工具输出')))
  assert.ok(seenToolContents[0]?.every((content) => content.includes('"truncated":true')))
  assert.equal(result.messages[0]?.content, 'SYSTEM_PREFIX')
})

test('AgentRuntime：PolicyGuard 拒绝（越权/同参重复）以工具错误回给模型，不终止整次运行', async () => {
  const tools = new ToolRegistry()
  let handlerCalls = 0
  tools.register(
    defineTool({
      name: 'web_search',
      description: 'search',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      handler: async (args) => {
        handlerCalls += 1
        return { query: (args as { query: string }).query }
      }
    })
  )
  const provider = new MockProvider([
    {
      content: '',
      toolCalls: [
        { id: 'c1', name: 'web_search', arguments: { query: 'PGR' } },
        { id: 'c2', name: 'web_search', arguments: { query: 'PGR' } },
        { id: 'c3', name: 'delete_everything', arguments: { all: true } }
      ]
    },
    { content: '基于已有证据作答', toolCalls: [] }
  ])
  const runtime = new AgentRuntime({
    provider,
    tools,
    policy: new PolicyGuard({ allowedTools: ['web_search'], maxToolCalls: 4, maxSameCall: 1 })
  })
  const result = await runtime.run({ runId: 'run-policy', messages: [{ role: 'user', content: '查 PGR' }] })

  assert.equal(result.status, 'completed')
  assert.equal(handlerCalls, 1, '同参重复与未授权工具都不应真正执行')
  const toolMessages = result.messages.filter((message) => message.role === 'tool')
  assert.equal(toolMessages.length, 3)
  const rejected = toolMessages.map((message) => JSON.parse(message.content) as { ok: boolean; error?: string })
  assert.equal(rejected[0]!.ok, true)
  assert.equal(rejected[1]!.ok, false)
  assert.match(rejected[1]!.error ?? '', /重复/)
  assert.equal(rejected[2]!.ok, false)
  assert.match(rejected[2]!.error ?? '', /白名单|工具/)
  assert.equal(result.messages.at(-1)?.content, '基于已有证据作答')
})

test('AgentRuntime：单条工具输出截断 + 超阈值清理旧工具输出且不动开头前缀', async () => {
  const tools = new ToolRegistry()
  tools.register(
    defineTool({
      name: 'read_blob',
      description: 'read big blob',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: async (args) => ({ id: (args as { id: string }).id, text: 'A'.repeat(400) })
    })
  )
  const provider = new MockProvider([
    { content: '', toolCalls: [{ id: 'c1', name: 'read_blob', arguments: { id: '1' } }] },
    { content: '', toolCalls: [{ id: 'c2', name: 'read_blob', arguments: { id: '2' } }] },
    { content: '', toolCalls: [{ id: 'c3', name: 'read_blob', arguments: { id: '3' } }] },
    { content: '完成', toolCalls: [] }
  ])
  const runtime = new AgentRuntime({
    provider,
    tools,
    maxTurns: 5,
    context: {
      maxToolOutputChars: 240,
      compactThresholdChars: 300,
      keepRecentToolTurns: 1
    }
  })
  const result = await runtime.run({
    runId: 'run-ctx',
    messages: [
      { role: 'system', content: 'SYSTEM_PREFIX' },
      { role: 'user', content: '读取三段内容' }
    ]
  })

  assert.equal(result.status, 'completed')
  assert.equal(result.messages[0]?.content, 'SYSTEM_PREFIX')
  assert.equal(result.messages[1]?.content, '读取三段内容')
  const toolMessages = result.messages.filter((m) => m.role === 'tool')
  assert.equal(toolMessages.length, 3)
  assert.match(toolMessages[0]!.content, /已清理历史工具输出.*c1/)
  assert.match(toolMessages[1]!.content, /已清理历史工具输出.*c2/)
  assert.match(toolMessages[2]!.content, /"truncated":true/)
  assert.ok(result.events.some((e) => e.type === 'context.pruned'))
})

test('AgentRuntime：连续全失败触发 stalled 提前止损并记录用量与缓存命中率', async () => {
  const tools = new ToolRegistry()
  tools.register(
    defineTool({
      name: 'boom',
      description: 'always fail',
      parameters: { type: 'object' },
      handler: async () => {
        throw new Error('执行失败')
      }
    })
  )
  const provider = new MockProvider([
    {
      content: '',
      toolCalls: [{ id: 'c1', name: 'boom', arguments: {} }],
      usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 60, cacheObservable: true }
    },
    {
      content: '',
      toolCalls: [{ id: 'c2', name: 'boom', arguments: {} }],
      usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 80, cacheObservable: true }
    },
    { content: '不应该走到这里', toolCalls: [] }
  ])
  const telemetry = new Telemetry()
  const runtime = new AgentRuntime({ provider, tools, telemetry, maxTurns: 5, maxStalledTurns: 2 })
  const result = await runtime.run({ runId: 'run-stall', messages: [{ role: 'user', content: '试一下' }] })

  assert.equal(result.status, 'stalled')
  assert.ok(result.events.some((e) => e.type === 'run.stalled'))
  assert.equal(result.usage?.llmCalls, 2)
  assert.equal(result.usage?.toolCalls, 2)
  assert.equal(result.usage?.toolFailures, 2)
  assert.equal(result.usage?.stalledTurns, 2)
  assert.equal(result.usage?.promptTokens, 200)
  assert.equal(result.usage?.completionTokens, 40)
  assert.equal(result.usage?.cachedTokens, 140)
  assert.equal(result.usage?.cacheObservable, true)
  assert.equal(result.usage?.cacheHitRate, 0.7)
  assert.deepEqual(telemetry.snapshot().histograms['llm.cached_tokens'], [60, 80])
})

test('AgentRuntime：独立验收拒绝过早收答，追加反馈到末尾直至通过', async () => {
  const tools = new ToolRegistry()
  const seenLastContents: string[] = []
  const provider = new MockProvider([
    { content: '草稿答案', toolCalls: [] },
    (req) => {
      seenLastContents.push(req.messages.at(-1)?.content ?? '')
      return { content: '附带证据的最终答案', toolCalls: [] }
    }
  ])
  let attempts = 0
  const runtime = new AgentRuntime({
    provider,
    tools,
    maxTurns: 4,
    maxVerifyRetries: 2,
    verifier: ({ assistantContent }) => {
      attempts += 1
      if (!assistantContent.includes('证据')) {
        return { ok: false, feedback: '缺少可核查的证据' }
      }
      return { ok: true }
    }
  })
  const result = await runtime.run({ runId: 'run-verify', messages: [{ role: 'user', content: '完成任务' }] })

  assert.equal(result.status, 'completed')
  assert.equal(attempts, 2)
  assert.equal(result.usage?.verifyAttempts, 2)
  assert.match(seenLastContents[0] ?? '', /独立审查未通过：缺少可核查的证据/)
  assert.equal(result.messages.at(-1)?.content, '附带证据的最终答案')
  assert.deepEqual(
    result.events.filter((e) => e.type.startsWith('verify.')).map((e) => e.type),
    ['verify.started', 'verify.finished', 'verify.started', 'verify.finished']
  )
})

test('AgentRuntime：独立验收耗尽重试次数时返回 failed', async () => {
  const tools = new ToolRegistry()
  const provider = new MockProvider([
    { content: '仍无证据', toolCalls: [] },
    { content: '还是无证据', toolCalls: [] }
  ])
  const runtime = new AgentRuntime({
    provider,
    tools,
    maxTurns: 4,
    maxVerifyRetries: 2,
    verifier: () => ({ ok: false, feedback: '测试未通过' })
  })
  const result = await runtime.run({ runId: 'run-verify-fail', messages: [{ role: 'user', content: '完成' }] })
  assert.equal(result.status, 'failed')
  assert.match(result.error ?? '', /测试未通过/)
  assert.equal(result.usage?.verifyAttempts, 2)
})
