
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CAPABILITIES,
  LlmGateway,
  LlmGatewayError,
  OpenAiCompatibleProvider,
  classifyLlmFailure,
  parseRetryAfter,
  type LlmStreamChunk
} from '../../packages/agent-core/src/index'

interface Captured {
  url: string
  body: Record<string, unknown>
}

function mockFetch(handler: (call: Captured, index: number) => Response | Promise<Response>) {
  const calls: Captured[] = []
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    calls.push({ url: String(url), body })
    return handler({ url: String(url), body }, calls.length - 1)
  }) as typeof fetch
  return { impl, calls }
}

function jsonResponse(payload: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function okResponse(content = 'ok', usage = { prompt_tokens: 10, completion_tokens: 5 }) {
  return jsonResponse({ choices: [{ message: { content }, finish_reason: 'stop' }], usage })
}

const ROLE = { baseUrl: 'https://llm.example/v1', apiKey: 'sk-secret-123456', model: 'model-a' }

test('请求映射：max_tokens/response_format/parallel_tool_calls/角色默认值', async () => {
  const { impl, calls } = mockFetch(() => okResponse())
  const gateway = new LlmGateway({
    roles: { proposer: { ...ROLE, temperature: 0.2, maxTokens: 4096, timeoutMs: 5000 } },
    fetchImpl: impl
  })
  await gateway.complete('proposer', {
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'kb_lookup', description: 'd', parameters: { type: 'object' } }],
    responseFormat: 'json_schema',
    jsonSchema: { name: 'changes', schema: { type: 'array' }, strict: true },
    parallelToolCalls: false
  })
  const body = calls[0].body
  assert.equal(body.model, 'model-a')
  assert.equal(body.temperature, 0.2)
  assert.equal(body.max_tokens, 4096)
  assert.equal(body.parallel_tool_calls, false)
  assert.deepEqual(body.response_format, {
    type: 'json_schema',
    json_schema: { name: 'changes', schema: { type: 'array' }, strict: true }
  })
  assert.ok(Array.isArray(body.tools))
})

test('端点拒绝过大的 max_tokens：自动减半重试并记住上限（不改设置）', async () => {
  const { impl, calls } = mockFetch((call) => {
    const max = Number(call.body.max_tokens)
    if (max > 32768) {
      return jsonResponse({ error: { message: 'Range of max_tokens should be [1, 32768]' } }, 400)
    }
    return okResponse('done')
  })
  const gateway = new LlmGateway({
    roles: { proposer: { ...ROLE, maxTokens: 393216 } },
    fetchImpl: impl
  })
  const first = await gateway.complete('proposer', { messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(first.content, 'done')
  assert.deepEqual(
    calls.map((call) => call.body.max_tokens),
    [393216, 196608, 98304, 49152, 24576],
    '393216 逐次减半直到 24576（≤ 32768）'
  )
  // 后续请求直接按端点接受的上限发送，不再从 393216 重新试探
  await gateway.complete('proposer', { messages: [{ role: 'user', content: 'hi2' }] })
  assert.equal(calls.at(-1)?.body.max_tokens, 24576)
})

test('能力矩阵：显式 tools=false 剥离工具；jsonSchema=false 降级 json_object', async () => {
  const { impl, calls } = mockFetch(() => okResponse())
  const gateway = new LlmGateway({
    roles: {
      a: { ...ROLE, capabilities: { tools: false } },
      b: { ...ROLE, capabilities: { jsonSchema: false } }
    },
    fetchImpl: impl
  })
  await gateway.complete('a', {
    messages: [],
    tools: [{ name: 't', description: 'd', parameters: {} }],
    parallelToolCalls: true
  })
  assert.equal(calls[0].body.tools, undefined)
  assert.equal(calls[0].body.parallel_tool_calls, undefined)
  await gateway.complete('b', { messages: [], responseFormat: 'json_schema', jsonSchema: { name: 'n', schema: {} } })
  assert.deepEqual(calls[1].body.response_format, { type: 'json_object' })
  assert.equal(gateway.capabilitiesFor('a').tools, false)
  assert.equal(gateway.capabilitiesFor('b').jsonSchema, false)
})

test('能力探测：400 tools unsupported → 自动降级并重试成功', async () => {
  const { impl, calls } = mockFetch((_call, index) =>
    index === 0
      ? jsonResponse({ error: { message: 'tools is not supported by this model' } }, 400)
      : okResponse()
  )
  const gateway = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: impl })
  const response = await gateway.complete('proposer', {
    messages: [],
    tools: [{ name: 't', description: 'd', parameters: {} }]
  })
  assert.equal(response.content, 'ok')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.tools, undefined)
  assert.equal(gateway.capabilitiesFor('proposer').tools, false)
})

