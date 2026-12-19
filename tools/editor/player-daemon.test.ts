// @version 4.26.1

/**
 * player-daemon 单元测试（fake transport，不 spawn 真 Python；P4 daemon 在途，真联调归集成轮）。
 * 运行：node --import tsx --test tools/editor/player-daemon.test.ts
 *
 * 覆盖验收点（P5 任务书 #6）：
 * 1. 握手：spawn → ready 帧才算就绪；ready 握手超时按崩溃重启处理；
 * 2. req-resp 关联：id ↔ Promise resolver（照 electron-s3.js waiters 口径，乱序响应不错配）；
 * 3. 事件转发：position / duration / state / fps / aspect 帧 → PlayerStatePayload（增量、不编造）；
 * 4. 崩溃重启 ≤3：就绪后进程退出自动重启，超上限进入 failed 且不再新建 transport；
 * 5. 退出 terminate：quit 帧 → stdin EOF → killProcessTree（fake 记录 kill），幂等且可复位重启；
 * 6. rect 换算：physicalRectOf 照 spike 口径（dpr 两位小数 → CSS×dpr 取整），非法载荷拒绝；
 * 7. 本地拒绝：非法 action 不启动 daemon；未配置 / 入口缺失 → not-configured / spawn-failed，不猜路径。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applyFontsDir,
  PLAYER_FONTS_DIR_ENV,
  PLAYER_QUIT_GRACE_MS,
  PlayerDaemonError,
  PlayerDaemonService,
  resolvePlayerLaunchConfig,
  type PlayerDaemonDeps,
  type PlayerTransport
} from '../../apps/desktop/src/main/services/player-daemon'
import {
  parsePlayerDaemonFrame,
  physicalRectOf,
  type PlayerDaemonEventFrame
} from '../../apps/desktop/src/shared/player-contract'
import type {
  PlayerCommandAction,
  PlayerCommandResult,
  PlayerStatePayload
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

class FakeTransport implements PlayerTransport {
  private static seq = 0
  readonly pid = 4100 + FakeTransport.seq++
  readonly written: string[] = []
  ended = false
  killed = false
  private dataCb: ((chunk: string) => void) | undefined
  private stderrCb: ((line: string) => void) | undefined
  private closeCb: ((code: number | null) => void) | undefined
  private errorCb: ((error: Error) => void) | undefined

  write(line: string): boolean {
    if (this.ended || this.killed) return false
    this.written.push(line)
    return true
  }

  end(): void {
    this.ended = true
  }

  kill(): void {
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
  daemon: PlayerDaemonService
  transports: FakeTransport[]
  events: PlayerStatePayload[]
  logs: string[]
}

function makeHarness(overrides: Partial<PlayerDaemonDeps> = {}): Harness {
  const transports: FakeTransport[] = []
  const events: PlayerStatePayload[] = []
  const logs: string[] = []
  const daemon = new PlayerDaemonService({
    transport: () => {
      const transport = new FakeTransport()
      transports.push(transport)
      return transport
    },
    onEvent: (payload) => events.push(payload),
    onLog: (_scope, text) => logs.push(text),
    // 测试里 terminate 收口不等真实 1.5s 宽限
    sleep: async () => {},
    ...overrides
  })
  return { daemon, transports, events, logs }
}

/** 走完 spawn → ready 握手。 */
async function startReady(harness: Harness): Promise<void> {
  const started = harness.daemon.ensureStarted()
  await waitFor(() => harness.transports.length > 0)
  harness.transports[0].emitLine({ event: 'ready' })
  await started
  assert.equal(harness.daemon.ready, true)
}

function frameOf(harness: Harness, index: number, op: string): Record<string, unknown> | undefined {
  return harness.transports[index].frames().find((frame) => frame.op === op)
}

/* ------------------------------------------------------------------ *
 * 1. 握手
 * ------------------------------------------------------------------ */

