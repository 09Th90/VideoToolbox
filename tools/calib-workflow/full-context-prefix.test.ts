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

/**
 * 2026-12-22 提速改造 · 全文前缀最小接线 + 单飞预热 + 缓存护栏（零真实 LLM / 零 Python）。
 * 覆盖：
 *  a) 首块单飞预热：领跑者完成前其余 worker 不发请求；之后恢复并发；所有块共享同一 prefixHash；
 *  b) 连续 2 块 0 命中 → prefix.fallback(zero_hit)，后续块回退块级上下文；
 *  c) 端点不可观测 cached_tokens → 首块后 prefix.fallback(not_observable)；
 *  d) 前缀超上下文预算 → 不启用（prefix.disabled too_large），全部块走块级上下文；
 *  e) usedTokens 对 cached token 折价，不再按原价烧穿 maxTotalTokens；
 *  f) PrefixCacheTracker.recordObservation 不可观测/冷启动连续 0 命中语义。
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
  inputs: Array<{ chunkId: string; hasFullContext: boolean; prefixHash: string; start: number; hasGlobalEvidence?: boolean }>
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
    profileFactory: () => profile({ cacheObservable: true, cachedTokens: 500 }),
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
      hasGlobalEvidence: Boolean(input.globalEvidenceText)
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

test('b) 前缀护栏：连续 2 块 0 命中 → prefix.fallback(zero_hit)，后续块回退块级上下文', async () => {
  const temp = makeTemp('vt-prefix-zero-', 12)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(12)
    const shared = sharedState({ profileFactory: () => profile({ cacheObservable: true, cachedTokens: 0 }) })
    const report = await runWorkflow(workDir, port, shared)
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    const fallback = readEvents(workDir).find((event) => event.type === 'prefix.fallback')
    assert.ok(fallback, '应记录 prefix.fallback 事件')
    assert.equal(fallback?.data?.reason, 'zero_hit')
    assert.ok(shared.inputs.some((item) => item.hasFullContext), '护栏前应有块带前缀')
    assert.ok(shared.inputs.some((item) => !item.hasFullContext), '护栏触发后其余块应回退块级上下文')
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
    const report = await runWorkflow(workDir, port, shared, { chunkConcurrency: 1, prefetchWindow: 2 })
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    const disabled = readEvents(workDir).find((event) => event.type === 'prefix.disabled')
    assert.ok(disabled, '应记录 prefix.disabled 事件')
    assert.equal(disabled?.data?.reason, 'too_large')
    assert.ok(shared.inputs.length > 0)
    assert.ok(shared.inputs.every((item) => !item.hasFullContext), '超预算时不得注入全文前缀')
  } finally {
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

test('f) PrefixCacheTracker：不可观测不标 WARM；冷启动连续 2 次 0 命中判失效', () => {
  const tracker = new PrefixCacheTracker()
  assert.equal(tracker.recordObservation({ observable: false, cachedTokens: 999, nowMs: 1_000 }), false)
  assert.equal(tracker.state, 'COLD')
  assert.equal(tracker.lastConfirmedAt, 0)

  const cold = new PrefixCacheTracker()
  assert.equal(cold.nextAction(1_000), 'warm')
  assert.equal(cold.recordObservation({ observable: true, cachedTokens: 0, nowMs: 2_000 }), false)
  assert.equal(cold.recordObservation({ observable: true, cachedTokens: 0, nowMs: 3_000 }), true, '连续 2 块 0 命中应判失效')
  assert.equal(cold.state, 'COLD')

  const warm = new PrefixCacheTracker()
  assert.equal(warm.recordObservation({ observable: true, cachedTokens: 400, nowMs: 4_000 }), false)
  assert.equal(warm.state, 'WARM')
  assert.equal(warm.nextAction(10_000), 'none')
})

test('g) prescan 每块只预扫一次上下文；全片证据表只构建一次并注入每个块的 ProposeInput', async () => {
  const temp = makeTemp('vt-prefix-global-', 6)
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort(6)
    const shared = sharedState()
    let globalCalls = 0
    let globalCues = 0
    const report = await runWorkflow(workDir, port, shared, {
      buildGlobalEvidence: async (cues: Array<unknown>) => {
        globalCalls += 1
        globalCues = cues.length
        return '【全片专名证据】卡提希娅 → 卡提希娅（官译）'
      }
    })
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(globalCalls, 1, '全片抽词只构建一次')
    assert.equal(globalCues, 6, '全片证据覆盖计划内全部 cue')
    assert.equal(port.contextCalls, 3, '3 个块各只预扫一次 calib_chunk_context（准备/提议阶段复用缓存）')
    assert.equal(shared.inputs.length, 3)
    assert.ok(shared.inputs.every((item) => item.hasGlobalEvidence), '每个块都应收到全局证据表')
    const event = readEvents(workDir).find((item) => item.type === 'evidence.global')
    assert.ok(event, '应记录 evidence.global 事件')
    assert.equal(event?.data?.cues, 6)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})