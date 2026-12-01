import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentEventBridge } from '../../apps/desktop/src/main/services/agent-event-bridge'
import { CalibJobService } from '../../apps/desktop/src/main/services/calib-job'
import { AgentRpcClient } from '../../apps/desktop/src/main/agent/rpc-client'
import type { CalibAgentEvent } from '../../apps/desktop/src/shared/types'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')

function service(root: string, onEvent?: (event: CalibAgentEvent) => void) {
  return new CalibJobService({
    workRoot: root,
    serverPath: SERVER,
    pythonExe: process.env.VT_PYTHON_EXE || 'py',
    pythonArgsPrefix: ['-3.12'],
    onEvent
  })
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 30000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = fn()
    if (value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error('等待作业超时')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

test('AgentEventBridge：seq 连续、重复事件被丢弃、批量冲刷保序', () => {
  const seen: CalibAgentEvent[] = []
  const bridge = new AgentEventBridge((event) => seen.push(event), 7)
  for (let index = 0; index < 100; index += 1) {
    bridge.push({
      jobId: 'j1',
      type: 'stage',
      at: `2026-12-01T00:00:${String(index).padStart(2, '0')}.000Z`,
      state: 'PREPARE'
    })
  }
  bridge.push({ jobId: 'j1', type: 'stage', at: '2026-12-01T00:00:00.000Z', state: 'PREPARE' })
  bridge.flush()
  assert.equal(seen.length, 100)
  assert.deepEqual(seen.map((event) => event.seq), Array.from({ length: 100 }, (_, index) => index + 1))
  assert.equal(new Set(seen.map((event) => event.seq)).size, 100)
})

test('CalibJobService：真实片源 start→done，状态/阶段/报告可查询', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g6-job-'))
  try {
    const events: CalibAgentEvent[] = []
    const jobs = service(temp, (event) => events.push(event))
    const started = jobs.start({ sourcePath: SOURCE, mode: 'cockpit', workDir: path.join(temp, 'run') })
    assert.equal(started.state, 'running')
    const done = await waitFor(() => {
      const status = jobs.status(started.jobId)
      return !Array.isArray(status) && status.state === 'done' ? status : undefined
    })
    assert.equal(done.stage, 'DONE')
    assert.equal(done.commits, done.chunks)
    assert.ok(done.report)
    assert.match(done.report.runDigest, /^[0-9a-f]{64}$/)
    assert.ok(fs.existsSync(path.join(temp, 'calib-memory.jsonl')))
    assert.equal(events.filter((event) => event.type === 'job.done').length, 1)
    assert.ok(events.some((event) => event.type === 'commit'))
    assert.ok(events.filter((event) => event.type === 'stage').length >= 8)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('CalibJobService：取消后无残留，resume 从检查点继续并完成', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g6-cancel-'))
  try {
    const events: CalibAgentEvent[] = []
    const jobs = service(temp, (event) => events.push(event))
    const started = jobs.start({ sourcePath: SOURCE, mode: 'cockpit', workDir: path.join(temp, 'run') })
    const cancelled = jobs.cancel(started.jobId)
    assert.equal(cancelled.state, 'cancelling')
    const final = await waitFor(() => {
      const status = jobs.status(started.jobId)
      return !Array.isArray(status) && status.state === 'cancelled' ? status : undefined
    })
    assert.equal(final.state, 'cancelled')
    assert.ok(events.some((event) => event.type === 'job.cancelled'))

    const resumed = jobs.resume(started.jobId)
    assert.equal(resumed.state, 'running')
    const done = await waitFor(() => {
      const status = jobs.status(started.jobId)
      return !Array.isArray(status) && status.state === 'done' ? status : undefined
    })
    assert.equal(done.state, 'done')
    assert.ok(done.report)
    assert.ok(events.some((event) => event.type === 'resumed'))
    assert.ok(fs.existsSync(path.join(temp, 'run', 'mode_pgr.calib.srt')))
    const seqs = events.map((event) => event.seq)
    assert.deepEqual(seqs, Array.from({ length: seqs.length }, (_, index) => index + 1))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Cockpit UI 与作业服务不携带密钥，关闭 flag 时旧入口仍在', () => {
  const page = fs.readFileSync(path.join(ROOT, 'apps/desktop/src/renderer/src/features/cockpit/page.tsx'), 'utf8')
  const job = fs.readFileSync(path.join(ROOT, 'apps/desktop/src/main/services/calib-job.ts'), 'utf8')
  for (const text of [page, job]) {
    assert.doesNotMatch(text, /api[_-]?key|authorization|bearer\s|sk-[a-z0-9]/i)
  }
  const feature = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/desktop/src/renderer/src/features/cockpit/feature.json'), 'utf8'))
  assert.equal(feature.order, 50)
  assert.match(page, /vt\.cockpit\.enabled/)
  const calib = fs.readFileSync(path.join(ROOT, 'apps/desktop/src/main/ipc/features/calib.ts'), 'utf8')
  assert.match(calib, /calib:run|calibRun/)
})

test('AgentRpcClient：只暴露窄 RPC，ping 校验 pong', async () => {
  const calls: string[] = []
  const client = new AgentRpcClient({
    request: async (method) => {
      calls.push(method)
      return method === 'host.ping' ? { pong: true, pid: 123 } : null
    }
  })
  assert.deepEqual(await client.ping(), { pong: true, pid: 123 })
  assert.deepEqual(calls, ['host.ping'])
})