test('错误分类：429/402/context/inspection/truncated/invalid_json/cancelled', async () => {
  assert.equal(classifyLlmFailure(429, 'slow down', 2000).kind, 'rate_limit')
  assert.equal(classifyLlmFailure(429, 'slow down', 2000).retryAfterMs, 2000)
  assert.equal(classifyLlmFailure(402, 'quota exhausted').kind, 'quota_exhausted')
  assert.equal(classifyLlmFailure(400, 'maximum context length exceeded').kind, 'context_overflow')
  assert.equal(classifyLlmFailure(400, 'data_inspection_failed').kind, 'content_inspection')
  assert.equal(classifyLlmFailure(500, 'boom').retryable, true)
  assert.equal(classifyLlmFailure(400, 'bad request').retryable, false)
  assert.equal(parseRetryAfter('2'), 2000)
  assert.equal(parseRetryAfter(null), undefined)

  const truncated = mockFetch(() =>
    jsonResponse({ choices: [{ message: { content: 'half' }, finish_reason: 'length' }] })
  )
  const provider = new OpenAiCompatibleProvider({ ...ROLE, fetchImpl: truncated.impl })
  await assert.rejects(
    () => provider.complete({ messages: [] }),
    (error: unknown) => error instanceof LlmGatewayError && error.kind === 'truncated'
  )

  const badJson = mockFetch(() => new Response('not json', { status: 200 }))
  const provider2 = new OpenAiCompatibleProvider({ ...ROLE, fetchImpl: badJson.impl })
  await assert.rejects(
    () => provider2.complete({ messages: [] }),
    (error: unknown) => error instanceof LlmGatewayError && error.kind === 'invalid_json'
  )

  const aborted = mockFetch(() => {
    throw new DOMException('aborted', 'AbortError')
  })
  const provider3 = new OpenAiCompatibleProvider({ ...ROLE, fetchImpl: aborted.impl })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => provider3.complete({ messages: [], signal: controller.signal }),
    (error: unknown) => error instanceof LlmGatewayError && error.kind === 'cancelled'
  )
})

test('重试：429 退避后成功；超过上限抛出；重试计数入计量', async () => {
  const delays: number[] = []
  const { impl, calls } = mockFetch((_call, index) =>
    index < 2 ? jsonResponse({ error: 'rate limited' }, 429, { 'retry-after': '1' }) : okResponse()
  )
  const gateway = new LlmGateway({
    roles: { proposer: ROLE },
    fetchImpl: impl,
    retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 100 },
    sleep: async (ms) => {
      delays.push(ms)
    },
    random: () => 0
  })
  const response = await gateway.complete('proposer', { messages: [] })
  assert.equal(response.content, 'ok')
  assert.equal(calls.length, 3)
  assert.equal(delays.length, 2)
  assert.ok(delays[0] >= 1000) // 尊重 Retry-After
  assert.equal(gateway.usage().proposer.retries, 2)

  const always429 = mockFetch(() => jsonResponse({ error: 'rate limited' }, 429))
  const gateway2 = new LlmGateway({
    roles: { proposer: ROLE },
    fetchImpl: always429.impl,
    retry: { maxAttempts: 2, baseDelayMs: 1 },
    sleep: async () => {}
  })
  await assert.rejects(
    () => gateway2.complete('proposer', { messages: [] }),
    (error: unknown) => error instanceof LlmGatewayError && error.kind === 'rate_limit'
  )
  assert.equal(always429.calls.length, 2)
})

