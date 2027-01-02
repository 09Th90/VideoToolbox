
/**
 * pipeline-daemon 主进程 supervisor 单元测试（fake transport，不 spawn 真 Python）。
 * 运行：node --import tsx --test tools/pipeline/daemon.test.ts
 *
 * 覆盖验收点（b-2-interface-freeze.md §3 硬约束）：
 * 1. ready 握手：spawn → ready 帧才算就绪；startupMs 记录进主进程日志；
 * 2. req-resp 关联：requestId ↔ Promise resolver，乱序响应不错配；
 * 3. state 差分帧 seq 单调：乱序 / 过期帧丢弃；log 帧逐条转发；
 * 4. 崩溃重启预算 ≤3：退出码 1 连崩 3 次后转 failed，第 4 次不再新建 transport；
 * 5. 退出码 2 / 3 配置性失败：不重启直接 failed；退出码 0 干净退出不重启；
 * 6. dispose 收口：quit 帧 → stdin EOF → 宽限 → killProcessTree（fake 打桩断言序列）；
 * 7. 产品 spawn 参数白名单：默认 launch 序列化后不含 --fake-stages / --allow-prod-state；
 * 8. 未就绪 / 失败时 command() 返回 ok:false 失败信封，不抛异常、不伪造 ready；
 * 9. 本地非法 action 拒绝（invalid-request），不启动 daemon。
 *
 * 真 Python 端到端归 tools/pipeline/python.test.ts（数据根指 %TEMP% + --fake-stages）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  PIPELINE_QUIT_GRACE_MS,
  PIPELINE_RESTART_LIMIT,
  PipelineDaemonError,
  PipelineDaemonService,
  assertProductionArgvAllowed,
  buildPipelineArgv,
  parsePipelineFrame,
  resolvePipelineLaunchConfig,
  type PipelineDaemonDeps,
  type PipelineLaunchConfig,
  type PipelineTransport
} from '../../apps/desktop/src/main/services/pipeline-daemon'
import { resetPythonCliConfig } from '../../apps/desktop/src/main/services/python-cli'
import type {
  PipelineCommandAction,
  PipelineCommandResult,
  PipelineLogEvent,
  PipelineStateEvent
} from '../../apps/desktop/src/shared/types'

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function waitFor(cond: () => boolean, timeoutMs = 1500, stepMs = 5): Promise<void> {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor 超时')
    await sleep(stepMs)
  }
}

/* ------------------------------------------------------------------ *
 * fake transport
 * ------------------------------------------------------------------ */

class FakeTransport implements PipelineTransport {
  private static seq = 0
  readonly pid = 5200 + FakeTransport.seq++
  readonly written: string[] = []
  readonly calls: string[] = []
  ended = false
  killed = false
  private dataCb: ((chunk: string) => void) | undefined
  private stderrCb: ((line: string) => void) | undefined
  private closeCb: ((code: number | null) => void) | undefined
  private errorCb: ((error: Error) => void) | undefined

  write(line: string): boolean {
    if (this.ended || this.killed) return false
    this.calls.push('write')
    this.written.push(line)
    return true
  }

  end(): void {
    this.calls.push('end')
    this.ended = true
  }

  kill(): void {
    this.calls.push('kill')
    this.killed = true
  }

  onData(cb: (chunk: string) => void): void {
    this.dataCb = cb
  }

  onStderr(cb: (line: string) => void): void {
    this.stderrCb = cb
  }

  onClose(cb: (code: number | null) => void): void {
    this.closeCb = cb
  }

  onError(cb: (error: Error) => void): void {
    this.errorCb = cb
  }

  emitLine(obj: unknown): void {
    this.dataCb?.(JSON.stringify(obj) + '\n')
  }

  emitText(text: string): void {
    this.dataCb?.(text)
  }

  emitStderr(line: string): void {
    this.stderrCb?.(line)
  }

  emitClose(code: number | null = null): void {
    this.closeCb?.(code)
  }

  emitError(error: Error): void {
    this.errorCb?.(error)
  }

  frames(): Array<Record<string, unknown>> {
    return this.written.map((line) => JSON.parse(line) as Record<string, unknown>)
  }
}

interface Harness {
  daemon: PipelineDaemonService
  transports: FakeTransport[]
  states: PipelineStateEvent[]
  logs: PipelineLogEvent[]
  supervisorLogs: Array<{ scope: string; text: string; level: 'info' | 'warn' | 'error' }>
}