test('握手：spawn 后只有收到 ready 帧才算就绪；就绪前发起的命令在 ready 后落盘', async () => {
  const harness = makeHarness()
  const started = harness.daemon.ensureStarted()
  await waitFor(() => harness.transports.length === 1)
  assert.equal(harness.daemon.ready, false, 'ready 帧未到不应就绪')

  // 就绪前发起命令：rpc 内部先 ensureStarted，ready 前不得写帧
  const pending = harness.daemon.command({ action: 'pause' })
  await sleep(20)
  assert.equal(harness.transports[0].written.length, 0, 'ready 前不得写命令帧')

  harness.transports[0].emitLine({ event: 'ready' })
  await started
  assert.equal(harness.daemon.ready, true)

  await waitFor(() => harness.transports[0].written.length >= 1)
  const pauseFrame = frameOf(harness, 0, 'pause')
  assert.ok(pauseFrame, 'ready 后应写出 pause 帧')
  assert.equal(typeof pauseFrame?.id, 'number')
  harness.transports[0].emitLine({ event: 'resp', req: pauseFrame?.id, ok: true })
  const result = await pending
  assert.deepEqual(result, { ok: true, status: 'ok', error: null })
})

test('ready 握手超时按崩溃重启处理；超上限进入 failed', async () => {
  const harness = makeHarness({ readyTimeoutMs: 40, restartLimit: 1 })
  const outcome: unknown = await harness.daemon.ensureStarted().then(
    () => 'started',
    (error: unknown) => error
  )
  assert.ok(outcome instanceof PlayerDaemonError, `应抛 PlayerDaemonError，实际：${String(outcome)}`)
  assert.equal(outcome.code, 'spawn-failed')
  assert.match(outcome.message, /未就绪/)
  assert.equal(harness.transports.length, 2, 'restartLimit=1 → 初次 spawn + 1 次重启')
  assert.equal(harness.daemon.daemonState, 'failed')

  const result = await harness.daemon.command({ action: 'play' })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'spawn-failed', '放弃重启的启动失败不可重试')
  assert.equal(result.error?.retryable, false)
  assert.equal(harness.transports.length, 2, 'failed 后不再新建 transport')
})

test('就绪后崩溃自动重启（≤3 次），恢复后命令可用；重启计数递增', async () => {
  const harness = makeHarness({ restartLimit: 3 })
  await startReady(harness)

  for (let crash = 1; crash <= 3; crash += 1) {
    const before = harness.transports.length
    harness.transports[before - 1].emitClose(null)
    const restarted = harness.daemon.ensureStarted()
    await waitFor(() => harness.transports.length === before + 1)
    harness.transports[before].emitLine({ event: 'ready' })
    await restarted
    assert.equal(harness.daemon.restartCount, crash, `第 ${crash} 次崩溃后重启计数应为 ${crash}`)
    assert.equal(harness.daemon.ready, true)
  }

  const logs = harness.logs.join('\n')
  assert.match(logs, /第 3\/3 次自动重启/)
})

test('超过崩溃重启上限（第 4 次崩溃）→ failed，不再新建 transport', async () => {
  const harness = makeHarness({ restartLimit: 3 })
  await startReady(harness)

  for (let crash = 1; crash <= 3; crash += 1) {
    const before = harness.transports.length
    harness.transports[before - 1].emitClose(null)
    const restarted = harness.daemon.ensureStarted()
    await waitFor(() => harness.transports.length === before + 1)
    harness.transports[before].emitLine({ event: 'ready' })
    await restarted
  }

  assert.equal(harness.transports.length, 4)
  harness.transports[3].emitClose(null)
  await waitFor(() => harness.daemon.daemonState === 'failed')
  assert.match(harness.logs.join('\n'), /已达到重启上限/)
  assert.equal(harness.transports.length, 4, '达到上限后不再新建 transport')

  const result = await harness.daemon.command({ action: 'play' })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'daemon-down')
})

/* ------------------------------------------------------------------ *
 * 2. req-resp 关联
 * ------------------------------------------------------------------ */

test('req-resp 关联：乱序响应不错配，ok=false 的错误原样透传', async () => {
  const harness = makeHarness()
  await startReady(harness)

  const first = harness.daemon.command({ action: 'load', file: 'D:/media/ep01.mp4' })
  const second = harness.daemon.command({ action: 'pause' })
  await waitFor(() => harness.transports[0].written.length >= 2)

  const frames = harness.transports[0].frames()
  const loadId = frames.find((frame) => frame.op === 'load')?.id
  const pauseId = frames.find((frame) => frame.op === 'pause')?.id
  assert.ok(typeof loadId === 'number' && typeof pauseId === 'number' && loadId !== pauseId)

  // 乱序回包：后发的 pause 先回（失败），先发的 load 后回（成功）
  harness.transports[0].emitLine({ event: 'resp', req: pauseId, ok: false, error: 'mpv 拒绝' })
  harness.transports[0].emitLine({ event: 'resp', req: loadId, ok: true })

  const pauseResult = (await second) as PlayerCommandResult
  const loadResult = (await first) as PlayerCommandResult
  assert.equal(loadResult.ok, true, 'load 应拿到自己的成功响应')
  assert.equal(pauseResult.ok, false, 'pause 应拿到自己的失败响应')
  assert.equal(pauseResult.error?.code, 'internal')
  assert.equal(pauseResult.error?.message, 'mpv 拒绝', 'daemon 的错误消息应原样透传')
})