test('preflight：额度/限流拦截，其它失败放行', async () => {
  const quota = mockFetch(() => jsonResponse({ error: 'insufficient quota' }, 402))
  const gateway = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: quota.impl, retry: { maxAttempts: 1 } })
  const blocked = await gateway.preflight('proposer')
  assert.equal(blocked.ok, false)
  assert.equal(blocked.kind, 'quota_exhausted')

  const ok = mockFetch(() => okResponse('pong', { prompt_tokens: 1, completion_tokens: 1 }))
  const gateway2 = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: ok.impl })
  assert.equal((await gateway2.preflight('proposer')).ok, true)

  const inspection = mockFetch(() => jsonResponse({ error: 'data_inspection_failed' }, 400))
  const gateway3 = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: inspection.impl, retry: { maxAttempts: 1 } })
  const passed = await gateway3.preflight('proposer')
  assert.equal(passed.ok, true)
  assert.equal(passed.kind, 'content_inspection')
})

test('计量与脱敏：token 聚合；错误消息不含密钥', async () => {
  const { impl } = mockFetch(() => okResponse('ok', { prompt_tokens: 100, completion_tokens: 20 }))
  const gateway = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: impl })
  await gateway.complete('proposer', { messages: [] })
  await gateway.complete('proposer', { messages: [] })
  const usage = gateway.usage().proposer
  assert.equal(usage.requests, 2)
  assert.equal(usage.promptTokens, 200)
  assert.equal(usage.completionTokens, 40)

  const leaking = mockFetch(() => jsonResponse({ error: { message: `invalid key sk-secret-123456` } }, 401))
  const gateway2 = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: leaking.impl, retry: { maxAttempts: 1 } })
  await assert.rejects(
    () => gateway2.complete('proposer', { messages: [] }),
    (error: unknown) => !(error as Error).message.includes('sk-secret-123456') && (error as Error).message.includes('***')
  )
})

test('角色路由：不同角色不同模型/端点', async () => {
  const { impl, calls } = mockFetch(() => okResponse())
  const gateway = new LlmGateway({
    roles: {
      proposer: { ...ROLE, model: 'model-proposer' },
      reviewer: { ...ROLE, baseUrl: 'https://other.example/v1', model: 'model-reviewer' }
    },
    fetchImpl: impl
  })
  await gateway.complete('proposer', { messages: [] })
  await gateway.complete('reviewer', { messages: [] })
  assert.equal(calls[0].body.model, 'model-proposer')
  assert.equal(calls[1].body.model, 'model-reviewer')
  assert.ok(calls[1].url.startsWith('https://other.example/v1'))
})

