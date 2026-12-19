// @version 4.26.0

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibWorkflow,
  WorkflowCancelledError,
  type CalibProposer,
  type CalibToolPort,
  type ProposedChange,
  type ProposeInput,
  type WorkflowEvent
} from '../../packages/calib-workflow/src/index'

/**
 * 块级并发链路加固验证（2026-12-12，零真实 LLM / 零 Python 依赖）。
 *
 * 用内存 FakePort + 可控 stub proposer 精确观测：
 *  a) concurrency>1：多块 PROPOSE 真实时间重叠，逐块 COMMIT 仍串行按计划顺序；
 *  b) 连续两窗全部失败 → prefetchDisabled 自动降级串行，整轮不中断；
 *  c) concurrency=1：走原串行路径，无预取、无并发，不回归；
 *  e) resume：同 workDir 续跑按同一 chunkConcurrency 重建窗口，输出与不间断一致。
 * 另验证新增的 chunk.propose.started/finished 事件能按块区间时间戳还原重叠。
 */

const CUE_COUNT = 12
const CHUNK_COUNT = 6 // 每块 2 cue

interface Cue {
  cueIndex: number
  timing: string
  lines: string[]
}

function makeCues(): Cue[] {
  return Array.from({ length: CUE_COUNT }, (_, i) => ({
    cueIndex: i + 1,
    timing: `00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i + 1).padStart(2, '0')},000`,
    lines: [`English line ${i + 1}.`, `中文行${i + 1}`]
  }))
}

function chunkIdOf(index: number): string {
  return `chunk-${String(index + 1).padStart(3, '0')}`
}

/** 内存权威引擎替身：记录提交顺序/时刻，finalize 按已提交文本落盘。 */
class FakePort implements CalibToolPort {
  readonly commitOrder: string[] = []
  readonly commitIntervals: Array<{ chunkId: string; start: number; end: number }> = []
  private readonly cues = makeCues()
  private readonly text = new Map<number, string>()
  private revision = 0

  constructor() {
    for (const cue of this.cues) this.text.set(cue.cueIndex, cue.lines.join('\n'))
  }

  async start(): Promise<void> {}
  async close(): Promise<void> {}