test('ops 封装：load/play/pause/seek/step/speed/close 的 wire 帧逐字段正确', async () => {
  const harness = makeHarness()
  await startReady(harness)

  const commands: PlayerCommandAction[] = [
    { action: 'load', file: 'D:/media/ep01.mp4' },
    { action: 'play' },
    { action: 'pause' },
    { action: 'seek', ms: 5000.4, exact: true },
    { action: 'step', n: -1 },
    { action: 'speed', rate: 1.5 },
    { action: 'close' }
  ]
  const pending = commands.map((command) => harness.daemon.command(command))
  await waitFor(() => harness.transports[0].written.length >= commands.length)

  const frames = harness.transports[0].frames()
  const load = frames.find((frame) => frame.op === 'load')
  assert.deepEqual(load, { id: load?.id, op: 'load', file: 'D:/media/ep01.mp4' })
  const play = frames.find((frame) => frame.op === 'play')
  assert.deepEqual(play, { id: play?.id, op: 'play' })
  const pause = frames.find((frame) => frame.op === 'pause')
  assert.deepEqual(pause, { id: pause?.id, op: 'pause' })
  const seek = frames.find((frame) => frame.op === 'seek')
  assert.deepEqual(seek, { id: seek?.id, op: 'seek', ms: 5000, exact: true }, 'ms 取整，exact 显式下发')
  const step = frames.find((frame) => frame.op === 'step')
  assert.deepEqual(step, { id: step?.id, op: 'step', n: -1 })
  const speed = frames.find((frame) => frame.op === 'speed')
  assert.deepEqual(speed, { id: speed?.id, op: 'speed', rate: 1.5 })
  const close = frames.find((frame) => frame.op === 'close')
  assert.deepEqual(close, { id: close?.id, op: 'close' })

  harness.transports[0].frames().forEach((frame) => {
    harness.transports[0].emitLine({ event: 'resp', req: frame.id, ok: true })
  })
  for (const result of await Promise.all(pending)) {
    assert.deepEqual(result, { ok: true, status: 'ok', error: null })
  }
})

test('seek 不带 exact 时 wire 帧不含 exact 字段；daemon 响应缺关联 id 时丢弃不影响其他请求', async () => {
  const harness = makeHarness()
  await startReady(harness)
  const pending = harness.daemon.command({ action: 'seek', ms: 1234 })
  await waitFor(() => harness.transports[0].written.length >= 1)
  const seek = frameOf(harness, 0, 'seek')
  assert.equal('exact' in (seek || {}), false)

  harness.transports[0].emitLine({ event: 'resp', ok: true }) // 无 req/id → 丢弃
  harness.transports[0].emitLine({ event: 'resp', req: seek?.id, ok: true })
  assert.deepEqual(await pending, { ok: true, status: 'ok', error: null })
})

test('请求超时：命令返回 timeout + retryable，不挂死也不重启 daemon', async () => {
  const harness = makeHarness({ requestTimeoutMs: 30 })
  await startReady(harness)
  const result = await harness.daemon.command({ action: 'play' })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'timeout')
  assert.equal(result.error?.code, 'timeout')
  assert.equal(result.error?.retryable, true)
  assert.match(result.error?.message || '', /play.*超时/)
  assert.equal(harness.daemon.ready, true, '超时不影响 daemon 存活')
})

/* ------------------------------------------------------------------ *
 * 3. 事件转发
 * ------------------------------------------------------------------ */

