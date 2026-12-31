import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HermesCancelledError,
  HermesGatewayError,
  HermesProposer,
  buildHermesAdjudicatePrompt,
  buildHermesProposePrompt,
  parseHermesAdjudication,
  type AdjudicateInput,
  type HermesGatewayClient,
  type HermesSessionHandle,
  type HermesTurnResult,
  type ProposeInput,
  type ValidationViolation
} from '../../packages/calib/src/workflow/index'

function chunk(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 's1',
    chunkId: 'chunk-001',
    mode: 'bi',
    validationToken: 'token',
    glossary: [],
    cues: [
      { cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: ['Hello there.', '你好。'] },
      { cueIndex: 2, timing: '00:00:02,000 --> 00:00:03,000', lines: ['只有中文'] }
    ],
    ...overrides
  }
}

function proposeInput(extra: Partial<ProposeInput> = {}): ProposeInput {
  return {
    mode: 'bi',
    round: 0,
    feedback: [],
    previousChanges: [],
    chunk: chunk() as ProposeInput['chunk'],
    ...extra
  }
}

interface MockState {
  created: HermesSessionHandle[]
  detached: string[]
  turns: Array<{ sessionId: string; text: string }>
}

function makeClient(
  onTurn: (state: MockState, session: HermesSessionHandle, text: string) => Promise<HermesTurnResult> | HermesTurnResult
): { client: HermesGatewayClient; state: MockState } {
  const state: MockState = { created: [], detached: [], turns: [] }
  const client = {
    async createSession(chunkKey: string, signal?: AbortSignal): Promise<HermesSessionHandle> {
      if (signal?.aborted) throw new HermesCancelledError()
      const handle: HermesSessionHandle = {
        sessionId: `sid-${state.created.length + 1}`,
        subscriptionId: `sub-${state.created.length + 1}`,
        replayEpoch: 'epoch-1',
        chunkKey
      }
      state.created.push(handle)
      return handle
    },
    async detachSession(handle: HermesSessionHandle): Promise<void> {
      state.detached.push(handle.sessionId)
    },
    async runTurn(session: HermesSessionHandle, text: string): Promise<HermesTurnResult> {
      state.turns.push({ sessionId: session.sessionId, text })
      return onTurn(state, session, text)
    }
  } as unknown as HermesGatewayClient
  return { client, state }
}

function turn(text: string, overrides: Partial<HermesTurnResult> = {}): HermesTurnResult {
  return {
    text,
    outcome: 'completed',
    usage: { requests: 1, promptTokens: 100, completionTokens: 20, cachedTokens: 10, model: 'test-model' },
    toolCalls: 0,
    elapsedMs: 50,
    ...overrides
  }
}

test('Hermes 提议提示：无全文包时列出块内 cue 且要求 JSON 对象', () => {
  const prompt = buildHermesProposePrompt(proposeInput(), 'rewrite')
  assert.match(prompt, /\[cue 1\] 00:00:01,000 --> 00:00:02,000\nHello there\.\n你好。/)
  assert.match(prompt, /\[cue 2\] 00:00:02,000 --> 00:00:03,000\n只有中文/)
  assert.match(prompt, /只输出最终 JSON 对象/)
  assert.match(prompt, /风格要求：rewrite/)
})