function makeHarness(overrides: Partial<PipelineDaemonDeps & Record<string, unknown>> = {}): Harness {
  const transports: FakeTransport[] = []
  const states: PipelineStateEvent[] = []
  const logs: PipelineLogEvent[] = []
  const supervisorLogs: Harness['supervisorLogs'] = []
  const daemon = new PipelineDaemonService({
    transport: () => {
      const transport = new FakeTransport()
      transports.push(transport)
      return transport
    },
    onState: (payload) => states.push(payload),
    onLog: (payload) => logs.push(payload),
    log: (scope, text, level) => supervisorLogs.push({ scope, text, level: level ?? 'info' }),
    // 测试里 dispose 收口不等真实 1.5s 宽限
    sleep: async () => {},
    ...overrides
  })
  return { daemon, transports, states, logs, supervisorLogs }
}

/** 走完 spawn → ready 握手。 */
async function startReady(harness: Harness, readyOverrides: Record<string, unknown> = {}): Promise<void> {
  const started = harness.daemon.start()
  await waitFor(() => harness.transports.length > 0)
  harness.transports[0].emitLine({ event: 'ready', pid: harness.transports[0].pid, protocol: '1.0.0', startupMs: 923.4, stateFile: '<temp>/pipeline_state.json', fakeStages: false, ...readyOverrides })
  await waitFor(() => harness.daemon.ready)
  assert.equal(harness.daemon.ready, true)
}

function respOf(frame: Record<string, unknown>, ok: boolean, result: unknown = null): Record<string, unknown> {
  return {
    version: '1.0.0',
    requestId: frame.requestId,
    op: frame.op,
    ok,
    status: ok ? 'ok' : 'failed',
    error: ok ? null : { code: 'internal', message: 'daemon 拒绝', detail: null, retryable: false },
    result
  }
}

/* ------------------------------------------------------------------ *
 * 1. ready 握手与 startupMs 记录
 * ------------------------------------------------------------------ */

test('握手：spawn 后只有收到 ready 帧才算就绪；startupMs 记入主进程日志', async () => {
  const harness = makeHarness()
  const started = harness.daemon.start()
  await waitFor(() => harness.transports.length === 1)
  assert.equal(harness.daemon.ready, false, 'ready 帧未到不应就绪')
  assert.equal(harness.daemon.state, 'starting')

  harness.transports[0].emitLine({ event: 'ready', pid: 5201, protocol: '1.0.0', startupMs: 1024.7, stateFile: '<temp>/pipeline_state.json', fakeStages: false })
  await waitFor(() => harness.daemon.ready)
  assert.equal(harness.daemon.ready, true)
  assert.equal(harness.daemon.state, 'ready')

  const readyLog = harness.supervisorLogs.find((entry) => entry.text.includes('daemon 已就绪'))
  assert.ok(readyLog, '就绪应记一条主进程日志')
  assert.match(readyLog?.text ?? '', /1024\.7ms/, 'ready 帧的 startupMs 应进入日志')
  assert.equal(typeof started, 'undefined', 'start() 为懒启动门面，不返回 Promise')
})

test('ready 握手超时按崩溃重启处理；超上限进入 failed，command 返回失败信封', async () => {
  const harness = makeHarness({ readyTimeoutMs: 40, restartLimit: 1 })
  harness.daemon.start()
  await waitFor(() => harness.transports.length === 2, 1000)
  await waitFor(() => harness.daemon.state === 'failed', 1000)
  assert.ok(harness.daemon.lastError, 'failed 应留 lastError 原因')
  assert.equal(harness.transports.length, 2, 'restartLimit=1 → 初次 spawn + 1 次重启')

  const result = await harness.daemon.command({ op: 'pipeline.status' })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.error?.code, 'engine-error')
  assert.equal(harness.transports.length, 2, 'failed 后不再新建 transport')
})

/* ------------------------------------------------------------------ *
 * 2. requestId 关联并发响应
 * ------------------------------------------------------------------ */

