import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibWorkflow,
  PrefixCacheTracker,
  type CalibProposer,
  type CalibToolPort,
  type ProposedChange,
  type ProposeInput,
  type ProposeProfile,
  type ProposerUsage,
  type WorkflowEvent
} from '../../packages/calib/src/workflow/index'
import {
  emptyDigest,
  estimateTokens,
  slimDigestForPropose,
  updateDigest,
  type SemanticDigest
} from '../../packages/calib/src/memory/index'

/**
 * 2026-12-22 提速改造 · 全文前缀接线 + 单飞预热 + 缓存护栏 + 证据表进前缀 + digest 瘦身（零真实 LLM / 零 Python）。
 * 覆盖：
 *  a) 首块单飞预热：领跑者完成前其余 worker 不发请求；之后恢复并发；所有块共享同一 prefixHash；
 *  b) 冷启动连续 3 块 0 命中 → prefix.fallback(zero_hit)，后续块回退块级上下文；
 *  c) 端点不可观测 cached_tokens → 首块后 prefix.fallback(not_observable)；
 *  d) 前缀超上下文预算 → 不启用（prefix.disabled too_large），全部块走块级上下文；
 *  d2) 预算优先级 env > 窗口推导(prefixBudgetTokens) > 默认，事件带 budgetSource/layerTokens；
 *  e) usedTokens 对 cached token 折价，不再按原价烧穿 maxTotalTokens；
 *  f) PrefixCacheTracker.recordObservation 不可观测/命中门槛/冷启动 3 次/WARM 后 2 次语义；
 *  g) prescan 每块只预扫一次上下文；全片证据表只构建一次，并入稳定前缀（各块字节一致）注入每个块的 ProposeInput；
 *  h) 护栏只采样纯单发块；低于 hitFloor 的小命中不算命中（cachedTokens=512）；single-shot-fallback 不参与判定；
 *  i) slimDigestForPropose 剔除 chapterCandidates 且 confirmedTerms/unresolved 保真。
 */

interface Cue {
  cueIndex: number
  timing: string
  lines: string[]
}

function makeCues(count: number, textLen = 0): Cue[] {
  return Array.from({ length: count }, (_, i) => ({
    cueIndex: i + 1,
    timing: `00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i + 1).padStart(2, '0')},000`,
    lines: ['English line ' + (i + 1) + '.', textLen > 0 ? `${'字'.repeat(textLen)}${i + 1}` : `中文行${i + 1}`]
  }))
}

class FakePort implements CalibToolPort {
  private readonly cues: Cue[]
  private readonly text = new Map<number, string>()
  private revision = 0
  contextCalls = 0

  constructor(private readonly cueCount: number, textLen = 0) {
    this.cues = makeCues(cueCount, textLen)
    for (const cue of this.cues) this.text.set(cue.cueIndex, cue.lines.join('\n'))
  }

  async start(): Promise<void> {}
  async close(): Promise<void> {}

  private cuesOfChunk(chunkId: string): Cue[] {
    const index = Number(chunkId.split('-')[1]) - 1
    return this.cues.slice(index * 2, index * 2 + 2)
  }

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    if (name === 'calib_session_open') return { sessionId: 's1', cueCount: this.cueCount } as T
    if (name === 'calib_plan') {
      const chunks = Array.from({ length: this.cueCount / 2 }, (_, i) => ({
        chunkId: `chunk-${String(i + 1).padStart(3, '0')}`,
        startIndex: i * 2 + 1,
        endIndex: i * 2 + 2,
        cueCount: 2
      }))
      return { sessionId: 's1', chunks, count: chunks.length } as T
    }
    if (name === 'calib_chunk_context') {
      this.contextCalls += 1
      const chunkId = String(args.chunkId)
      return {
        sessionId: 's1',
        chunkId,
        mode: 'test',
        cues: this.cuesOfChunk(chunkId),
        glossary: [],
        validationToken: `token-${chunkId}`
      } as T
    }
    if (name === 'calib_validate_change') return { ok: true, errors: [], violations: [] } as T
    if (name === 'calib_commit_chunk') {
      const chunkId = String(args.chunkId)
      const changes = (args.changes as ProposedChange[] | undefined) ?? []
      for (const change of changes) this.text.set(change.cueIndex, change.text)
      this.revision += 1
      return { ok: true, sessionId: 's1', chunkId, committed: changes.length, revision: this.revision } as T
    }
    if (name === 'calib_finalize') {
      const outPath = String(args.outPath)
      const blocks = this.cues.map((cue) => `${cue.cueIndex}\n${cue.timing}\n${this.text.get(cue.cueIndex) ?? cue.lines.join('\n')}`)
      const content = `${blocks.join('\n\n')}\n`
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, content, 'utf8')
      return {
        outputPath: outPath,
        sha256: createHash('sha256').update(content).digest('hex'),
        cueCount: this.cueCount,
        changedCues: [...this.text.entries()].filter(([index, text]) => {
          const cue = this.cues.find((c) => c.cueIndex === index)!
          return text !== cue.lines.join('\n')
        }).length
      } as T
    }
    if (name === 'calib_verify') {
      return { ok: true, errors: [], outputPath: String(args.outputPath), sha256: 'x' } as T
    }
    throw new Error(`unexpected tool ${name}`)
  }
}

