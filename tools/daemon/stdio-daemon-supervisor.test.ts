// @version 4.26.0

/**
 * StdioDaemonSupervisor 纯 Node 单测：验证公共生命周期与 shouldRestart(exitCode) 策略。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  StdioDaemonSupervisor,
  type DaemonReadyOutcome,
  type StdioDaemonTransport
} from '../../apps/desktop/src/main/services/stdio-daemon-supervisor'

class FakeTransport implements StdioDaemonTransport {
  readonly pid = 4321
  written: string[] = []
  ended = false
  killed = false
  onEnd: (() => void) | null = null
  private dataCb: ((chunk: string) => void) | null = null
  private closeCb: ((code: number | null) => void) | null = null
  private stderrCb: ((line: string) => void) | null = null
  private errorCb: ((error: Error) => void) | null = null

  write(line: string): boolean {
    this.written.push(line)
    return true
  }
  end(): void {
    this.ended = true
    this.onEnd?.()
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
  emitData(text: string): void {
    this.dataCb?.(text)
  }
  emitClose(code: number | null): void {
    this.closeCb?.(code)
  }
  emitStderr(line: string): void {
    this.stderrCb?.(line)
  }
  emitError(error: Error): void {
    this.errorCb?.(error)
  }
}

type Frame = { kind: 'resp'; id?: string } | { kind: 'ready' } | { kind: 'other' }

function makeSupervisor(options: {
  shouldRestart?: (code: number | null, outcome: DaemonReadyOutcome) => boolean
  restartLimit?: number
  onRestart?: (count: number) => void
  onNonRestart?: (code: number | null) => void
  quitGraceMs?: number
} = {}) {
  const transports: FakeTransport[] = []
  const restarts: number[] = []
  const nonRestarts: Array<number | null> = []
  const supervisor = new StdioDaemonSupervisor<Frame, FakeTransport, Error>({
    readyTimeoutMs: 200,
    restartLimit: options.restartLimit ?? 3,
    quitGraceMs: options.quitGraceMs ?? 5,
    postKillMs: 1,
    createTransport: () => {
      const t = new FakeTransport()
      transports.push(t)
      return t
    },
    parseFrame: (line) => {
      try {
        return JSON.parse(line) as Frame
      } catch {
        return null
      }
    },
    inspectFrame: (frame) => {
      if (frame.kind !== 'resp') return { isResponse: false, requestId: null }
      return { isResponse: true, requestId: frame.id ?? null }
    },
    onEventFrame: (frame) => {
      if (frame.kind === 'ready') supervisor.completeReady()
    },
    shouldRestart: options.shouldRestart,
    onStartRestart: (info) => restarts.push(info.restarts),
    onRuntimeRestart: (info) => restarts.push(info.restarts),
    makeNonRestartError: (code) => new Error(`non-restart:${code}`),
    onRuntimeNonRestart: (code) => nonRestarts.push(code),
    onRuntimeExhausted: (info) => {
      options.onRestart?.(info.restarts)
    },
    onStartFailure: () => {},
    closedWaitersMessage: (code) => `closed:${code}`,
    closingWaitersMessage: () => 'closing',
    notReadyMessage: () => 'not-ready',
    terminatingMessage: () => 'terminating',
    failedMessage: () => 'failed',
    requestTimeoutMessage: (label, ms) => `timeout:${label}:${ms}`,
    writeFailedMessage: () => 'write-failed',
    makeError: (_code, message) => new Error(message),
    quitFrame: () => '{"kind":"other"}'
  })
  return { supervisor, transports, restarts, nonRestarts }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

test('shouldRestart=false（退出码 2/3）直接失败，不重启不消耗预算', async () => {
  const h = makeSupervisor({
    shouldRestart: (code) => code !== 0 && code !== 2 && code !== 3,
    restartLimit: 3
  })
  const started = h.supervisor.start()
  await waitFor(() => h.transports.length === 1)
  h.transports[0].emitClose(2)
  await waitFor(() => h.supervisor.state === 'failed')
  assert.equal(h.supervisor.restartCount, 0)
  assert.equal(h.transports.length, 1)
  assert.equal(h.restarts.length, 0)
  void started

  // 运行期（ready 后）退出码 3 同样不重启。
  const h2 = makeSupervisor({
    shouldRestart: (code) => code !== 0 && code !== 2 && code !== 3,
    restartLimit: 3
  })
  h2.supervisor.start()
  await waitFor(() => h2.transports.length === 1)
  h2.transports[0].emitData('{"kind":"ready"}\n')
  await waitFor(() => h2.supervisor.state === 'ready')
  h2.transports[0].emitClose(3)
  await waitFor(() => h2.supervisor.state === 'failed')
  assert.equal(h2.supervisor.restartCount, 0)
  assert.equal(h2.transports.length, 1)
  assert.deepEqual(h2.nonRestarts, [3])
})

test('崩溃按 restartLimit 重启，超限进入 failed', async () => {
  const h = makeSupervisor({ shouldRestart: () => true, restartLimit: 1 })
  h.supervisor.start()
  await waitFor(() => h.transports.length === 1)
  h.transports[0].emitData('{"kind":"ready"}\n')
  await waitFor(() => h.supervisor.state === 'ready')
  h.transports[0].emitClose(1)
  await waitFor(() => h.transports.length === 2)
  assert.equal(h.supervisor.restartCount, 1)
  h.transports[1].emitData('{"kind":"ready"}\n')
  await waitFor(() => h.supervisor.state === 'ready')
  h.transports[1].emitClose(1)
  await waitFor(() => h.supervisor.state === 'failed')
  assert.equal(h.transports.length, 2)
  assert.equal(h.restarts.length, 1)
})

test('请求/响应关联与超时 reject，terminate 走 quit→EOF→宽限→kill', async () => {
  const h = makeSupervisor({ quitGraceMs: 5 })
  h.supervisor.start()
  await waitFor(() => h.transports.length === 1)
  h.transports[0].emitData('{"kind":"ready"}\n')
  await waitFor(() => h.supervisor.state === 'ready')

  const pending = h.supervisor.request('ping', 'id-1', () => '{"kind":"other"}', 200)
  await waitFor(() => h.transports[0].written.length === 1)
  h.transports[0].emitData('{"kind":"resp","id":"id-1"}\n')
  const frame = await pending
  assert.equal(frame.kind, 'resp')

  const timedOut = h.supervisor.request('slow', 'id-2', () => '{"kind":"other"}', 15)
  await assert.rejects(timedOut, /timeout:slow:15/)

  await h.supervisor.terminate('test')
  assert.equal(h.transports[0].ended, true)
  assert.equal(h.transports[0].killed, true)
  assert.equal(h.supervisor.state, 'idle')
  assert.ok(h.transports[0].written.some((line) => line.includes('"other"')))
})

test('terminate 并发幂等：并发调用共享同一个 Promise 与同一次退出序列', async () => {
  const h = makeSupervisor({ quitGraceMs: 5 })
  h.supervisor.start()
  await waitFor(() => h.transports.length === 1)
  h.transports[0].emitData('{"kind":"ready"}\n')
  await waitFor(() => h.supervisor.state === 'ready')

  const p1 = h.supervisor.terminate('a')
  const p2 = h.supervisor.terminate('b')
  assert.equal(p1, p2)
  await Promise.all([p1, p2])
  const quitLines = h.transports[0].written.filter((line) => line.includes('"other"'))
  assert.equal(quitLines.length, 1)
  assert.equal(h.transports[0].ended, true)
  assert.equal(h.transports[0].killed, true)
  assert.equal(h.supervisor.state, 'idle')
})

test('terminate：end() 内同步触发 close 时立即结束等待，不白等宽限也不 kill', async () => {
  const h = makeSupervisor({ quitGraceMs: 500 })
  h.supervisor.start()
  await waitFor(() => h.transports.length === 1)
  h.transports[0].emitData('{"kind":"ready"}\n')
  await waitFor(() => h.supervisor.state === 'ready')
  h.transports[0].onEnd = () => h.transports[0].emitClose(0)

  const started = Date.now()
  await h.supervisor.terminate('fast-close')
  const elapsed = Date.now() - started
  assert.ok(elapsed < 200, `应提前结束等待，实际 ${elapsed}ms`)
  assert.equal(h.transports[0].ended, true)
  assert.equal(h.transports[0].killed, false)
  assert.equal(h.supervisor.state, 'idle')
})

test('consumeStdout：单 chunk 多行按序解析并完成多个请求，半行残留跨 chunk 拼接', async () => {
  const h = makeSupervisor({ quitGraceMs: 5 })
  h.supervisor.start()
  await waitFor(() => h.transports.length === 1)
  const t = h.transports[0]
  t.emitData('{"kind":"ready"}\n')
  await waitFor(() => h.supervisor.state === 'ready')

  const r1 = h.supervisor.request('a', 'id-1', () => '{"kind":"other"}', 500)
  const r2 = h.supervisor.request('b', 'id-2', () => '{"kind":"other"}', 500)
  await waitFor(() => t.written.length === 2)
  t.emitData('{"kind":"resp","id":"id-1"}\n{"kind":"resp","id":"id-2"}\n{"kind":"ot')
  assert.equal((await r1).id, 'id-1')
  assert.equal((await r2).id, 'id-2')
  t.emitData('her"}\r\n') // 补齐半行 + CRLF：不抛异常、不影响已就绪状态
  assert.equal(h.supervisor.state, 'ready')
  await h.supervisor.terminate('done')
})