test('req-resp 关联：并发请求按 requestId 匹配，乱序响应不错配', async () => {
  const harness = makeHarness()
  await startReady(harness)

  const first = harness.daemon.command({ op: 'pipeline.addLink', params: { url: 'https://example.com/ep1' } })
  const second = harness.daemon.command({ op: 'pipeline.setWorkers', params: { workers: 5 } })
  await waitFor(() => harness.transports[0].written.length >= 2)

  const frames = harness.transports[0].frames()
  const addFrame = frames.find((frame) => frame.op === 'pipeline.addLink')
  const workersFrame = frames.find((frame) => frame.op === 'pipeline.setWorkers')
  assert.ok(typeof addFrame?.requestId === 'string')
  assert.ok(typeof workersFrame?.requestId === 'string')
  assert.notEqual(addFrame?.requestId, workersFrame?.requestId)

  // 乱序回包：后发的 setWorkers 先回（失败），先发的 addLink 后回（成功）
  harness.transports[0].emitLine(respOf(workersFrame!, false))
  harness.transports[0].emitLine(respOf(addFrame!, true, { jobId: 'link_abc123', message: '已入队', existing: false }))

  const workersResult = (await second) as PipelineCommandResult
  const addResult = (await first) as PipelineCommandResult
  assert.equal(addResult.ok, true, 'addLink 应拿到自己的成功响应')
  assert.equal((addResult.result as { jobId: string }).jobId, 'link_abc123')
  assert.equal(workersResult.ok, false, 'setWorkers 应拿到自己的失败响应')
  assert.equal(workersResult.error?.code, 'internal')
})

test('响应缺关联 requestId 时丢弃，不影响其他在途请求', async () => {
  const harness = makeHarness()
  await startReady(harness)

  const pending = harness.daemon.command({ op: 'pipeline.status' })
  await waitFor(() => harness.transports[0].written.length >= 1)
  const frame = harness.transports[0].frames()[0]

  harness.transports[0].emitLine({ version: '1.0.0', requestId: null, op: frame.op, ok: true, status: 'ok', error: null, result: null })
  harness.transports[0].emitLine(respOf(frame, true, { auto: true, workers: 3, running: [], jobs: [] }))
  const result = await pending
  assert.equal(result.ok, true)
})

/* ------------------------------------------------------------------ *
 * 3. state 帧 seq 单调；4. log 帧逐条转发
 * ------------------------------------------------------------------ */

test('state 差分帧：seq 递增才转发；乱序 / 过期帧丢弃；log 帧逐条转发不拦截', async () => {
  const harness = makeHarness()
  await startReady(harness)

  harness.transports[0].emitLine({ type: 'pipeline:state', seq: 1, ts: '2026-11-30T10:00:00', changed: { auto: false }, removed: [] })
  harness.transports[0].emitLine({ type: 'pipeline:state', seq: 2, ts: '2026-11-30T10:00:01', changed: { workers: 5 }, removed: [] })
  // 过期 / 乱序：seq 2 重复到达、seq 0 非法，均应丢弃
  harness.transports[0].emitLine({ type: 'pipeline:state', seq: 2, ts: '2026-11-30T10:00:02', changed: { auto: true }, removed: [] })
  harness.transports[0].emitLine({ type: 'pipeline:state', seq: 0, ts: '2026-11-30T10:00:03', changed: { auto: true }, removed: [] })
  harness.transports[0].emitLine({ type: 'pipeline:state', seq: 3, ts: '2026-11-30T10:00:04', changed: { running: ['link_x:download'] }, removed: [] })

  await waitFor(() => harness.states.length === 3)
  assert.deepEqual(harness.states.map((s) => s.seq), [1, 2, 3])
  assert.equal(harness.states[0].changed.auto, false)
  assert.equal(harness.states[1].changed.workers, 5)
  assert.deepEqual(harness.states[2].removed, [])

  // log 帧逐条转发，不做 seq 水位拦截
  harness.transports[0].emitLine({ type: 'pipeline:log', seq: 1, ts: '2026-11-30T10:00:00', scope: 'pipeline', level: 'info', message: '第一条日志' })
  harness.transports[0].emitLine({ type: 'pipeline:log', seq: 2, ts: '2026-11-30T10:00:01', scope: 'pipeline', level: 'warn', message: '第二条日志' })
  harness.transports[0].emitLine({ type: 'pipeline:log', seq: 1, ts: '2026-11-30T10:00:02', scope: 'pipeline', level: 'err', message: '过期 seq 的日志仍逐条转发' })
  await waitFor(() => harness.logs.length === 3)
  assert.deepEqual(harness.logs.map((l) => l.message), ['第一条日志', '第二条日志', '过期 seq 的日志仍逐条转发'])
  assert.equal(harness.logs[1].level, 'warn')
})

