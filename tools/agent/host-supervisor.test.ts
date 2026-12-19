// @version 4.26.1

/**
 * AgentHostSupervisor 生命周期单测（纯 Node，注入 fake fork / channel）。
 *
 * 覆盖：
 * - stop() 先发 host.shutdown 等 Host 自行退出，不直接 kill；
 * - host.shutdown 无响应时超时后走 child.kill() 兜底；
 * - ready 后稳定窗口到达将重启计数归零；窗口内再次崩溃继续累计；
 * - 超过 maxRestarts 进入 failed。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { AgentHostSupervisor } from '../../apps/desktop/src/main/agent/host-supervisor'

function makeEntry(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-host-supervisor-'))
  const entry = path.join(dir, 'agent-host.cjs')
  fs.writeFileSync(entry, '// fake host entry\n', 'utf8')
  const hash = createHash('sha256').update(fs.readFileSync(entry)).digest('hex')
  fs.writeFileSync(path.join(dir, 'agent-host.sha256'), `${hash}\n`, 'utf8')
  return entry
}

class FakeChild extends EventEmitter {
  readonly pid: number
  killed = false
  posted: unknown[] = []
  constructor(pid: number) {
    super()
    this.pid = pid
  }
  postMessage(message: unknown): void {
    this.posted.push(message)
  }
  kill(): void {
    this.killed = true
    setTimeout(() => this.emit('exit', null), 2)
  }
  exit(code: number | null): void {
    this.emit('exit', code)
  }
}

class FakePort {
  closed = false
  private readonly listeners = new Map<string, Array<(event: { data: unknown }) => void>>()
  onPost?: (message: { id?: string; method?: string; params?: unknown }) => void

  on(event: string, listener: (event: { data: unknown }) => void): this {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }
  start(): void {}
  close(): void {
    this.closed = true
  }
  postMessage(message: { id?: string; method?: string; params?: unknown }): void {
    if (this.closed) throw new Error('port closed')
    this.onPost?.(message)
  }
  emitMessage(data: unknown): void {
    if (this.closed) return
    for (const listener of this.listeners.get('message') ?? []) listener({ data })
  }
}

interface Harness {
  supervisor: AgentHostSupervisor
  children: FakeChild[]
  shutdownCalls: string[]
  pings: number[]
  statuses: string[]
  entry: string
}

function createHarness(
  options: {
    shutdownMode?: 'exit' | 'respond-only' | 'hang'
    stableResetMs?: number
    restartBaseMs?: number
    maxRestarts?: number
    shutdownRequestTimeoutMs?: number
    shutdownGraceMs?: number
    pingTimeoutMs?: number
    pingMode?: 'reply' | 'drop'
  } = {}
): Harness {
  const entry = makeEntry()
  const children: FakeChild[] = []
  const shutdownCalls: string[] = []
  const pings: number[] = []
  const statuses: string[] = []
  let pid = 1000
  const mode = options.shutdownMode ?? 'exit'
  const pingMode = options.pingMode ?? 'reply'

  const supervisor = new AgentHostSupervisor({
    entry,
    maxRestarts: options.maxRestarts ?? 3,
    restartBaseMs: options.restartBaseMs ?? 5,
    stableResetMs: options.stableResetMs ?? 60_000,
    shutdownRequestTimeoutMs: options.shutdownRequestTimeoutMs ?? 500,
    shutdownGraceMs: options.shutdownGraceMs ?? 1500,
    pingTimeoutMs: options.pingTimeoutMs ?? 3000,
    onStatus: (status) => statuses.push(status.state),
    fork: (() => {
      const child = new FakeChild((pid += 1))
      children.push(child)
      return child
    }) as never,
    createChannel: () => {
      const port = new FakePort()
      port.onPost = (message) => {
        if (message.method === 'host.ping') {
          if (pingMode === 'drop') {
            pings.push(Date.now())
            return
          }
          port.emitMessage({ id: message.id, result: { pong: true, ts: Date.now(), uptimeMs: 5 } })
          return
        }
        if (message.method === 'host.shutdown') {
          shutdownCalls.push(message.method)
          const child = children[children.length - 1]
          if (mode === 'exit') {
            port.emitMessage({ id: message.id, result: { ok: true } })
            setTimeout(() => child?.exit(0), 5)
          } else if (mode === 'respond-only') {
            port.emitMessage({ id: message.id, result: { ok: true } })
          }
          // hang：不响应、不退出
        }
      }
      return { port1: port as never, port2: new FakePort() as never }
    }
  })
  return { supervisor, children, shutdownCalls, pings, statuses, entry }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('stop() 先发 host.shutdown 等 Host 自行退出，不直接 kill', async () => {
  const h = createHarness({ shutdownMode: 'exit' })
  h.supervisor.start()
  await waitFor(() => h.supervisor.status().state === 'ready')
  const child = h.children[0]
  await h.supervisor.stop()
  assert.deepEqual(h.shutdownCalls, ['host.shutdown'])
  assert.equal(child.killed, false)
  assert.equal(h.supervisor.status().state, 'stopped')
})

test('host.shutdown 无响应时超时后 child.kill() 兜底', async () => {
  const h = createHarness({ shutdownMode: 'hang', shutdownRequestTimeoutMs: 20, shutdownGraceMs: 30 })
  h.supervisor.start()
  await waitFor(() => h.supervisor.status().state === 'ready')
  const child = h.children[0]
  await h.supervisor.stop()
  assert.deepEqual(h.shutdownCalls, ['host.shutdown'])
  assert.equal(child.killed, true)
  assert.equal(h.supervisor.status().state, 'stopped')
})

test('ready 后稳定窗口到达将重启计数归零', async () => {
  const h = createHarness({ stableResetMs: 50, restartBaseMs: 5, maxRestarts: 3 })
  h.supervisor.start()
  await waitFor(() => h.supervisor.status().state === 'ready')
  h.children[0].exit(1)
  await waitFor(() => h.children.length === 2 && h.supervisor.status().state === 'ready')
  assert.equal(h.supervisor.status().restarts, 1)

  await waitFor(() => h.supervisor.status().restarts === 0, 1000)
  assert.equal(h.supervisor.status().state, 'ready')

  // 归零后再次崩溃，从 1 重新累计而不是继续累加到 2。
  h.children[1].exit(1)
  await waitFor(() => h.supervisor.status().state === 'restarting' || h.supervisor.status().restarts >= 1)
  assert.equal(h.supervisor.status().restarts, 1)
  await h.supervisor.stop()
})

test('稳定窗口内再次崩溃继续累计', async () => {
  const h = createHarness({ stableResetMs: 500, restartBaseMs: 5, maxRestarts: 3 })
  h.supervisor.start()
  await waitFor(() => h.supervisor.status().state === 'ready')
  h.children[0].exit(1)
  await waitFor(() => h.children.length === 2 && h.supervisor.status().state === 'ready')
  h.children[1].exit(1)
  await waitFor(() => h.children.length === 3 && h.supervisor.status().state === 'ready')
  assert.equal(h.supervisor.status().restarts, 2)
  await h.supervisor.stop()
})

test('超过 maxRestarts 进入 failed', async () => {
  const h = createHarness({ maxRestarts: 1, restartBaseMs: 5, stableResetMs: 60_000 })
  h.supervisor.start()
  await waitFor(() => h.supervisor.status().state === 'ready')
  h.children[0].exit(1)
  await waitFor(() => h.children.length === 2 && h.supervisor.status().state === 'ready')
  h.children[1].exit(1)
  await waitFor(() => h.supervisor.status().state === 'failed')
  assert.equal(h.supervisor.status().state, 'failed')
})

test('stop() 并发幂等：并发调用共享同一个 Promise，只发一次 host.shutdown', async () => {
  const h = createHarness({ shutdownMode: 'exit' })
  h.supervisor.start()
  await waitFor(() => h.supervisor.status().state === 'ready')
  const p1 = h.supervisor.stop()
  const p2 = h.supervisor.stop()
  assert.equal(p1, p2)
  await Promise.all([p1, p2])
  assert.deepEqual(h.shutdownCalls, ['host.shutdown'])
  assert.equal(h.supervisor.status().state, 'stopped')
})

test('probeReady 重试定时器：stop() 清理后不再发起新的 host.ping', async () => {
  const h = createHarness({ shutdownMode: 'exit', pingMode: 'drop', pingTimeoutMs: 15 })
  h.supervisor.start()
  await waitFor(() => h.pings.length === 1)
  // 等首次 ping 超时（15ms）并挂上 200ms 重试定时器
  await new Promise((resolve) => setTimeout(resolve, 40))
  await h.supervisor.stop()
  const afterStop = h.pings.length
  await new Promise((resolve) => setTimeout(resolve, 320))
  assert.equal(h.pings.length, afterStop)
  assert.equal(h.supervisor.status().state, 'stopped')
})