test('事件转发：position/duration/state/fps/aspect → PlayerStatePayload 增量映射', async () => {
  const harness = makeHarness()
  await startReady(harness)

  harness.transports[0].emitLine({ event: 'position', ms: 1234.6 })
  harness.transports[0].emitLine({ event: 'duration', ms: 9000 })
  harness.transports[0].emitLine({ event: 'state', pause: true })
  harness.transports[0].emitLine({ event: 'fps', value: 29.97 })
  harness.transports[0].emitLine({ event: 'aspect', value: null })

  await waitFor(() => harness.events.length === 5)
  assert.deepEqual(harness.events[0], { positionMs: 1235 }, 'ms 取整')
  assert.deepEqual(harness.events[1], { durationMs: 9000 })
  assert.deepEqual(harness.events[2], { pause: true })
  assert.deepEqual(harness.events[3], { fps: 29.97 })
  assert.deepEqual(harness.events[4], { aspect: null })
})

test('事件帧缺字段时不编造；非 JSON 行降级为 dim 日志；stderr 按行进入日志', async () => {
  const harness = makeHarness()
  await startReady(harness)

  harness.transports[0].emitLine({ event: 'position' })
  harness.transports[0].emitText('this is not json\n')
  harness.transports[0].emitStderr('warn from daemon')

  await waitFor(() => harness.logs.some((line) => line.includes('this is not json')))
  assert.deepEqual(harness.events[0], {}, '缺 ms 的事件不编造字段')
  await waitFor(() => harness.logs.some((line) => line.includes('warn from daemon')))
})

/* ------------------------------------------------------------------ *
 * 4. 崩溃时的在途请求
 * ------------------------------------------------------------------ */

test('崩溃时在途请求立即以 daemon-down 失败（不悬挂、不伪报成功）', async () => {
  const harness = makeHarness({ restartLimit: 3 })
  await startReady(harness)

  const pending = harness.daemon.command({ action: 'seek', ms: 1000 })
  await waitFor(() => harness.transports[0].written.length >= 1)
  harness.transports[0].emitClose(null)

  const result = (await pending) as PlayerCommandResult
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'daemon-down')
  assert.match(result.error?.message || '', /已退出/)

  // 崩溃重启后 daemon 仍可用
  const restarted = harness.daemon.ensureStarted()
  await waitFor(() => harness.transports.length === 2)
  harness.transports[1].emitLine({ event: 'ready' })
  await restarted
  const afterPending = harness.daemon.command({ action: 'play' })
  await waitFor(() => harness.transports[1].frames().some((frame) => frame.op === 'play'))
  harness.transports[1].frames().forEach((frame) => harness.transports[1].emitLine({ event: 'resp', req: frame.id, ok: true }))
  assert.deepEqual(await afterPending, { ok: true, status: 'ok', error: null })
})

/* ------------------------------------------------------------------ *
 * 5. 退出 terminate
 * ------------------------------------------------------------------ */

test('terminate：quit 帧 → stdin EOF → kill（宽限后强制），幂等且可复位重启', async () => {
  const harness = makeHarness()
  await startReady(harness)
  const transport = harness.transports[0]

  await harness.daemon.terminate('测试退出')
  const ops = transport.frames().map((frame) => frame.op)
  assert.ok(ops.includes('quit'), '应先发 quit 帧')
  assert.equal(transport.ended, true, 'quit 后应关闭 stdin（EOF 是合法退出信号）')
  assert.equal(transport.killed, true, '宽限后应终止进程树')
  assert.equal(harness.daemon.daemonState, 'idle')
  assert.equal(ops[ops.length - 1], 'quit')

  // 幂等：再次 terminate 是空操作
  await harness.daemon.terminate('测试退出')
  assert.equal(harness.daemon.daemonState, 'idle')

  // 复位后可重新 spawn → ready
  const restarted = harness.daemon.ensureStarted()
  await waitFor(() => harness.transports.length === 2)
  harness.transports[1].emitLine({ event: 'ready' })
  await restarted
  assert.equal(harness.daemon.ready, true)
})

test('退出宽限常量冻结为 1500ms（照 spike killPy）', () => {
  assert.equal(PLAYER_QUIT_GRACE_MS, 1500)
})

/* ------------------------------------------------------------------ *
 * 6. rect 换算 + 发送
 * ------------------------------------------------------------------ */