test('onLog 载荷透传：注册回调逐条收到完整 PipelineLogEvent，字段与发送帧一致、不重包', async () => {
  const incoming: PipelineLogEvent[] = []
  const transports: FakeTransport[] = []
  const daemon = new PipelineDaemonService({
    transport: () => {
      const transport = new FakeTransport()
      transports.push(transport)
      return transport
    },
    onState: () => {},
    onLog: (payload) => incoming.push(payload),
    sleep: async () => {}
  })
  daemon.start()
  await waitFor(() => transports.length === 1)
  transports[0].emitLine({ event: 'ready', pid: 5301, protocol: '1.0.0', startupMs: 760, stateFile: '<temp>/pipeline_state.json', fakeStages: false })
  await waitFor(() => daemon.ready)

  const frame = {
    type: 'pipeline:log',
    seq: 7,
    ts: '2026-11-30T10:20:30.123Z',
    scope: 'pipeline',
    level: 'err' as const,
    message: '下载分片校验失败'
  }
  transports[0].emitLine(frame)
  await waitFor(() => incoming.length === 1)

  const payload = incoming[0]
  assert.equal(payload.type, 'pipeline:log')
  assert.equal(payload.seq, 7)
  assert.equal(payload.ts, frame.ts)
  assert.equal(payload.scope, 'pipeline')
  assert.equal(payload.level, 'err')
  assert.equal(payload.message, frame.message)
  // 不重包：顶层键与冻结事件形状一致（type/seq/ts/scope/level/message）
  assert.deepEqual(Object.keys(payload).sort(), ['level', 'message', 'scope', 'seq', 'ts', 'type'])
})

/* ------------------------------------------------------------------ *
 * 5. 退出码 1 连崩 3 次 → failed，第 4 次不再重启
 * ------------------------------------------------------------------ */

test('退出码 1 崩溃：自动重启 ≤3 次；第 4 次崩溃转 failed，不再新建 transport', async () => {
  const harness = makeHarness({ restartLimit: PIPELINE_RESTART_LIMIT })
  await startReady(harness)

  for (let crash = 1; crash <= PIPELINE_RESTART_LIMIT; crash += 1) {
    const before = harness.transports.length
    harness.transports[before - 1].emitClose(1)
    const restarted = harness.daemon.start()
    await waitFor(() => harness.transports.length === before + 1)
    harness.transports[before].emitLine({ event: 'ready', pid: harness.transports[before].pid, protocol: '1.0.0', startupMs: 880, stateFile: '<temp>/pipeline_state.json', fakeStages: false })
    await waitFor(() => harness.daemon.ready)
    assert.equal(harness.daemon.restartCount, crash, `第 ${crash} 次崩溃后重启计数应为 ${crash}`)
    assert.equal(harness.daemon.state, 'ready')
  }

  assert.equal(harness.transports.length, 4)
  harness.transports[3].emitClose(1)
  await waitFor(() => harness.daemon.state === 'failed')
  assert.match(harness.supervisorLogs.map((e) => e.text).join('\n'), /已达到重启上限/)
  assert.equal(harness.transports.length, 4, '达到上限后不再新建 transport')

  const result = await harness.daemon.command({ op: 'pipeline.status' })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'internal')
})

/* ------------------------------------------------------------------ *
 * 6. 退出码 2 / 3 配置性失败：不重启直接 failed
 * ------------------------------------------------------------------ */

test('退出码 2（already-running）：不重启直接 failed，错误码透传 already-running', async () => {
  const harness = makeHarness()
  await startReady(harness)

  harness.transports[0].emitClose(2)
  await waitFor(() => harness.daemon.state === 'failed')
  assert.equal(harness.transports.length, 1, '配置性失败不得重启')
  assert.match(harness.daemon.lastError ?? '', /单实例冲突/)

  const result = await harness.daemon.command({ op: 'pipeline.status' })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'already-running')
})

test('退出码 3（refuse-prod-state）：不重启直接 failed，错误码透传 refuse-prod-state', async () => {
  const harness = makeHarness()
  await startReady(harness)

  harness.transports[0].emitClose(3)
  await waitFor(() => harness.daemon.state === 'failed')
  assert.equal(harness.transports.length, 1, '配置性失败不得重启')
  assert.match(harness.daemon.lastError ?? '', /refuse-prod-state/)

  const result = await harness.daemon.command({ op: 'pipeline.status' })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'refuse-prod-state')
})