test('Hermes 提议提示：带全文包时改用全局 #N 口径，不重复追加规则块', () => {
  const fullContext = {
    cues: [
      { cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: ['Hello there.', '你好。'] },
      { cueIndex: 2, timing: '00:00:02,000 --> 00:00:03,000', lines: ['只有中文'] }
    ],
    knowledgeGlossary: '术语规则：Hello=你好'
  } as unknown as ProposeInput['fullContext']
  const prompt = buildHermesProposePrompt(
    proposeInput({
      fullContext,
      chunk: chunk({ rulesText: '块规则不应重复注入', glossary: ['重复术语'] }) as ProposeInput['chunk']
    }),
    'rewrite'
  )
  assert.match(prompt, /【本块任务】chunk-001/)
  assert.match(prompt, /cueIndex 取上方【全片字幕】行首全局 #N，本块只使用 #1–#2/)
  assert.match(prompt, /只输出 JSON：\{"checked":2,"changes":\[\[cueIndex,"改后的中文行"\]\]\}/)
  assert.doesNotMatch(prompt, /块规则不应重复注入/)
  assert.doesNotMatch(prompt, /重复术语/)
})

test('Hermes 提议：解析 [[cueIndex, 中文]] 变更对并统计 profile/usage', async () => {
  const { client, state } = makeClient(() =>
    turn('{"checked":2,"changes":[[2,"改过的中文"]]}', {
      toolCalls: 1,
      elapsedMs: 123,
      usage: { requests: 1, promptTokens: 1000, completionTokens: 50, cachedTokens: 256, model: 'm1' }
    })
  )
  const proposer = new HermesProposer({ client, style: 'rewrite' })
  const changes = await proposer.propose(proposeInput())
  assert.deepEqual(changes, [{ cueIndex: 2, text: '改过的中文' }])
  assert.equal(state.created.length, 1)
  assert.equal(state.turns.length, 1)
  assert.match(state.turns[0].text, /\[cue 1\]/)
  const profile = proposer.lastProfile()
  assert.equal(profile?.turns, 1)
  assert.equal(profile?.promptTokens, 1000)
  assert.equal(profile?.completionTokens, 50)
  assert.equal(profile?.cachedTokens, 256)
  assert.equal(profile?.candidates, 1)
  assert.equal(profile?.toolCalls, 1)
  const usage = proposer.usage()
  assert.equal(usage.llm?.proposer?.requests, 1)
  assert.equal(usage.llm?.proposer?.promptTokens, 1000)
  assert.equal(usage.llm?.proposer?.completionTokens, 50)
  assert.equal(usage.llm?.proposer?.cachedPromptTokens, 256)
  assert.equal(usage.llm?.proposer?.errors, 0)
  assert.equal(usage.llm?.proposer?.servedModels?.['m1'], 1)
  assert.equal(usage.llm?.proposer?.byModel?.['m1']?.promptTokens, 1000)
  assert.equal(usage.toolCalls, 1)
})

test('Hermes 提议：空改动是合法结果', async () => {
  const { client } = makeClient(() => turn('{"checked":2,"changes":[]}'))
  const proposer = new HermesProposer({ client })
  assert.deepEqual(await proposer.propose(proposeInput()), [])
  assert.equal(proposer.lastProfile()?.candidates, 0)
})

test('Hermes 提议：非法 JSON 不抛错、按空改动处理', async () => {
  const { client } = makeClient(() => turn('这不是 JSON'))
  const proposer = new HermesProposer({ client })
  const changes = await proposer.propose(proposeInput())
  assert.deepEqual(changes, [])
})

test('Hermes 提议：越界 cueIndex 被拒绝（不写到本块之外）', async () => {
  const { client } = makeClient(() => turn('{"checked":2,"changes":[[99,"越界改动"]]}'))
  const proposer = new HermesProposer({ client })
  assert.deepEqual(await proposer.propose(proposeInput()), [])
})

test('Hermes 提议：模型返回带角色前缀/代码块也能归一化', async () => {
  const { client } = makeClient(() =>
    turn('```json\n{"checked":2,"changes":[[2,"只是中文。"]]}\n```')
  )
  const proposer = new HermesProposer({ client })
  assert.deepEqual(await proposer.propose(proposeInput()), [{ cueIndex: 2, text: '只是中文。' }])
})

test('Hermes 提议：同块整改复用同一会话；换块释放旧会话并新建', async () => {
  let responses = ['{"checked":2,"changes":[]}', '{"checked":2,"changes":[[2,"第二轮改动"]]}', '{"checked":2,"changes":[]}']
  const { client, state } = makeClient(() => turn(responses.shift() ?? '{"changes":[]}'))
  const proposer = new HermesProposer({ client })
  await proposer.propose(proposeInput())
  await proposer.propose(proposeInput({ round: 1 }))
  assert.equal(state.created.length, 1)
  assert.equal(state.turns[0].sessionId, state.turns[1].sessionId)
  assert.deepEqual(state.detached, [])
  const other = proposeInput({ chunk: chunk({ chunkId: 'chunk-002' }) as ProposeInput['chunk'] })
  await proposer.propose(other)
  assert.equal(state.created.length, 2)
  assert.deepEqual(state.detached, ['sid-1'])
  assert.notEqual(state.turns[2].sessionId, state.turns[0].sessionId)
})

test('Hermes 提议：回合失败把会话标脏并记账；下一次自动重建会话', async () => {
  let call = 0
  const { client, state } = makeClient(() => {
    call += 1
    if (call === 1) {
      const error = new HermesGatewayError('Hermes 单轮响应超时（1s）') as HermesGatewayError & { usage?: HermesTurnResult['usage'] }
      error.usage = { requests: 1, promptTokens: 300, completionTokens: 0, cachedTokens: 0, model: 'm1' }
      throw error
    }
    return turn('{"checked":2,"changes":[]}')
  })
  const proposer = new HermesProposer({ client })
  await assert.rejects(() => proposer.propose(proposeInput()), /超时/)
  let usage = proposer.usage()
  assert.equal(usage.llm?.proposer?.errors, 1)
  assert.equal(usage.llm?.proposer?.requests, 1)
  assert.equal(usage.llm?.proposer?.promptTokens, 300)
  await proposer.propose(proposeInput())
  assert.equal(state.created.length, 2)
  assert.deepEqual(state.detached, ['sid-1'])
  usage = proposer.usage()
  assert.equal(usage.llm?.proposer?.requests, 2)
  assert.equal(usage.llm?.proposer?.completedRequests, 1)
  assert.equal(usage.llm?.proposer?.errors, 1)
})

test('Hermes 提议：取消原样抛 HermesCancelledError 并标记会话不可复用', async () => {
  let call = 0
  const { client, state } = makeClient(() => {
    call += 1
    if (call === 1) throw new HermesCancelledError()
    return turn('{"checked":2,"changes":[]}')
  })
  const proposer = new HermesProposer({ client })
  await assert.rejects(() => proposer.propose(proposeInput()), (error: unknown) => error instanceof HermesCancelledError)
  assert.equal(proposer.usage().llm?.proposer?.errors, 0)
  await proposer.propose(proposeInput())
  assert.equal(state.created.length, 2)
  assert.deepEqual(state.detached, ['sid-1'])
})

test('Hermes 提议：已取消的 signal 直接拒绝且不建会话、不发回合', async () => {
  const { client, state } = makeClient(() => turn('{"checked":2,"changes":[]}'))
  const proposer = new HermesProposer({ client })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => proposer.propose(proposeInput({ signal: controller.signal })),
    (error: unknown) => error instanceof HermesCancelledError
  )
  assert.equal(state.created.length, 0)
  assert.equal(state.turns.length, 0)
})