function profile(overrides: Partial<ProposeProfile> = {}): ProposeProfile {
  return {
    preflightMs: 0,
    agentMs: 0,
    turns: 0,
    llmCalls: 1,
    promptTokens: 1000,
    completionTokens: 10,
    candidates: 0,
    unresolved: 0,
    path: 'single-shot',
    ...overrides
  }
}

interface SharedState {
  active: number
  maxActive: number
  delayMs: number
  inputs: Array<{
    chunkId: string
    hasFullContext: boolean
    prefixHash: string
    start: number
    hasGlobalEvidence?: boolean
    prefixEvidenceText?: string
    prefixTokens?: number
  }>
  spans: Array<{ chunkId: string; start: number; end: number }>
  profileFactory: () => ProposeProfile
  usageRecord?: NonNullable<ProposerUsage['llm']>[string]
}

function sharedState(overrides: Partial<SharedState> = {}): SharedState {
  return {
    active: 0,
    maxActive: 0,
    delayMs: 20,
    inputs: [],
    spans: [],
    // 护栏命中门槛 hitFloor = max(4096, prefixTokens/2)：合成 profile 的 cachedTokens 需不低于 4096。
    profileFactory: () => profile({ cacheObservable: true, cachedTokens: 5000 }),
    ...overrides
  }
}

class ProfileProposer implements CalibProposer {
  private last: ProposeProfile | null = null

  constructor(private readonly shared: SharedState) {}

  lastProfile(): ProposeProfile | null {
    return this.last
  }

  usage(): ProposerUsage {
    return {
      ...(this.shared.usageRecord ? { llm: { proposer: { ...this.shared.usageRecord } } } : {}),
      context: { chunks: 0, tokens: 0, budget: 0, trimmed: [], spilled: 0 },
      toolCalls: 0
    }
  }

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    const chunkId = input.chunk.chunkId
    const start = Date.now()
    this.shared.active += 1
    this.shared.maxActive = Math.max(this.shared.maxActive, this.shared.active)
    this.shared.inputs.push({
      chunkId,
      hasFullContext: Boolean(input.fullContext),
      prefixHash: input.fullContext?.prefixHash ?? '',
      start,
      hasGlobalEvidence: Boolean(input.globalEvidenceText),
      prefixEvidenceText: input.fullContext?.evidenceText ?? '',
      prefixTokens: input.fullContext?.prefixTokens ?? 0
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, this.shared.delayMs))
      this.last = this.shared.profileFactory()
      const cue = input.chunk.cues[0]!
      const lines = cue.lines.map((line, i) => (i === cue.lines.length - 1 ? `${line}（校准）` : line))
      return [{ cueIndex: cue.cueIndex, text: lines.join('\n') }]
    } finally {
      this.shared.active -= 1
      this.shared.spans.push({ chunkId, start, end: Date.now() })
    }
  }
}