test('启动期退出码 2/3：握手前被拒，不进入重启循环', async () => {
  const harness = makeHarness({ restartLimit: 3 })
  harness.daemon.start()
  await waitFor(() => harness.transports.length === 1)
  harness.transports[0].emitClose(3)
  await waitFor(() => harness.daemon.state === 'failed')
  assert.equal(harness.transports.length, 1, '启动期配置性失败不得重试 spawn')
  assert.match(harness.daemon.lastError ?? '', /refuse-prod-state/)
})

test('退出码 0 干净退出：不重启，转 failed 并留原因', async () => {
  const harness = makeHarness()
  await startReady(harness)
  harness.transports[0].emitClose(0)
  await waitFor(() => harness.daemon.state === 'failed')
  assert.equal(harness.transports.length, 1, '干净退出不重启')
  assert.match(harness.daemon.lastError ?? '', /干净退出/)
})

/* ------------------------------------------------------------------ *
 * 7. dispose 收口：quit → EOF → 宽限 → killProcessTree
 * ------------------------------------------------------------------ */

test('dispose：quit 帧 → stdin EOF → 宽限 → kill 进程树；调用序列正确且幂等', async () => {
  const harness = makeHarness()
  await startReady(harness)
  const transport = harness.transports[0]

  await harness.daemon.dispose('测试退出')
  const ops = transport.frames().map((frame) => frame.op)
  assert.ok(ops.includes('pipeline.quit'), '应先发 pipeline.quit 帧')
  assert.equal(transport.ended, true, 'quit 后应关闭 stdin（EOF 是合法退出信号）')
  assert.equal(transport.killed, true, '宽限后应终止进程树')
  assert.equal(harness.daemon.state, 'idle')
  assert.equal(harness.daemon.lastError, null)

  // 调用序列：write(quit) → end → kill
  const writeIdx = transport.calls.indexOf('write')
  const endIdx = transport.calls.indexOf('end')
  const killIdx = transport.calls.indexOf('kill')
  assert.ok(writeIdx >= 0 && endIdx > writeIdx && killIdx > endIdx, '收口序列应为 write → end → kill')

  // 幂等：再次 dispose 是空操作
  await harness.daemon.dispose('测试退出')
  assert.equal(harness.daemon.state, 'idle')
  assert.equal(harness.transports.length, 1)
})

test('退出宽限常量冻结为 1500ms（照 player daemon 收口口径）', () => {
  assert.equal(PIPELINE_QUIT_GRACE_MS, 1500)
  assert.equal(PIPELINE_RESTART_LIMIT, 3)
})

/* ------------------------------------------------------------------ *
 * 8. 产品启动参数白名单
 * ------------------------------------------------------------------ */

function tempPythonRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-pipe-launch-'))
  fs.mkdirSync(path.join(root, 'src', 'features'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'features', '_pipeline_daemon.py'), '# fake daemon\n', 'utf8')
  return root
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Windows 上目录可能短暂被占用 */
  }
}

test('白名单：默认 launch 序列化后不含 --fake-stages / --allow-prod-state', () => {
  resetPythonCliConfig()
  const root = tempPythonRoot()
  try {
    const launch = resolvePipelineLaunchConfig({ VT_PYTHON_ROOT: root })
    const argv = buildPipelineArgv(launch)
    assert.ok(!argv.includes('--fake-stages'), '产品 argv 不得含 --fake-stages')
    assert.ok(!argv.includes('--allow-prod-state'), '产品 argv 不得含 --allow-prod-state')
    assert.ok(!argv.includes('--data-root'), '产品默认不传 --data-root（Python 解析同源 DATA_DIR）')
    assert.equal(argv[0], path.join(root, 'src', 'features', '_pipeline_daemon.py'))
  } finally {
    cleanupDir(root)
    resetPythonCliConfig()
  }
})

test('白名单：argv 出现禁带旗标时 assertProductionArgvAllowed 拒启', () => {
  assert.throws(
    () => assertProductionArgvAllowed(['/x/_pipeline_daemon.py', '--fake-stages']),
    /--fake-stages/
  )
  assert.throws(
    () => assertProductionArgvAllowed(['/x/_pipeline_daemon.py', '--allow-prod-state']),
    /--allow-prod-state/
  )
  assert.doesNotThrow(() => assertProductionArgvAllowed(['/x/_pipeline_daemon.py']))
})