test('Hermes 并发隔离：共享同一 client 的两个 proposer 各自独占会话互不干扰', async () => {
  const { client, state } = makeClient(async (_s, session) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    return turn(`{"checked":2,"changes":[[2,"来自${session.chunkKey}"]]}`)
  })
  const left = new HermesProposer({ client })
  const right = new HermesProposer({ client })
  const leftChunk = chunk({ chunkId: 'chunk-A' }) as ProposeInput['chunk']
  const rightChunk = chunk({ chunkId: 'chunk-B' }) as ProposeInput['chunk']
  const [leftChanges, rightChanges] = await Promise.all([
    left.propose(proposeInput({ chunk: leftChunk })),
    right.propose(proposeInput({ chunk: rightChunk }))
  ])
  assert.deepEqual(leftChanges, [{ cueIndex: 2, text: '来自s1:chunk-A' }])
  assert.deepEqual(rightChanges, [{ cueIndex: 2, text: '来自s1:chunk-B' }])
  assert.equal(state.created.length, 2)
  assert.notEqual(state.created[0].sessionId, state.created[1].sessionId)
  assert.equal(state.turns.find((t) => t.sessionId === 'sid-1')?.text.includes('chunk-A') !== undefined, true)
})

test('Hermes 裁断解析：override 需要 soft 资格、证据与额度；重复/越权/无证被忽略', () => {
  const eligible: ValidationViolation[] = [
    { cueIndex: 1, code: 'canonical_lost', severity: 'soft', message: '专名疑似丢失' },
    { cueIndex: 2, code: 'fluency', severity: 'soft', message: '表达不顺' }
  ]
  const raw = JSON.stringify({
    decision: 'override',
    accepted: [
      { cueIndex: 1, code: 'canonical_lost', justification: '官方译名如此', evidence: 'EN: Hello there.' },
      { cueIndex: 1, code: 'canonical_lost', justification: '重复申领', evidence: '重复' },
      { cueIndex: 2, code: 'hard_code', justification: '不在清单', evidence: '无' },
      { cueIndex: 2, code: 'fluency', justification: '无证据' }
    ]
  })
  const decision = parseHermesAdjudication(raw, eligible, new Set(['2:fluency']), 3, new Set([1, 2]))
  assert.equal(decision.decision, 'override')
  assert.equal(decision.accepted?.length, 1)
  assert.equal(decision.accepted?.[0].cueIndex, 1)
  assert.equal(decision.accepted?.[0].code, 'canonical_lost')
})

