import test from 'node:test'
import assert from 'node:assert/strict'
import { LlmGateway } from '@vt/agent-core'
import { AgentProposer } from '../../packages/calib-workflow/src/agent-proposer'
import { LlmProposerError } from '../../packages/calib-workflow/src/llm-proposer'
import type { CalibToolPort } from '../../packages/calib-workflow/src/mcp-client'
import type { ProposeInput } from '../../packages/calib-workflow/src/proposer'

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
  // 第二次请求携带工具结果（tool 消息）。
  const second = bodies[1] as { messages: Array<{ role: string }> }
  assert.ok(second.messages.some((m) => m.role === 'tool'))
})

test('AgentProposer：maxTurns 用尽 → 明确失败，不静默降级', async () => {
  const gateway = scriptedGateway([
    toolCallResponse([{ id: 't1', name: 'context_pack', args: { sessionId: 's1', chunkId: 'c1' } }]),
    finalResponse('[]')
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
  // 第二次请求里的工具结果包含预算提示。
  assert.ok(JSON.stringify(bodies[1]).includes('预算已用尽'))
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