test('测试隔离 launch 可显式携带 fake 旗标（testIsolation 标记），argv 逐字段正确', () => {
  const launch: PipelineLaunchConfig = {
    root: 'D:/python-root',
    executable: 'python',
    entry: 'D:/python-root/src/features/_pipeline_daemon.py',
    dataRoot: path.join(os.tmpdir(), 'vt-pipe-isolate'),
    fakeStages: true,
    testIsolation: true
  }
  const argv = buildPipelineArgv(launch)
  assert.ok(argv.includes('--data-root'))
  assert.ok(argv.includes('--fake-stages'))
  assert.ok(!argv.includes('--allow-prod-state'))
})

/* ------------------------------------------------------------------ *
 * 9. 未就绪 / 失败时 command 返回失败信封；本地非法 action 拒绝
 * ------------------------------------------------------------------ */

test('未配置 Python 根：command 返回 engine-error 失败信封，不抛异常、不伪造 ready', async () => {
  resetPythonCliConfig()
  const daemon = new PipelineDaemonService({
    onState: () => {},
    onLog: () => {},
    log: () => {}
  })
  const result = await daemon.command({ op: 'pipeline.status' })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.error?.code, 'engine-error')
  assert.equal(daemon.state, 'failed')
  assert.ok(daemon.lastError)
  resetPythonCliConfig()
})