test('Hermes 裁断解析：revise 需要非空且落在本块内的 changes', () => {
  const eligible: ValidationViolation[] = [{ cueIndex: 1, code: 'fluency', severity: 'soft', message: '表达不顺' }]
  const decision = parseHermesAdjudication(
    '{"decision":"revise","changes":[{"cueIndex":1,"text":"更好的翻译。"},{"cueIndex":99,"text":"越界"}],"justification":"重写","evidence":"原文"}',
    eligible,
    new Set(),
    3,
    new Set([1, 2])
  )
  assert.equal(decision.decision, 'revise')
  assert.deepEqual(decision.changes, [{ cueIndex: 1, text: '更好的翻译。' }])
  assert.throws(() => parseHermesAdjudication('{"decision":"revise","changes":[]}', eligible, new Set(), 3, new Set([1, 2])), /非空/)
  assert.throws(() => parseHermesAdjudication('{"decision":"override","accepted":[]}', eligible, new Set(), 3, new Set([1, 2])), /带证裁断/)
  assert.throws(() => parseHermesAdjudication('not json', eligible, new Set(), 3, new Set([1, 2])), /JSON/)
  assert.throws(() => parseHermesAdjudication('{"decision":"other"}', eligible, new Set(), 3, new Set([1, 2])), /override 或 revise/)
})

test('Hermes 裁断：正常回合走会话并把结果映射为裁断决策；prior 额度不可重复申领', async () => {
  const { client, state } = makeClient(() =>
    turn(
      JSON.stringify({
        decision: 'override',
        accepted: [{ cueIndex: 1, code: 'canonical_lost', justification: '官方译名', evidence: 'EN: Hello there.' }]
      })
    )
  )
  const proposer = new HermesProposer({ client })
  const adjudicateInput: AdjudicateInput = {
    mode: 'bi',
    chunk: chunk() as AdjudicateInput['chunk'],
    changes: [{ cueIndex: 1, text: '你好呀。' }],
    violations: [{ cueIndex: 1, code: 'canonical_lost', severity: 'soft', message: '专名疑似丢失' }],
    maxOverrides: 2
  }
  const decision = await proposer.adjudicate(adjudicateInput)
  assert.equal(decision.decision, 'override')
  assert.equal(decision.accepted?.length, 1)
  assert.equal(state.turns.length, 1)
  assert.match(state.turns[0].text, /【校验裁断】/)
  assert.match(state.turns[0].text, /【soft 违规清单】/)
  const prompt = buildHermesAdjudicatePrompt(adjudicateInput)
  assert.match(prompt, /单块最多接受 2 条/)
})

test('Hermes close：释放当前会话（不重复 detach）', async () => {
  const { client, state } = makeClient(() => turn('{"checked":2,"changes":[]}'))
  const proposer = new HermesProposer({ client })
  await proposer.propose(proposeInput())
  await proposer.close()
  await proposer.close()
  assert.deepEqual(state.detached, ['sid-1'])
})
