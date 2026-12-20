
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CalibMemoryStore, CalibRunMemory } from '@vt/calib/memory'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const HOST = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')

/**
 * v3 W8.1 门禁（Host 端到端）：
 * - R1 轮尾 sediment 产候选（report.sediment + L3 kb-candidates），权威库**不自动入库**；
 * - 显式 calib.kb.promote 才过闸写库（high 入 / medium 拒）；
 * - calib.dream.run 后台固化：首跑 ran、间隔内节流、dream-state 落盘。
 */

interface HostHandle {
  child: ChildProcessWithoutNullStreams
  lines: string[]
  send(message: unknown): void
  events(): Array<{ jobId: string; type: string; data?: Record<string, unknown> }>
  responses(): Array<{ id: string; result?: any; error?: { message?: string } }>
}

function startHost(): HostHandle {
  assert.ok(fs.existsSync(HOST), `缺少 Host 产物：${HOST}（先 npm run build）`)
  const child = spawn(process.execPath, [HOST], {
    cwd: ROOT,
    env: { ...process.env, VT_HOST_TRANSPORT: 'stdio' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  }) as ChildProcessWithoutNullStreams
  const lines: string[] = []
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    if (line.trim()) lines.push(line)
  })
  child.stderr.resume()
  return {
    child,
    lines,
    send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    },
    events() {
      return lines
        .map((line) => JSON.parse(line) as { method?: string; params?: { jobId: string; type: string } })
        .filter((m) => m.method === 'calib.event')
        .map((m) => m.params as { jobId: string; type: string; data?: Record<string, unknown> })
    },
    responses() {
      return lines
        .map((line) => JSON.parse(line) as { id?: string })
        .filter((m) => m.id) as Array<{ id: string; result?: any; error?: { message?: string } }>
    }
  }
}

async function waitFor(fn: () => boolean, timeoutMs = 240000): Promise<void> {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待 Host 超时')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

let nextId = 1
async function rpc(host: HostHandle, method: string, params: unknown): Promise<any> {
  const id = `r${nextId++}`
  host.send({ id, method, params })
  await waitFor(() => host.responses().some((r) => r.id === id), 60000)
  const response = host.responses().find((r) => r.id === id)
  assert.equal(response?.error, undefined, response?.error?.message)
  return response?.result
}

test('W8.1 Host：轮尾沉淀不入库 + 显式 promote 过闸 + dream 节流', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-kb-'))
  const kb = path.join(temp, 'subtitle_learned_kb.json')
  fs.writeFileSync(
    kb,
    JSON.stringify({ version: 1, candidates: {}, entries: [{ wrong: '既有', right: '既有官方', mode: 'pgr' }] }, null, 1),
    'utf8'
  )
  const kbBefore = createHash('sha256').update(fs.readFileSync(kb)).digest('hex')
  const host = startHost()
  try {
    const started = await rpc(host, 'calib.lineage.start', {
      sourcePath: SOURCE,
      mode: 'pgr',
      workRoot: temp,
      python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'], serverPath: SERVER },
      proposer: { kind: 'marker' },
      stopAfter: 'R1'
    })
    const lineageId = started.lineageId as string
    assert.ok(lineageId)
    await waitFor(() => host.events().some((e) => e.type === 'commit' && e.jobId.includes(':R1:')), 120000)
    const jobId = host.events().find((e) => e.type === 'commit' && e.jobId.includes(':R1:'))!.jobId
    await waitFor(() => host.events().some((e) => e.type === 'job.done' && e.jobId === jobId), 120000)
    const status = await rpc(host, 'calib.status', { jobId })
    const sediment = status.report?.sediment
    assert.ok(sediment, JSON.stringify(status.report ?? {}).slice(0, 400))
    assert.ok(['mcp', 'deterministic'].includes(sediment.source))
    assert.equal(typeof sediment.cursor, 'number')
    assert.ok(Array.isArray(sediment.candidates))

    // 候选落 L3 台账；权威库未被自动写入。
    const memPath = path.join(temp, 'lineage', lineageId, 'memory.jsonl')
    assert.ok(fs.existsSync(memPath))
    const store = new CalibMemoryStore()
    store.load(memPath)
    const memory = new CalibRunMemory(store, { runId: 'assert', sourceSha256: '', mode: 'pgr', lineageId })
    assert.ok(memory.kbCandidates().length >= 1, '轮尾应产学习候选')
    assert.equal(createHash('sha256').update(fs.readFileSync(kb)).digest('hex'), kbBefore, '候选不得自动入库')

    // 显式 promote：补一条 high + 一条 medium，验证 0.85 闸。
    memory.recordKbCandidates([
      ...memory.kbCandidates(),
      { term: '沉淀高置信', official: '沉淀高置信官方', mode: 'pgr', cue: 9, confidence: 'high', evidence: '沉淀高置信官方', source: 'sediment', count: 3 },
      { term: '沉淀中置信', official: '沉淀中置信官方', mode: 'pgr', cue: 10, confidence: 'medium', evidence: '沉淀中置信官方', source: 'sediment', count: 1 }
    ])
    store.save(memPath)
    const promoted = await rpc(host, 'calib.kb.promote', { lineageId, kbPath: kb })
    assert.equal(promoted.state, 'ok', JSON.stringify(promoted))
    assert.ok(promoted.promoted.includes('pgr|沉淀高置信'))
    // medium 在 TS 前置闸即被滤除（0.6 < 0.85），根本不会送到写库层。
    assert.ok(!promoted.promoted.includes('pgr|沉淀中置信'))
    const payload = JSON.parse(fs.readFileSync(kb, 'utf8'))
    assert.equal(payload.candidates['pgr|沉淀高置信'].status, 'confirmed')
    assert.equal(payload.candidates['pgr|沉淀中置信'], undefined)

    // dream：首跑 ran、间隔内节流、状态落盘。
    const dream1 = await rpc(host, 'calib.dream.run', { workRoot: temp })
    assert.equal(dream1.ran, true, JSON.stringify(dream1))
    const dream2 = await rpc(host, 'calib.dream.run', { workRoot: temp })
    assert.deepEqual(dream2, { ran: false, reason: 'throttled' })
    assert.ok(fs.existsSync(path.join(temp, 'dream-state.json')))

    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
    assert.equal(host.child.exitCode, 0)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})