test('本地非法 action 拒绝（invalid-request），不启动 daemon', async () => {
  const harness = makeHarness()
  const badActions: Array<unknown> = [
    null,
    'status',
    {},
    { op: 'nope' },
    { op: 'pipeline.addLink', params: { url: '   ' } },
    { op: 'pipeline.addLink' },
    { op: 'pipeline.retry', params: { jobId: '' } },
    { op: 'pipeline.setAuto', params: { flag: 'yes' } },
    { op: 'pipeline.setWorkers', params: { workers: 0 } },
    { op: 'pipeline.setWorkers', params: { workers: 9 } },
    { op: 'pipeline.setWorkers', params: { workers: 1.5 } }
  ]
  for (const bad of badActions) {
    const result = await harness.daemon.command(bad as PipelineCommandAction)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(bad)}`)
    assert.equal(result.status, 'failed')
    assert.equal(result.error?.code, 'invalid-request')
  }
  assert.equal(harness.transports.length, 0, '本地拒绝不得 spawn daemon')
})

test('非 JSON 行与 bye 诊断帧：降级日志，不产生 state/log 事件', async () => {
  const harness = makeHarness()
  await startReady(harness)

  harness.transports[0].emitText('this is not json\n')
  harness.transports[0].emitLine({ event: 'bye', clean: true })
  await sleep(20)

  assert.equal(harness.states.length, 0)
  assert.equal(harness.logs.length, 0)
  assert.ok(harness.supervisorLogs.some((entry) => entry.text.includes('this is not json')))
  assert.ok(harness.supervisorLogs.some((entry) => entry.text.includes('bye')))
})

test('daemon 响应失败信封：error 结构原样透传，status 映射到 failed/timeout/canceled', async () => {
  const harness = makeHarness()
  await startReady(harness)

  const pending = harness.daemon.command({ op: 'pipeline.retry', params: { jobId: 'link_miss' } })
  await waitFor(() => harness.transports[0].written.length >= 1)
  const frame = harness.transports[0].frames()[0]
  harness.transports[0].emitLine({
    version: '1.0.0',
    requestId: frame.requestId,
    op: frame.op,
    ok: false,
    status: 'failed',
    error: { code: 'job-not-found', message: '任务不存在：link_miss', detail: null, retryable: false },
    result: null
  })
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'job-not-found')
  assert.equal(result.error?.message, '任务不存在：link_miss')
})

/* ------------------------------------------------------------------ *
 * 10. 双向校准调用帧（pipeline:call ↔ pipeline:callResp）
 * ------------------------------------------------------------------ */

test('双向校准帧解析：pipeline:call 与 pipeline:callResp 不被误判为请求/响应信封', () => {
  const call = parsePipelineFrame(
    JSON.stringify({ type: 'pipeline:call', id: 'call-1', method: 'calib.round.start', params: { pass: 1, outPath: 'D:/out.srt' } })
  )
  assert.ok(call && call.kind === 'call')
  assert.equal(call.id, 'call-1')
  assert.equal(call.method, 'calib.round.start')
  assert.deepEqual(call.params, { pass: 1, outPath: 'D:/out.srt' })

  const resp = parsePipelineFrame(
    JSON.stringify({ type: 'pipeline:callResp', id: 'call-1', ok: true, result: { jobId: 'job-1' } })
  )
  assert.ok(resp && resp.kind === 'callResp')
  assert.equal(resp.ok, true)
  assert.deepEqual(resp.result, { jobId: 'job-1' })

  const err = parsePipelineFrame(
    JSON.stringify({ type: 'pipeline:callResp', id: 'call-2', ok: false, error: { code: 'busy', message: '已有校准作业正在运行' } })
  )
  assert.ok(err && err.kind === 'callResp')
  assert.equal(err.ok, false)
  assert.deepEqual(err.error, { code: 'busy', message: '已有校准作业正在运行' })

  assert.equal(parsePipelineFrame(JSON.stringify({ type: 'pipeline:call', id: '', method: 'x' })), null)
  assert.equal(parsePipelineFrame(JSON.stringify({ type: 'pipeline:callResp', id: '' })), null)
})

test('pipeline:call：异步调用 onCalibCall 并按调用 id 回写 pipeline:callResp', async () => {
  const received: Array<{ method: string; params: Record<string, unknown> }> = []
  const harness = makeHarness({
    onCalibCall: async (method, params) => {
      received.push({ method, params })
      return { ok: true, result: { jobId: 'job-1', outPath: 'D:/work/a.calib.srt' } }
    }
  })
  await startReady(harness)

  harness.transports[0].emitLine({
    type: 'pipeline:call',
    id: 'call-start-1',
    method: 'calib.round.start',
    params: { sourcePath: 'D:/a.srt', outPath: 'D:/work/a.calib.srt', mode: 'bi', pass: 1 }
  })
  await waitFor(() => harness.transports[0].frames().some((frame) => frame.type === 'pipeline:callResp'))

  const response = harness.transports[0].frames().find((frame) => frame.type === 'pipeline:callResp')
  assert.deepEqual(response, {
    type: 'pipeline:callResp',
    id: 'call-start-1',
    ok: true,
    result: { jobId: 'job-1', outPath: 'D:/work/a.calib.srt' }
  })
  assert.equal(received.length, 1)
  assert.equal(received[0].method, 'calib.round.start')
  assert.equal(received[0].params.pass, 1)
  assert.equal(harness.states.length, 0)
  assert.equal(harness.logs.length, 0)
})

test('pipeline:call：未装配回调返回 unavailable；回调抛错返回 internal，均不崩溃', async () => {
  const missing = makeHarness()
  await startReady(missing)
  missing.transports[0].emitLine({ type: 'pipeline:call', id: 'c1', method: 'calib.round.status', params: { jobId: 'j1' } })
  await waitFor(() => missing.transports[0].frames().some((frame) => frame.type === 'pipeline:callResp'))
  const r1 = missing.transports[0].frames().find((frame) => frame.type === 'pipeline:callResp')
  assert.equal(r1?.ok, false)
  assert.equal((r1?.error as Record<string, unknown>)?.code, 'unavailable')

  const throwing = makeHarness({
    onCalibCall: async () => {
      throw new Error('桥接内部异常')
    }
  })
  await startReady(throwing)
  throwing.transports[0].emitLine({ type: 'pipeline:call', id: 'c2', method: 'calib.round.start', params: {} })
  await waitFor(() => throwing.transports[0].frames().some((frame) => frame.type === 'pipeline:callResp'))
  const r2 = throwing.transports[0].frames().find((frame) => frame.type === 'pipeline:callResp')
  assert.equal(r2?.ok, false)
  assert.deepEqual(r2?.error, { code: 'internal', message: '桥接内部异常' })
})

test('daemon transport 建立时触发 onCalibCancelAll 回收上一会话遗留流水线校准作业', async () => {
  let cancelAllCalls = 0
  const harness = makeHarness({
    onCalibCancelAll: () => {
      cancelAllCalls += 1
    }
  })
  await startReady(harness)
  assert.equal(cancelAllCalls, 1, 'transport 挂载（含崩溃重启新会话）应回收一次')
})
