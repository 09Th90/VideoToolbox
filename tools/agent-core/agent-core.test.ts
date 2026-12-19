// @version 4.26.1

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
  assert.deepEqual(response.usage, { promptTokens: 3, completionTokens: 4 })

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