function readEvents(workDir: string): WorkflowEvent[] {
  const file = path.join(workDir, 'run.events.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as WorkflowEvent)
}

function makeTemp(prefix: string, cueCount: number, textLen = 0): string {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.writeFileSync(
    path.join(temp, 'source.srt'),
    makeCues(cueCount, textLen)
      .map((cue) => `${cue.cueIndex}\n${cue.timing}\n${cue.lines.join('\n')}`)
      .join('\n\n') + '\n',
    'utf8'
  )
  return temp
}

function runWorkflow(workDir: string, port: CalibToolPort, shared: SharedState, extra: Record<string, unknown> = {}) {
  return new CalibWorkflow({
    sourcePath: path.join(path.dirname(workDir), 'source.srt'),
    mode: 'prefix-test',
    workDir,
    maxCues: 2,
    maxChars: 3000,
    proposer: new ProfileProposer(shared),
    createProposer: () => new ProfileProposer(shared),
    chunkConcurrency: 3,
    prefetchWindow: 6,
    createPort: () => port,
    ...extra
  }).run()
}

test('a) 全文前缀：首块单飞预热，其余 worker 待领跑者完成后再并发；prefixHash 全块一致', async () => {
  const temp = makeTemp('vt-prefix-warm-', 12)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(12)
    const shared = sharedState()
    const report = await runWorkflow(workDir, port, shared)
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(shared.inputs.length, 6)
    assert.ok(shared.inputs.every((item) => item.hasFullContext), '全部块都应带全文前缀')
    assert.equal(new Set(shared.inputs.map((item) => item.prefixHash)).size, 1, 'prefixHash 应全块一致')

    const leader = [...shared.inputs].sort((a, b) => a.start - b.start)[0]!
    const leaderSpan = shared.spans.find((span) => span.chunkId === leader.chunkId)!
    for (const span of shared.spans) {
      if (span.chunkId === leader.chunkId) continue
      assert.ok(
        span.start >= leaderSpan.end - 2,
        `块 ${span.chunkId} 应在领跑者完成前不开始（leaderEnd=${leaderSpan.end}, start=${span.start}）`
      )
    }
    assert.ok(shared.maxActive >= 2, '预热完成后应恢复并发')
    const events = readEvents(workDir)
    const init = events.find((event) => event.type === 'plan.cache' && event.data?.action === 'init')
    assert.ok(init, '应记录 plan.cache init 事件')
    assert.equal(init?.data?.prefixHash, shared.inputs[0]!.prefixHash)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('b) 前缀护栏：冷启动连续 3 块 0 命中 → prefix.fallback(zero_hit)，后续块回退块级上下文', async () => {
  const temp = makeTemp('vt-prefix-zero-', 12)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(12)
    const shared = sharedState({ profileFactory: () => profile({ cacheObservable: true, cachedTokens: 0 }) })
    // 串行执行让前 3 块的观察顺序确定：第 1、2 次 0 命中仍容忍，第 3 次才判失效。
    const report = await runWorkflow(workDir, port, shared, { chunkConcurrency: 1, prefetchWindow: 2 })
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    const fallback = readEvents(workDir).find((event) => event.type === 'prefix.fallback')
    assert.ok(fallback, '应记录 prefix.fallback 事件')
    assert.equal(fallback?.data?.reason, 'zero_hit')
    assert.equal(fallback?.data?.cachedTokens, 0)
    assert.equal(fallback?.data?.hitFloor, 4096, '小前缀的命中门槛至少 4096（挡住 system-only 512 token 命中）')
    const withPrefix = shared.inputs.filter((item) => item.hasFullContext)
    const withoutPrefix = shared.inputs.filter((item) => !item.hasFullContext)
    assert.equal(withPrefix.length, 3, '冷启动容忍 3 次 0 命中（3 次后才回退）')
    assert.equal(withoutPrefix.length, 3, '护栏触发后其余块应回退块级上下文')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('c) 端点不可观测 cached_tokens → 首块后 prefix.fallback(not_observable)', async () => {
  const temp = makeTemp('vt-prefix-unobs-', 12)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(12)
    const shared = sharedState({ profileFactory: () => profile({ cacheObservable: false }) })
    const report = await runWorkflow(workDir, port, shared)
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    const fallback = readEvents(workDir).find((event) => event.type === 'prefix.fallback')
    assert.equal(fallback?.data?.reason, 'not_observable')
    const withPrefix = shared.inputs.filter((item) => item.hasFullContext)
    assert.equal(withPrefix.length, 1, '只有领跑者带前缀，后续全部回退')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('d) 全片字幕超上下文预算 → prefix.disabled(too_large)，不注入前缀', async () => {
  const temp = makeTemp('vt-prefix-big-', 4, 40_000)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(4, 40_000)
    const shared = sharedState()
    const report = await runWorkflow(workDir, port, shared, {
      chunkConcurrency: 1,
      prefetchWindow: 2,
      prefixBudgetTokens: 50_000
    })
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    const disabled = readEvents(workDir).find((event) => event.type === 'prefix.disabled')
    assert.ok(disabled, '应记录 prefix.disabled 事件')
    assert.equal(disabled?.data?.reason, 'too_large')
    assert.equal(disabled?.data?.budgetTokens, 50_000)
    assert.equal(disabled?.data?.budgetSource, 'window')
    assert.ok(shared.inputs.length > 0)
    assert.ok(shared.inputs.every((item) => !item.hasFullContext), '超预算时不得注入全文前缀')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('d2) 前缀预算优先级：env > 窗口推导(prefixBudgetTokens) > 默认；预算足够时 ~140k 前缀启用且事件带来源/分层', async () => {
  const temp = makeTemp('vt-prefix-window-', 4, 35_000)
  const savedEnv = process.env.VT_CALIB_PREFIX_BUDGET_TOKENS
  try {
    const workDir = path.join(temp, 'run-window')
    const port = new FakePort(4, 35_000)
    const shared = sharedState()
    const report = await runWorkflow(workDir, port, shared, {
      chunkConcurrency: 1,
      prefetchWindow: 2,
      prefixBudgetTokens: 160_000
    })
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    const init = readEvents(workDir).find((event) => event.type === 'plan.cache' && event.data?.action === 'init')
    assert.ok(init, '160k 预算应能装下 ~140k 的 4 句长字幕前缀')
    assert.equal(init?.data?.budgetTokens, 160_000)
    assert.equal(init?.data?.budgetSource, 'window')
    assert.equal(init?.data?.dynamicReserve, 6000)
    assert.ok(Number(init?.data?.prefixTokens) > 130_000 && Number(init?.data?.prefixTokens) <= 160_000)
    const layers = init?.data?.layerTokens as { subtitle?: number; overview?: number; evidence?: number } | undefined
    assert.ok((layers?.subtitle ?? 0) > 130_000)
    assert.equal(layers?.evidence, 0)
    assert.ok(shared.inputs.every((item) => item.hasFullContext), '预算内全部块启用全文前缀')
    assert.ok(shared.inputs.every((item) => (item.prefixTokens ?? 0) === Number(init?.data?.prefixTokens)))

    // env 覆盖优先级最高：即使传了 160k 的窗口预算，env=1000 仍应禁用前缀并标记 source=env。
    process.env.VT_CALIB_PREFIX_BUDGET_TOKENS = '1000'
    const workDir2 = path.join(temp, 'run-env')
    const port2 = new FakePort(4, 35_000)
    const shared2 = sharedState()
    const report2 = await runWorkflow(workDir2, port2, shared2, {
      chunkConcurrency: 1,
      prefetchWindow: 2,
      prefixBudgetTokens: 160_000
    })
    assert.equal(report2.verify.ok, true, report2.verify.errors.join('；'))
    const disabled = readEvents(workDir2).find((event) => event.type === 'prefix.disabled')
    assert.ok(disabled, 'env 覆盖应优先于窗口预算')
    assert.equal(disabled?.data?.budgetTokens, 1000)
    assert.equal(disabled?.data?.budgetSource, 'env')
    assert.ok(shared2.inputs.every((item) => !item.hasFullContext))
  } finally {
    if (savedEnv === undefined) delete process.env.VT_CALIB_PREFIX_BUDGET_TOKENS
    else process.env.VT_CALIB_PREFIX_BUDGET_TOKENS = savedEnv
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('e) usedTokens 对 cached prompt token 折价：不会提前烧穿 maxTotalTokens', async () => {
  const temp = makeTemp('vt-prefix-budget-', 12)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(12)
    // 3 worker × (1000 prompt 中 990 cached + 5 completion) → 实际计费 3×15=45 < 50；旧口径 3015 会直接判爆。
    const shared = sharedState({
      usageRecord: {
        requests: 1,
        promptTokens: 1000,
        completionTokens: 5,
        cachedPromptTokens: 990,
        cacheObservable: true,
        errors: 0,
        retries: 0
      }
    })
    const report = await runWorkflow(workDir, port, shared, { maxTotalTokens: 50 })
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.budget?.exhausted, false)
    assert.equal(shared.inputs.length, 6, '预算不应误伤后续块')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('f) PrefixCacheTracker：不可观测不标 WARM；命中门槛；冷启动 3 次 0 命中 / WARM 后 2 次判失效', () => {
  const tracker = new PrefixCacheTracker()
  assert.equal(tracker.recordObservation({ observable: false, cachedTokens: 999, nowMs: 1_000 }), false)
  assert.equal(tracker.state, 'COLD')
  assert.equal(tracker.lastConfirmedAt, 0)

  const cold = new PrefixCacheTracker()
  assert.equal(cold.nextAction(1_000), 'warm')
  assert.equal(cold.recordObservation({ observable: true, cachedTokens: 0, nowMs: 2_000 }), false)
  assert.equal(cold.recordObservation({ observable: true, cachedTokens: 0, nowMs: 3_000 }), false)
  assert.equal(cold.recordObservation({ observable: true, cachedTokens: 0, nowMs: 4_000 }), true, '冷启动连续 3 次 0 命中应判失效')
  assert.equal(cold.state, 'COLD')

  // 命中门槛：512（system-only 小命中）< 4096 按 0 命中计；达到门槛才算 WARM。
  const floor = new PrefixCacheTracker()
  assert.equal(floor.recordObservation({ observable: true, cachedTokens: 512, minHitTokens: 4096, nowMs: 5_000 }), false)
  assert.equal(floor.state, 'COLD')
  assert.equal(floor.consecutiveZeroHits, 1)
  assert.equal(floor.recordObservation({ observable: true, cachedTokens: 4096, minHitTokens: 4096, nowMs: 6_000 }), false)
  assert.equal(floor.state, 'WARM')
  // WARM 后连续 2 次低于门槛 → 判失效。
  assert.equal(floor.recordObservation({ observable: true, cachedTokens: 0, nowMs: 7_000 }), false)
  assert.equal(floor.recordObservation({ observable: true, cachedTokens: 512, minHitTokens: 4096, nowMs: 8_000 }), true)
  assert.equal(floor.state, 'COLD')

  const warm = new PrefixCacheTracker()
  assert.equal(warm.recordObservation({ observable: true, cachedTokens: 400, nowMs: 4_000 }), false)
  assert.equal(warm.state, 'WARM')
  assert.equal(warm.nextAction(10_000), 'none')
})

test('g) prescan 每块只预扫一次上下文；全片证据表只构建一次并并入稳定前缀（各块字节一致）', async () => {
  const temp = makeTemp('vt-prefix-global-', 6)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(6)
    const shared = sharedState()
    let globalCalls = 0
    let globalCues = 0
    const evidenceText = [
      '【全片专名证据】',
      ...Array.from({ length: 24 }, (_, i) => `- 专名${i + 1}：中文误形 → 官方译名（来源：wiki 第${i + 1}条）`)
    ].join('\n')
    const report = await runWorkflow(workDir, port, shared, {
      buildGlobalEvidence: async (cues: Array<unknown>) => {
        globalCalls += 1
        globalCues = cues.length
        return evidenceText
      }
    })
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(globalCalls, 1, '全片抽词只构建一次')
    assert.equal(globalCues, 6, '全片证据覆盖计划内全部 cue')
    assert.equal(port.contextCalls, 3, '3 个块各只预扫一次 calib_chunk_context（准备/提议阶段复用缓存）')
    assert.equal(shared.inputs.length, 3)
    assert.ok(shared.inputs.every((item) => item.hasGlobalEvidence), '每个块都应收到全局证据表')
    assert.ok(
      shared.inputs.every((item) => item.prefixEvidenceText === evidenceText),
      'P0-2：run 级证据表应并入 FullContextBundle，各块拿到逐字节一致的 evidenceText'
    )
    assert.ok(
      shared.inputs.every((item) => (item.prefixTokens ?? 0) > estimateTokens(evidenceText)),
      'prefixTokens 必须包含证据表 token'
    )
    // 前缀 hash 必须包含证据表：不同证据文本 → 不同 hash。
    assert.equal(new Set(shared.inputs.map((item) => item.prefixHash)).size, 1, '同 run 内各块 prefixHash 一致')
    const init = readEvents(workDir).find((item) => item.type === 'plan.cache' && item.data?.action === 'init')
    assert.ok(init, '应记录 plan.cache init 事件')
    assert.equal(init?.data?.dynamicReserve, 6000, '证据表已进前缀，动态余量不再按证据体积扩大')
    const layers = init?.data?.layerTokens as { evidence?: number } | undefined
    assert.equal(layers?.evidence, estimateTokens(evidenceText), 'layerTokens.evidence 应等于证据表估算 token')
    const event = readEvents(workDir).find((item) => item.type === 'evidence.global')
    assert.ok(event, '应记录 evidence.global 事件')
    assert.equal(event?.data?.cues, 6)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('h) 护栏只采样纯单发块：cachedTokens=512（<hitFloor）不算命中；single-shot-fallback 不改变 tracker', async () => {
  const temp = makeTemp('vt-prefix-floor-', 12)
  try {
    // 512 token 的 system-only 命中低于 hitFloor(4096) → 按 0 命中计，冷启动 3 次后回退。
    const smallHitDir = path.join(temp, 'small-hit')
    const smallHitShared = sharedState({ profileFactory: () => profile({ cacheObservable: true, cachedTokens: 512 }) })
    const report = await runWorkflow(smallHitDir, new FakePort(12), smallHitShared)
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    const fallback = readEvents(smallHitDir).find((event) => event.type === 'prefix.fallback')
    assert.ok(fallback, '512 token 小命中不应续期，冷启动 3 次后应判失效')
    assert.equal(fallback?.data?.reason, 'zero_hit')
    assert.equal(fallback?.data?.cachedTokens, 512)
    assert.equal(fallback?.data?.hitFloor, 4096)
    assert.ok(fallback?.data?.prefixTokens > 0)

    // 回退工具循环的块（path=single-shot-fallback，prompt 结构不同）不参与前缀健康判定：即使 0 命中也不触发 fallback。
    const fallbackDir = path.join(temp, 'fallback-path')
    const fallbackShared = sharedState({
      profileFactory: () => profile({ cacheObservable: true, cachedTokens: 0, path: 'single-shot-fallback' })
    })
    const report2 = await runWorkflow(fallbackDir, new FakePort(12), fallbackShared)
    assert.equal(report2.verify.ok, true, report2.verify.errors.join('；'))
    assert.equal(readEvents(fallbackDir).some((event) => event.type === 'prefix.fallback'), false)
    assert.equal(fallbackShared.inputs.length, 6)
    assert.ok(fallbackShared.inputs.every((item) => item.hasFullContext), '非 single-shot 观测不得误伤全文前缀')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('i) slimDigestForPropose：剔除 chapterCandidates（仅 SUMMARY 用），confirmedTerms/unresolved 保真', () => {
  let digest: SemanticDigest = emptyDigest(10)
  digest.confirmedTerms.push({ wrong: '卡提', canonical: '卡提希娅', tier: 'official' })
  digest.unresolved.push({ term: '专名A', candidates: ['候选1'], lastSeenCue: 5, rejectReasons: ['无据'] })
  for (let i = 0; i < 400; i += 1) {
    digest.chapterCandidates.push({ cueIndex: i + 1, boundarySignal: '长时间静默', labelDraft: `第十二字后的草稿${i}` })
  }
  digest = updateDigest(digest, {
    chunkId: 'chunk-001',
    cues: [{ cueIndex: 1, timing: '00:00:00,000 --> 00:00:01,000', lines: ['新章节草稿文本'] }],
    accepted: [],
    rejected: [],
    glossary: []
  })
  assert.ok(estimateTokens(JSON.stringify(digest)) > 10_000, '原始 digest 含 400 条章节草稿应显著膨胀')
  const slim = slimDigestForPropose(digest)
  assert.equal(slim.chapterCandidates.length, 0, 'propose 视图不携带 chapterCandidates')
  assert.deepEqual(slim.confirmedTerms, digest.confirmedTerms, 'confirmedTerms 保真')
  assert.deepEqual(slim.unresolved, digest.unresolved, 'unresolved 保真（未超 6000 token 不裁剪）')
  assert.equal(slim.stats.chunksDone, digest.stats.chunksDone)
  assert.ok(estimateTokens(JSON.stringify(slim)) <= 6000)
  // 原 digest 不被就地修改（内存/SUMMARY 仍保留全量章节草稿）。
  assert.ok(digest.chapterCandidates.length >= 400)

  // 极端情况：unresolved 本身超 6000 token → 只截最近 80 条。
  const huge: SemanticDigest = {
    ...digest,
    unresolved: Array.from({ length: 200 }, (_, i) => ({
      term: `很长的未决专名${i}${'字'.repeat(20)}`,
      candidates: ['候选一', '候选二'],
      lastSeenCue: i,
      rejectReasons: ['无官方依据']
    }))
  }
  const hugeSlim = slimDigestForPropose(huge)
  assert.equal(hugeSlim.unresolved.length, 80)
  assert.equal(hugeSlim.unresolved.at(-1)?.lastSeenCue, 199)
  assert.equal(huge.unresolved.length, 200, '存盘 digest 不截断')
})