test('physicalRectOf：spike 口径（dpr 两位小数 → CSS×dpr 取整），非法载荷返回 null', () => {
  assert.deepEqual(physicalRectOf({ x: 10.4, y: 5, w: 100.6, h: 45, dpr: 2 }), { x: 21, y: 10, w: 201, h: 90 })
  assert.deepEqual(physicalRectOf({ x: 10, y: 8, w: 800, h: 450, dpr: 1.25 }), { x: 13, y: 10, w: 1000, h: 563 })
  assert.deepEqual(physicalRectOf({ x: 0, y: 0, w: 0, h: 0, dpr: 1.256 }), { x: 0, y: 0, w: 0, h: 0 }, 'dpr 取整到两位小数 1.26 → w/h 归零')

  assert.equal(physicalRectOf(null), null)
  assert.equal(physicalRectOf('rect'), null)
  assert.equal(physicalRectOf({ x: 0, y: 0, w: 10, h: 10, dpr: 0 }), null, 'dpr=0 非法')
  assert.equal(physicalRectOf({ x: 0, y: 0, w: 10, h: 10 }), null, '缺 dpr 非法')
  assert.equal(physicalRectOf({ x: NaN, y: 0, w: 10, h: 10, dpr: 2 }), null)
  assert.equal(physicalRectOf({ x: -1, y: 0, w: 10, h: 10, dpr: 2 }), null, '负坐标拒绝')
  assert.equal(physicalRectOf({ x: 0, y: 0, w: Infinity, h: 10, dpr: 2 }), null)
})

test('sendRect：就绪时按物理像素转发 rect 帧；未就绪只缓存不反向拉起 daemon', async () => {
  const harness = makeHarness()
  // 未就绪：不写帧、不 spawn（rect 进入 pendingRect 缓存，ready 后 flush）
  harness.daemon.sendRect({ x: 1, y: 1, w: 1, h: 1 })
  assert.equal(harness.transports.length, 0)

  await startReady(harness)
  // ready flush：缓存的 {1,1,1,1} 作为第一帧先写下去
  const flushed = frameOf(harness, 0, 'rect')
  assert.deepEqual(flushed, { id: flushed?.id, op: 'rect', x: 1, y: 1, w: 1, h: 1 })

  harness.daemon.sendRect({ x: 10, y: 20, w: 800, h: 450 })
  await waitFor(() => harness.transports[0].frames().filter((frame) => frame.op === 'rect').length >= 2)
  const rects = harness.transports[0].frames().filter((frame) => frame.op === 'rect')
  const rect = rects[rects.length - 1]
  assert.deepEqual(rect, { id: rect?.id, op: 'rect', x: 10, y: 20, w: 800, h: 450 })
})

/* ------------------------------------------------------------------ *
 * 8. wire 别名与诊断帧（P6-2）
 * ------------------------------------------------------------------ */

test('wire 别名：pos → position 事件，positionMs 取整，pause 同帧保留', () => {
  const alias = parsePlayerDaemonFrame(JSON.stringify({ event: 'pos', ms: 6800.4, pause: false }))
  assert.equal(alias?.kind, 'event')
  const aliasEvent = alias as PlayerDaemonEventFrame
  assert.equal(aliasEvent.event, 'position')
  assert.equal(aliasEvent.positionMs, 6800)
  assert.equal(aliasEvent.pause, false, 'pause 必须随 pos 帧同帧落地，不得被吞')

  const canonical = parsePlayerDaemonFrame(JSON.stringify({ event: 'position', ms: 1234.6, pause: true }))
  const canonicalEvent = canonical as PlayerDaemonEventFrame
  assert.equal(canonicalEvent?.event, 'position')
  assert.equal(canonicalEvent.positionMs, 1235)
  assert.equal(canonicalEvent.pause, true)
})

test('pos 帧经服务层：positionMs 与 pause 在同一帧事件载荷落地', async () => {
  const harness = makeHarness()
  await startReady(harness)
  harness.transports[0].emitLine({ event: 'pos', ms: 6800.4, pause: false })
  await waitFor(() => harness.events.length >= 1)
  assert.deepEqual(harness.events[0], { positionMs: 6800, pause: false })
})