  private cuesOfChunk(chunkId: string): Cue[] {
    const index = Number(chunkId.split('-')[1]) - 1
    return this.cues.slice(index * 2, index * 2 + 2)
  }

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    if (name === 'calib_session_open') return { sessionId: 's1', cueCount: CUE_COUNT } as T
    if (name === 'calib_plan') {
      const chunks = Array.from({ length: CHUNK_COUNT }, (_, i) => ({
        chunkId: chunkIdOf(i),
        startIndex: i * 2 + 1,
        endIndex: i * 2 + 2,
        cueCount: 2
      }))
      return { sessionId: 's1', chunks, count: chunks.length } as T
    }
    if (name === 'calib_chunk_context') {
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
      const start = Date.now()
      const changes = (args.changes as ProposedChange[] | undefined) ?? []
      for (const change of changes) this.text.set(change.cueIndex, change.text)
      this.revision += 1
      this.commitOrder.push(chunkId)
      // 提交本身极快；给一个可测的最小间隔以证明 COMMIT 串行不重叠。
      await new Promise((resolve) => setTimeout(resolve, 5))
      this.commitIntervals.push({ chunkId, start, end: Date.now() })
      return {
        ok: true,
        sessionId: 's1',
        chunkId,
        committed: changes.length,
        revision: this.revision
      } as T
    }
    if (name === 'calib_finalize') {
      const outPath = String(args.outPath)
      const blocks = this.cues.map((cue) => {
        const text = this.text.get(cue.cueIndex) ?? cue.lines.join('\n')
        return `${cue.cueIndex}\n${cue.timing}\n${text}`
      })
      const content = `${blocks.join('\n\n')}\n`
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, content, 'utf8')
      return {
        outputPath: outPath,
        sha256: createHash('sha256').update(content).digest('hex'),
        cueCount: CUE_COUNT,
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

/** 确定性提议：把本块第一条 cue 的中文行追加标记。可配置延迟与「每块首次失败」。 */
class StubProposer implements CalibProposer {
  maxActive = 0
  private active = 0
  readonly spans: Array<{ chunkId: string; start: number; end: number }> = []

  constructor(
    private readonly delayMs = 50,
    private readonly shared?: { active: number; maxActive: number },
    /** 共享 attempts 表：每块第一次 propose 失败、之后成功（确定性触发整窗失败）。 */
    private readonly failFirst?: { attempts: Map<string, number> }
  ) {}

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    const chunkId = input.chunk.chunkId
    const start = Date.now()
    this.active += 1
    this.maxActive = Math.max(this.maxActive, this.active)
    if (this.shared) {
      this.shared.active += 1
      this.shared.maxActive = Math.max(this.shared.maxActive, this.shared.active)
    }
    try {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs))
      if (this.failFirst) {
        const attempt = (this.failFirst.attempts.get(chunkId) ?? 0) + 1
        this.failFirst.attempts.set(chunkId, attempt)
        if (attempt === 1) throw new Error('TEST：首次提议失败')
      }
      const cue = input.chunk.cues[0]!
      const lines = cue.lines.map((line, i) => (i === cue.lines.length - 1 ? `${line}（校准）` : line))
      return [{ cueIndex: cue.cueIndex, text: lines.join('\n') }]
    } finally {
      this.active -= 1
      if (this.shared) this.shared.active -= 1
      this.spans.push({ chunkId, start, end: Date.now() })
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

function workflow(
  workDir: string,
  port: CalibToolPort,
  proposer: CalibProposer,
  createProposer: () => CalibProposer,
  concurrency: number,
  extra: Record<string, unknown> = {}
) {
  return new CalibWorkflow({
    sourcePath: path.join(path.dirname(workDir), 'source.srt'),
    mode: 'windowed-concurrency',
    workDir,
    maxCues: 2,
    maxChars: 3000,
    proposer,
    createProposer,
    chunkConcurrency: concurrency,
    createPort: () => port,
    ...extra
  })
}

function makeTemp(prefix: string): string {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  // runner 要求源文件存在；内容不参与 FakePort 逻辑，写一份占位即可。
  fs.writeFileSync(
    path.join(temp, 'source.srt'),
    makeCues()
      .map((cue) => `${cue.cueIndex}\n${cue.timing}\n${cue.lines.join('\n')}`)
      .join('\n\n') + '\n',
    'utf8'
  )
  return temp
}

/** 区间重叠对数（严格相交，端点相接不算）。 */
function overlappingPairs(intervals: Array<{ start: number; end: number }>): number {
  let pairs = 0
  for (let i = 0; i < intervals.length; i += 1) {
    for (let j = i + 1; j < intervals.length; j += 1) {
      const a = intervals[i]!
      const b = intervals[j]!
      if (a.start < b.end && b.start < a.end) pairs += 1
    }
  }
  return pairs
}

test('a) concurrency>1：PROPOSE 真实重叠，COMMIT 串行按计划顺序', async () => {
  const temp = makeTemp('vt-conc-overlap-')
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort()
    const shared = { active: 0, maxActive: 0 }
    const primary = new StubProposer(50, shared)
    const report = await workflow(workDir, port, primary, () => new StubProposer(50, shared), 3, {
      prefetchWindow: 6
    }).run()

    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.concurrency?.chunkConcurrency, 3)
    assert.equal(report.concurrency?.prefetchHits, 6, '六块都应命中预取')
    assert.equal(report.concurrency?.prefetchDisabled, false)

    // 真实时间重叠：跨 worker 峰值并发达到 3。
    assert.equal(shared.maxActive, 3, '三 worker 应真实同时在飞')
    assert.equal(primary.maxActive, 1, 'primary 只承担 worker0，自身串行')
    // 提交顺序严格等于计划顺序（串行归位）。
    assert.deepEqual(
      port.commitOrder,
      Array.from({ length: CHUNK_COUNT }, (_, i) => chunkIdOf(i))
    )
    // COMMIT 区间互不重叠（逐块串行提交）。
    assert.equal(overlappingPairs(port.commitIntervals), 0, 'COMMIT 不得重叠')

    // 新增事件能还原并发重叠：chunk.propose.* 区间存在相交对。
    const events = readEvents(workDir)
    const started = events.filter((e) => e.type === 'chunk.propose.started')
    const finished = events.filter((e) => e.type === 'chunk.propose.finished')
    assert.equal(started.length, 6)
    assert.equal(finished.length, 6)
    const spans = started.map((s) => {
      const f = finished.find((e) => e.chunkId === s.chunkId)!
      return { start: Date.parse(s.at), end: Date.parse(f.at) }
    })
    assert.ok(overlappingPairs(spans) > 0, '并发提议区间应存在时间重叠')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('b) 连续两窗全失败 → 自动降级串行，整轮不中断', async () => {
  const temp = makeTemp('vt-conc-degrade-')
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort()
    const failFirst = { attempts: new Map<string, number>() }
    const primary = new StubProposer(20, undefined, failFirst)
    const report = await workflow(workDir, port, primary, () => new StubProposer(20, undefined, failFirst), 2, {
      prefetchWindow: 2
    }).run()

    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.concurrency?.prefetchDisabled, true, '连续两窗全失败应降级')
    assert.equal(report.committedChunks, CHUNK_COUNT, '降级后整轮仍完成全部块')
    assert.equal(report.skippedChunks?.length ?? 0, 0, '不应有块被跳过')
    assert.ok((report.concurrency?.prefetchFallbacks ?? 0) >= 4, '前两窗四块回退串行')
    assert.deepEqual(
      port.commitOrder,
      Array.from({ length: CHUNK_COUNT }, (_, i) => chunkIdOf(i))
    )
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('c) concurrency=1：原串行路径不回归（无预取/无并发）', async () => {
  const temp = makeTemp('vt-conc-serial-')
  try {
    const workDir = path.join(temp, 'run')
    const port = new FakePort()
    const primary = new StubProposer(20)
    const report = await workflow(workDir, port, primary, () => new StubProposer(20), 1).run()

    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.concurrency?.chunkConcurrency, 1)
    assert.equal(report.concurrency?.windowSize, 1)
    assert.equal(report.concurrency?.prefetchHits, 0)
    assert.equal(primary.maxActive, 1, '串行路径任何时刻只有一块在提议')
    assert.deepEqual(
      port.commitOrder,
      Array.from({ length: CHUNK_COUNT }, (_, i) => chunkIdOf(i))
    )
    // 串行路径不产生并发提议事件。
    const events = readEvents(workDir)
    assert.equal(events.filter((e) => e.type === 'chunk.propose.started').length, 0)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('e) resume：同 chunkConcurrency 重建窗口，输出与不间断一致', async () => {
  const temp = makeTemp('vt-conc-resume-')
  try {
    // 参照：不间断完整运行。
    const controlDir = path.join(temp, 'control')
    const controlPort = new FakePort()
    const control = await workflow(
      controlDir,
      controlPort,
      new StubProposer(20),
      () => new StubProposer(20),
      3,
      { prefetchWindow: 6 }
    ).run()
    const controlHash = control.outputSha256

    // 实验：提交两块后取消，模拟中断。
    const killDir = path.join(temp, 'kill')
    const controller = new AbortController()
    const killPort = new FakePort()
    const interrupted = workflow(killDir, killPort, new StubProposer(20), () => new StubProposer(20), 3, {
      prefetchWindow: 6,
      signal: controller.signal,
      onCheckpoint: (_event: WorkflowEvent, commitCount: number) => {
        if (commitCount >= 2) controller.abort()
      }
    })
    await assert.rejects(() => interrupted.run(), (error: unknown) => error instanceof WorkflowCancelledError)
    assert.equal(killPort.commitOrder.length, 2, '中断前恰好提交两块')

    // 续跑：同 workDir、同 concurrency=3，新信号。
    const resumePort = new FakePort()
    const resumed = await workflow(killDir, resumePort, new StubProposer(20), () => new StubProposer(20), 3, {
      prefetchWindow: 6
    }).run()

    assert.equal(resumed.resumed, true)
    assert.equal(resumed.replayedCommits, 2)
    assert.equal(resumed.concurrency?.chunkConcurrency, 3, 'resume 沿用同一并发度')
    assert.equal(resumed.committedChunks, CHUNK_COUNT)
    assert.ok((resumed.concurrency?.prefetchHits ?? 0) >= 4, '剩余四块仍走窗口预取')
    assert.equal(resumed.outputSha256, controlHash, '续跑输出与不间断逐字一致')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})