test('流式：SSE 文本增量 + tool_call 分片重组 + usage + done', async () => {
  const frag1 = JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'kb_lookup', arguments: '{"q"' } }] } }]
  })
  const frag2 = JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"PGR"}' } }] } }] })
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: '你' } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: '好' } }] })}`,
    `data: ${frag1}`,
    `data: ${frag2}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}`,
    'data: [DONE]'
  ].join('\n\n')
  const streamFetch = (async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`${sse}\n\n`))
          controller.close()
        }
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    )) as typeof fetch
  const provider = new OpenAiCompatibleProvider({ ...ROLE, fetchImpl: streamFetch })
  const chunks: LlmStreamChunk[] = []
  for await (const chunk of provider.stream({ messages: [] })) chunks.push(chunk)
  const text = chunks
    .filter((chunk) => chunk.type === 'text')
    .map((chunk) => (chunk as { text: string }).text)
    .join('')
  assert.equal(text, '你好')
  const done = chunks[chunks.length - 1]
  assert.equal(done.type, 'done')
  const response = (done as { response: { content: string; toolCalls: Array<{ name: string; arguments: unknown }>; usage?: unknown } }).response
  assert.equal(response.content, '你好')
  assert.equal(response.toolCalls.length, 1)
  assert.equal(response.toolCalls[0].name, 'kb_lookup')
  assert.deepEqual(response.toolCalls[0].arguments, { q: 'PGR' })
  assert.deepEqual(response.usage, { promptTokens: 10, completionTokens: 5, cacheObservable: false })
})

test('流式降级：capabilities.stream=false 走 complete 合成 chunks', async () => {
  const { impl } = mockFetch(() => okResponse('降级'))
  const gateway = new LlmGateway({
    roles: { proposer: { ...ROLE, capabilities: { stream: false } } },
    fetchImpl: impl
  })
  const chunks: LlmStreamChunk[] = []
  for await (const chunk of gateway.stream('proposer', { messages: [] })) chunks.push(chunk)
  assert.equal(chunks[chunks.length - 1].type, 'done')
  assert.equal(gateway.capabilitiesFor('proposer').stream, false)
  assert.deepEqual(DEFAULT_CAPABILITIES, {
    tools: true,
    parallelToolCalls: true,
    jsonSchema: true,
    stream: true,
    thinking: true,
    enableThinking: true,
    reasoningEffort: true
  })
})

test('thinking 按角色下发：false 发 enable_thinking:false；true 发 enable_thinking:true + reasoning_effort 且省略 temperature', async () => {
  const { impl, calls } = mockFetch(() => okResponse())
  const gateway = new LlmGateway({
    roles: {
      off: { ...ROLE, temperature: 0.1, thinking: false },
      on: { ...ROLE, temperature: 0.1, thinking: true, reasoningEffort: 'low' }
    },
    fetchImpl: impl
  })
  await gateway.complete('off', { messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(calls[0].body.enable_thinking, false)
  assert.equal(calls[0].body.temperature, 0.1)
  assert.equal(calls[0].body.reasoning_effort, undefined)

  await gateway.complete('on', { messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(calls[1].body.enable_thinking, true)
  assert.equal(calls[1].body.reasoning_effort, 'low')
  assert.equal(calls[1].body.temperature, undefined, '开启思考时省略 temperature（部分端点要求 temperature=1）')
})

test('thinking 能力探测：400 报 enable_thinking 不支持 → 只剥离开关，保留 reasoning_effort', async () => {
  const { impl, calls } = mockFetch((_call, index) =>
    index === 0
      ? jsonResponse({ error: { message: 'enable_thinking is not supported by this model' } }, 400)
      : okResponse()
  )
  const gateway = new LlmGateway({
    roles: { proposer: { ...ROLE, thinking: true, reasoningEffort: 'medium' } },
    fetchImpl: impl
  })
  const response = await gateway.complete('proposer', { messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(response.content, 'ok')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].body.enable_thinking, true)
  assert.equal(calls[1].body.enable_thinking, undefined)
  assert.equal(calls[1].body.reasoning_effort, 'medium')
  assert.equal(gateway.capabilitiesFor('proposer').thinking, true)
  assert.equal(gateway.capabilitiesFor('proposer').enableThinking, false)
})

test('usage 归一化：completion_tokens_details.reasoning_tokens → reasoningTokens 并累计到网关计量', async () => {
  const { impl } = mockFetch(() =>
    okResponse('ok', { prompt_tokens: 10, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 30 } })
  )
  const gateway = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: impl })
  const response = await gateway.complete('proposer', { messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(response.usage?.reasoningTokens, 30)
  assert.equal(gateway.usage().proposer?.reasoningTokens, 30)
})

test('网络错误（fetch failed）现在可重试：自动重试成功并计入 retries', async () => {
  const { impl, calls } = mockFetch((_call, index) => {
    if (index === 0) throw new TypeError('fetch failed')
    return okResponse('recovered')
  })
  const gateway = new LlmGateway({
    roles: { proposer: ROLE },
    fetchImpl: impl,
    retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 },
    sleep: async () => {},
    random: () => 0
  })
  const response = await gateway.complete('proposer', { messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(response.content, 'recovered')
  assert.equal(calls.length, 2)
  assert.equal(gateway.usage().proposer?.retries, 1)
  assert.equal(gateway.usage().proposer?.errors, 1)
  assert.equal(gateway.usage().proposer?.requests, 2)
})

test('截断错误携带真实 usage：网关计量输入/输出 token，不丢缓存写入成本', async () => {
  const { impl } = mockFetch(() =>
    jsonResponse({
      choices: [{ message: { content: '' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 14000, completion_tokens: 16000, prompt_tokens_details: { cached_tokens: 0 } }
    })
  )
  const gateway = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: impl })
  await assert.rejects(
    () => gateway.complete('proposer', { messages: [{ role: 'user', content: 'hi' }] }),
    (error: unknown) => error instanceof LlmGatewayError && error.kind === 'truncated'
  )
  const usage = gateway.usage().proposer
  assert.equal(usage?.promptTokens, 14000)
  assert.equal(usage?.completionTokens, 16000)
  assert.equal(usage?.errors, 1)
})

test('用量计量：记录平台实际服务模型与按模型 token；超时无 usage 单列为未回收请求', async () => {
  const { impl } = mockFetch((_call, index) => {
    if (index === 0) {
      return jsonResponse({
        model: 'served-model-b',
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80 } }
      })
    }
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  })
  const gateway = new LlmGateway({ roles: { proposer: ROLE }, fetchImpl: impl, retry: { maxAttempts: 1 } })
  const response = await gateway.complete('proposer', { messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(response.model, 'served-model-b')
  await assert.rejects(
    () => gateway.complete('proposer', { messages: [{ role: 'user', content: 'again' }] }),
    (error: unknown) => error instanceof LlmGatewayError && error.kind === 'timeout'
  )
  const usage = gateway.usage().proposer
  assert.equal(usage?.requests, 2)
  assert.equal(usage?.completedRequests, 1)
  assert.equal(usage?.timeouts, 1)
  assert.equal(usage?.unaccountedTimeouts, 1)
  assert.deepEqual(usage?.servedModels, { 'served-model-b': 1 })
  assert.equal(usage?.byModel?.['served-model-b']?.requests, 1)
  assert.equal(usage?.byModel?.['served-model-b']?.promptTokens, 100)
  assert.equal(usage?.byModel?.['served-model-b']?.cachedPromptTokens, 80)
  assert.equal(usage?.byModel?.['model-a']?.timeouts, 1)
  assert.equal(usage?.byModel?.['model-a']?.unaccountedTimeouts, 1)
})

test('思考强度：xhigh/max 原样下发，不压成 high；thinking=false 时不发 effort', async () => {
  const { impl, calls } = mockFetch(() => okResponse())
  const gateway = new LlmGateway({
    roles: {
      maxRole: { ...ROLE, thinking: true, reasoningEffort: 'max' },
      xhighRole: { ...ROLE, thinking: true, reasoningEffort: 'xhigh' },
      offRole: { ...ROLE, thinking: false, reasoningEffort: 'max' },
      effortOnly: { ...ROLE }
    },
    fetchImpl: impl
  })
  await gateway.complete('maxRole', { messages: [] })
  assert.equal(calls[0].body.enable_thinking, true)
  assert.equal(calls[0].body.reasoning_effort, 'max')
  await gateway.complete('xhighRole', { messages: [] })
  assert.equal(calls[1].body.reasoning_effort, 'xhigh')
  await gateway.complete('offRole', { messages: [] })
  assert.equal(calls[2].body.enable_thinking, false)
  assert.equal(calls[2].body.reasoning_effort, undefined)
  await gateway.complete('effortOnly', { messages: [], reasoningEffort: 'max' })
  assert.equal(calls[3].body.reasoning_effort, 'max')
  assert.equal(calls[3].body.enable_thinking, undefined)
})

test('思考能力探测：reasoning_effort 不支持只去掉 effort，保留 enable_thinking', async () => {
  const { impl, calls } = mockFetch((_call, index) =>
    index === 0
      ? jsonResponse({ error: { message: 'reasoning_effort is not supported by this model' } }, 400)
      : okResponse()
  )
  const gateway = new LlmGateway({
    roles: { proposer: { ...ROLE, thinking: true, reasoningEffort: 'max' } },
    fetchImpl: impl
  })
  const response = await gateway.complete('proposer', { messages: [] })
  assert.equal(response.content, 'ok')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].body.reasoning_effort, 'max')
  assert.equal(calls[1].body.reasoning_effort, undefined)
  assert.equal(calls[1].body.enable_thinking, true)
  assert.equal(gateway.capabilitiesFor('proposer').thinking, true)
  assert.equal(gateway.capabilitiesFor('proposer').reasoningEffort, false)
})

test('思考能力探测：enable_thinking 不支持只去掉开关，保留 reasoning_effort', async () => {
  const { impl, calls } = mockFetch((_call, index) =>
    index === 0
      ? jsonResponse({ error: { message: 'enable_thinking is not supported by this model' } }, 400)
      : okResponse()
  )
  const gateway = new LlmGateway({
    roles: { proposer: { ...ROLE, thinking: true, reasoningEffort: 'xhigh' } },
    fetchImpl: impl
  })
  const response = await gateway.complete('proposer', { messages: [] })
  assert.equal(response.content, 'ok')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.enable_thinking, undefined)
  assert.equal(calls[1].body.reasoning_effort, 'xhigh')
  assert.equal(gateway.capabilitiesFor('proposer').thinking, true)
  assert.equal(gateway.capabilitiesFor('proposer').enableThinking, false)
})