test('resp 双口径兼容：error/err、value/result 新旧写法都可解析；false/0 不被吞', () => {
  const oldError = parsePlayerDaemonFrame(JSON.stringify({ event: 'resp', req: 1, ok: false, error: 'boom' }))
  assert.equal(oldError?.kind, 'resp')
  assert.equal(oldError?.error, 'boom')

  const newError = parsePlayerDaemonFrame(JSON.stringify({ event: 'resp', req: 2, ok: false, err: 'boom-err' }))
  assert.equal(newError?.kind, 'resp')
  assert.equal(newError?.error, 'boom-err')

  const oldValue = parsePlayerDaemonFrame(JSON.stringify({ event: 'resp', req: 3, ok: true, value: 'v' }))
  assert.equal(oldValue?.kind, 'resp')
  assert.equal(oldValue?.value, 'v')

  const newValue = parsePlayerDaemonFrame(JSON.stringify({ event: 'resp', req: 4, ok: true, result: 'r' }))
  assert.equal(newValue?.kind, 'resp')
  assert.equal(newValue?.value, 'r')

  const zeroValue = parsePlayerDaemonFrame(JSON.stringify({ event: 'resp', req: 5, ok: true, result: 0 }))
  assert.equal(zeroValue?.value, 0, '载荷 0 必须保留')

  const falsyValue = parsePlayerDaemonFrame(JSON.stringify({ event: 'resp', req: 6, ok: true, result: false }))
  assert.equal(falsyValue?.value, false, '载荷 false 必须保留')
})

test('bye：识别为诊断事件，不产生 player:state；重复帧只记一条 dim 日志', async () => {
  const parserBye = parsePlayerDaemonFrame(JSON.stringify({ event: 'bye', fatal: true }))
  assert.equal(parserBye?.kind, 'event')
  assert.equal((parserBye as PlayerDaemonEventFrame).event, 'bye')
  assert.equal((parserBye as PlayerDaemonEventFrame).fatal, true)

  const harness = makeHarness()
  await startReady(harness)
  harness.transports[0].emitLine({ event: 'bye' })
  harness.transports[0].emitLine({ event: 'bye', fatal: 'mpv init failed' })
  await sleep(20)

  assert.equal(harness.events.length, 0, 'bye 不得转发 player:state')
  const byeLogs = harness.logs.filter((line) => line.includes('bye'))
  assert.equal(byeLogs.length, 1, '重复 bye 只记一条 dim 日志，不刷屏')
})

/* ------------------------------------------------------------------ *
 * 9. pendingRect 生命周期（P6-2）
 * ------------------------------------------------------------------ */

test('pendingRect：未 ready 时缓存且不触发 spawn；ready 后 rect 帧先于 load 帧落盘', async () => {
  const harness = makeHarness()

  // 未就绪：sendRect 只缓存，不写帧、不 spawn
  harness.daemon.sendRect({ x: 10, y: 20, w: 800, h: 450 })
  assert.equal(harness.transports.length, 0)

  const started = harness.daemon.ensureStarted()
  await waitFor(() => harness.transports.length === 1)
  harness.transports[0].emitLine({ event: 'ready' })
  await started

  // ready flush 的缓存 rect 必须是该 transport 的第一帧
  const rectFrame = frameOf(harness, 0, 'rect')
  assert.deepEqual(rectFrame, { id: rectFrame?.id, op: 'rect', x: 10, y: 20, w: 800, h: 450 })

  // 调用方 await ready 之后才发 load：load 帧必须排在 rect 帧之后
  const pending = harness.daemon.command({ action: 'load', file: 'D:/media/ep01.mp4' })
  await waitFor(() => harness.transports[0].written.length >= 2)
  const ops = harness.transports[0].frames().map((frame) => frame.op)
  assert.equal(ops[0], 'rect', 'ready flush 的 rect 必须在 load 之前')
  assert.equal(ops[1], 'load')

  harness.transports[0].frames().forEach((frame) => {
    harness.transports[0].emitLine({ event: 'resp', req: frame.id, ok: true })
  })
  assert.deepEqual(await pending, { ok: true, status: 'ok', error: null })
})

test('pendingRect：崩溃重启 / 重新 spawn 后重套最后一次缓存 rect', async () => {
  const harness = makeHarness({ restartLimit: 3 })
  await startReady(harness)
  harness.daemon.sendRect({ x: 1, y: 2, w: 640, h: 360 })
  await waitFor(() => harness.transports[0].frames().some((frame) => frame.op === 'rect'))

  // 崩溃 → 自动重启；pendingRect 跨重启保留，新 transport ready 后重套
  harness.transports[0].emitClose(null)
  const restarted = harness.daemon.ensureStarted()
  await waitFor(() => harness.transports.length === 2)
  harness.transports[1].emitLine({ event: 'ready' })
  await restarted

  const rectAfterRestart = frameOf(harness, 1, 'rect')
  assert.deepEqual(
    rectAfterRestart,
    { id: rectAfterRestart?.id, op: 'rect', x: 1, y: 2, w: 640, h: 360 },
    '重启后必须重套最后一次缓存 rect'
  )
})

/* ------------------------------------------------------------------ *
 * 7. 本地拒绝与配置解析
 * ------------------------------------------------------------------ */

test('非法 action 本地拒绝（invalid-request），不启动 daemon', async () => {
  const harness = makeHarness()
  const badActions: Array<unknown> = [
    null,
    'play',
    {},
    { action: 'nope' },
    { action: 'load', file: '   ' },
    { action: 'load' },
    { action: 'seek', ms: -5 },
    { action: 'seek', ms: 'x' },
    { action: 'step', n: 1.5 },
    { action: 'step', n: NaN },
    { action: 'speed', rate: 0 },
    { action: 'speed', rate: -1 }
  ]
  for (const bad of badActions) {
    const result = await harness.daemon.command(bad as PlayerCommandAction)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(bad)}`)
    assert.equal(result.status, 'failed')
    assert.equal(result.error?.code, 'invalid-request')
  }
  assert.equal(harness.transports.length, 0, '本地拒绝不得 spawn daemon')
})

test('HWND / Python 根未配置 → not-configured，不重启、不猜路径', async () => {
  const daemon = new PlayerDaemonService({ parentHwndProvider: () => null })
  const error: unknown = await daemon.ensureStarted().then(
    () => null,
    (e: unknown) => e
  )
  assert.ok(error instanceof PlayerDaemonError)
  assert.equal(error.code, 'not-configured')
  assert.match(error.message, /原生句柄/)
  assert.equal(daemon.daemonState, 'failed')

  const result = await daemon.command({ action: 'play' })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'not-configured')
  assert.equal(result.error?.retryable, false)
})

function tempPythonRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-player-launch-'))
  fs.mkdirSync(path.join(root, 'src', 'features'), { recursive: true })
  fs.mkdirSync(path.join(root, 'tools', 'mpv'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'features', '_player_daemon.py'), '# fake daemon\n', 'utf8')
  return root
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Windows 上目录可能短暂被占用 */
  }
}

test('resolvePlayerLaunchConfig：默认入口 / mpv 目录 / HWND 按约定解析', () => {
  const root = tempPythonRoot()
  try {
    const config = resolvePlayerLaunchConfig('12345', { VT_PYTHON_ROOT: root })
    assert.equal(config.parentHwnd, '12345')
    assert.equal(config.root, path.resolve(root))
    assert.equal(config.entry, path.join(path.resolve(root), 'src', 'features', '_player_daemon.py'))
    assert.equal(config.mpvDir, path.join(path.resolve(root), 'tools', 'mpv'))
    assert.equal(config.env, undefined)
  } finally {
    cleanupDir(root)
  }
})

test('resolvePlayerLaunchConfig：VT_PLAYER_SERVICE_ENTRY / VT_MPV_DIR 覆盖生效', () => {
  const root = tempPythonRoot()
  try {
    const customEntry = path.join(root, 'custom_daemon.py')
    const customMpv = path.join(root, 'custom_mpv')
    fs.writeFileSync(customEntry, '# custom\n', 'utf8')
    fs.mkdirSync(customMpv, { recursive: true })
    const config = resolvePlayerLaunchConfig('678', {
      VT_PYTHON_ROOT: root,
      VT_PLAYER_SERVICE_ENTRY: customEntry,
      VT_MPV_DIR: customMpv
    })
    assert.equal(config.entry, path.resolve(customEntry))
    assert.equal(config.mpvDir, path.resolve(customMpv))
  } finally {
    cleanupDir(root)
  }
})

test('resolvePlayerLaunchConfig：根缺失 / mpv 缺失 / 入口缺失 → 显式错误不猜路径', () => {
  const missingRoot = path.join(os.tmpdir(), 'vt-player-missing-root-' + Date.now())
  let error: unknown = null
  try {
    resolvePlayerLaunchConfig('1', { VT_PYTHON_ROOT: missingRoot })
  } catch (e) {
    error = e
  }
  assert.ok(error instanceof PlayerDaemonError)
  assert.equal(error.code, 'not-configured')
  assert.match(error.message, /根目录不存在/)

  const rootNoMpv = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-player-nompv-'))
  try {
    let mpvError: unknown = null
    try {
      resolvePlayerLaunchConfig('1', { VT_PYTHON_ROOT: rootNoMpv })
    } catch (e) {
      mpvError = e
    }
    assert.ok(mpvError instanceof PlayerDaemonError)
    assert.equal(mpvError.code, 'not-configured')
    assert.match(mpvError.message, /libmpv 目录不存在/)
  } finally {
    cleanupDir(rootNoMpv)
  }

  const rootNoEntry = tempPythonRoot()
  fs.rmSync(path.join(rootNoEntry, 'src', 'features', '_player_daemon.py'))
  try {
    let entryError: unknown = null
    try {
      resolvePlayerLaunchConfig('1', { VT_PYTHON_ROOT: rootNoEntry })
    } catch (e) {
      entryError = e
    }
    assert.ok(entryError instanceof PlayerDaemonError)
    assert.equal(entryError.code, 'spawn-failed')
    assert.match(entryError.message, /入口不存在/)
    assert.match(entryError.message, /_player_daemon\.py/)
    assert.match(entryError.message, /VT_PLAYER_SERVICE_ENTRY/)
  } finally {
    cleanupDir(rootNoEntry)
  }
})

/* ------------------------------------------------------------------ *
 * drop 帧（mpv 子窗 WM_DROPFILES → player:drop）
 * ------------------------------------------------------------------ */

test('parse drop frame：paths 过滤非字符串/空白串并截断 ≤64；空数组或非数组返回 null', () => {
  const ok = parsePlayerDaemonFrame(
    JSON.stringify({ event: 'drop', paths: ['  D:/a.json  ', '', 42, 'D:/b.mp4'] })
  )
  assert.ok(ok && ok.event === 'drop')
  assert.deepEqual(ok.paths, ['D:/a.json', 'D:/b.mp4'])

  assert.equal(parsePlayerDaemonFrame(JSON.stringify({ event: 'drop', paths: [] })), null)
  assert.equal(parsePlayerDaemonFrame(JSON.stringify({ event: 'drop', paths: 'D:/a.json' })), null)
  assert.equal(parsePlayerDaemonFrame(JSON.stringify({ event: 'drop' })), null)

  const many = Array.from({ length: 80 }, (_, i) => `D:/f${i}.json`)
  const capped = parsePlayerDaemonFrame(JSON.stringify({ event: 'drop', paths: many }))
  assert.ok(capped && capped.event === 'drop')
  assert.equal(capped.paths?.length, 64)
  assert.equal(capped.paths?.[0], 'D:/f0.json')
})

test('drop 帧经服务层：onDrop 收到 paths，不进 player:state 事件流', async () => {
  const drops: Array<{ paths: string[] }> = []
  const harness = makeHarness({ onDrop: (payload) => drops.push(payload) })
  await startReady(harness)

  harness.transports[0].emitLine({ event: 'drop', paths: ['D:/弹幕.json'] })
  await waitFor(() => drops.length === 1)
  assert.deepEqual(drops[0], { paths: ['D:/弹幕.json'] })
  assert.equal(harness.events.length, 0, 'drop 是输入通道，不映射成播放状态')

  harness.transports[0].emitLine({ event: 'drop', paths: [] })
  await sleep(20)
  assert.equal(drops.length, 1, '空 paths 不触发 onDrop')
})

test('applyFontsDir：注入 VT_PLAYER_FONTS_DIR 并保留原有 env；空白/未配置不改动配置', () => {
  const base = {
    root: 'C:/py-root',
    entry: 'C:/py-root/src/features/_player_daemon.py',
    executable: 'C:/py-root/tools/python/python.exe',
    mpvDir: 'C:/py-root/tools/mpv',
    parentHwnd: '100',
    env: { VT_OTHER: '1' }
  }
  const withFonts = applyFontsDir(base, 'D:/vt/font_style_presets/fonts')
  assert.equal(withFonts.env?.[PLAYER_FONTS_DIR_ENV], 'D:/vt/font_style_presets/fonts')
  assert.equal(withFonts.env?.VT_OTHER, '1', '原有 env 键保留')
  assert.equal(base.env?.[PLAYER_FONTS_DIR_ENV], undefined, '不修改入参对象')

  assert.equal(applyFontsDir(base, ''), base)
  assert.equal(applyFontsDir(base, '   '), base)
  assert.equal(applyFontsDir(base, undefined), base)
})
