
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const HOST = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')

/**
 * v3 W7 门禁：R1→R2→SUMMARY 三轮端到端（stub summarizer，不依赖真实密钥）。
 * - SUMMARY 只读：r2_out / 原始源 hash 不变；summary.json 侧车为唯一产物；
 * - tags 防幻觉：编造 tag 被引擎过滤；segments10 连续覆盖；
 * - map 失败 ⇒ 占位 + blocker，不整轮失败；重跑总结走 forced 新 run。
 */

interface HostHandle {
  child: ChildProcessWithoutNullStreams
  lines: string[]
  send(message: unknown): void
  events(): Array<{ jobId: string; type: string; state?: string; data?: Record<string, unknown> }>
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
        .map((line) => JSON.parse(line) as { method?: string; params?: { jobId: string; type: string; state?: string } })
        .filter((m) => m.method === 'calib.event')
        .map((m) => m.params as { jobId: string; type: string; state?: string; data?: Record<string, unknown> })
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

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

let nextId = 1
async function rpc(host: HostHandle, method: string, params: unknown): Promise<any> {
  const id = `s${nextId++}`
  host.send({ id, method, params })
  await waitFor(() => host.responses().some((r) => r.id === id), 60000)
  const response = host.responses().find((r) => r.id === id)
  assert.equal(response?.error, undefined, response?.error?.message)
  return response?.result
}

async function driveToStop(host: HostHandle, lineageId: string, tag: string): Promise<any> {
  const startedPoll = Date.now()
  let pollSeq = 0
  for (;;) {
    const pollId = `${tag}-${lineageId}-${++pollSeq}`
    host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
    await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
    const status = host.responses().find((r) => r.id === pollId)?.result
    if (status && status.driving === false) return status
    if (Date.now() - startedPoll > 240000) throw new Error('三轮驱动超时')
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

/** stub OpenAI 兼容端点：按 system 角色分流（校准子代理 / 章节 map / 总结 reduce）。 */
function startStubLlm(state: { mapFail: boolean }): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { messages?: Array<{ role: string; content: string }> }
      const system = parsed.messages?.find((m) => m.role === 'system')?.content ?? ''
      const user = parsed.messages?.find((m) => m.role === 'user')?.content ?? ''
      let content = '[]'
      if (system.includes('章节摘要子代理')) {
        content = state.mapFail
          ? '模型故障模拟'
          : JSON.stringify({ chapter_title: '玩法概览', chapter_digest: '本章讨论战双帕弥什玩法与终结技释放。', key_terms: ['终结技'], boundary_confidence: 0.8 })
      } else if (system.includes('总结合成子代理')) {
        const cueCount = Number(/全片共 (\d+) 条 cue/.exec(user)?.[1] ?? 0)
        const segments10 = Array.from({ length: 10 }, (_, i) => ({
          startCue: Math.floor((i * cueCount) / 10),
          endCue: i === 9 ? cueCount : Math.floor(((i + 1) * cueCount) / 10),
          label: `分段${i + 1}`
        }))
        content = JSON.stringify({
          title: '战双帕弥什名场面合集',
          tags: ['战双帕弥什', '终结技', '编造词xyz'],
          synopsis: '全片围绕战双帕弥什玩法展开。',
          segments10
        })
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'stub', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as { port: number }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done()))
      })
    })
  })
}

test('W7 Host：R1→R2→SUMMARY 三轮端到端，只读 + 防幻觉 + 降级 + 重跑', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-summary-'))
  const stub = await startStubLlm({ mapFail: false })
  const host = startHost()
  const role = { baseUrl: stub.url, apiKey: 'test-key', model: 'stub' }
  const params = {
    sourcePath: SOURCE,
    mode: 'pgr',
    workRoot: temp,
    python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'], serverPath: SERVER },
    proposer: { kind: 'agent', ai: { roles: { proposer: role, summarizer: role } } }
  }
  try {
    const sourceHash = sha256(SOURCE)
    const started = await rpc(host, 'calib.lineage.start', params)
    const lineageId = started.lineageId as string
    const status = await driveToStop(host, lineageId, 'poll')
    assert.equal(status.state, 'COMPLETE', JSON.stringify(status.rounds))
    const r2 = status.rounds.find((r: any) => r.round === 'R2' && r.status === 'done')
    const summary = status.rounds.find((r: any) => r.round === 'SUMMARY' && r.status === 'done')
    assert.ok(r2?.outPath && summary?.outPath, JSON.stringify(status.rounds))
    assert.ok(summary.outPath.endsWith('summary.json'))

    const r2Hash = sha256(r2.outPath)
    const doc = JSON.parse(fs.readFileSync(summary.outPath, 'utf8'))
    assert.equal(doc.schemaVersion, 1)
    assert.equal(doc.round, 'SUMMARY')
    assert.equal(doc.tags.length, 10)
    assert.ok(!doc.tags.includes('编造词xyz'), '编造 tag 必须被引擎过滤')
    assert.ok(doc.tags.includes('战双帕弥什'))
    assert.ok(doc.chapters.length >= 8 && doc.chapters.length <= 20)
    assert.equal(doc.segments10.length, 10)
    assert.equal(doc.segments10[0].startCue, 0)
    const cueCount = fs
      .readFileSync(SOURCE, 'utf8')
      .replace(/^﻿/, '')
      .split(/\r?\n\r?\n/)
      .filter((block) => block.split(/\r?\n/).filter((l) => l.length > 0).length >= 2).length
    assert.equal(doc.segments10[9].endCue, cueCount)
    for (let i = 1; i < 10; i += 1) assert.equal(doc.segments10[i].startCue, doc.segments10[i - 1].endCue)
    assert.deepEqual(doc.blockers, [])
    assert.ok(doc.usage?.summarizer?.requests >= 1)

    // 只读铁律：SUMMARY 不改任何字幕。
    assert.equal(sha256(r2.outPath), r2Hash)
    assert.equal(sha256(SOURCE), sourceHash)
    const mapEvents = host.events().filter((e) => e.state === 'summary/map')
    assert.ok(mapEvents.length >= 8)
    assert.ok(host.events().some((e) => e.state === 'summary/reduce'))

    // 重跑总结：forced + 显式 SUMMARY 开新 run。
    const rerun = await rpc(host, 'calib.lineage.start', { ...params, forced: true, round: 'SUMMARY' })
    assert.equal(rerun.lineageId, lineageId)
    const afterRerun = await driveToStop(host, lineageId, 'rerun')
    assert.equal(afterRerun.rounds.filter((r: any) => r.round === 'SUMMARY' && r.status === 'done').length, 2)
    assert.equal(sha256(r2.outPath), r2Hash)

    // map 全失败 ⇒ 占位 + blocker，轮仍 done（不整轮失败）。
    stub.close()
    const stubFail = await startStubLlm({ mapFail: true })
    const failParams = { ...params, proposer: { kind: 'agent', ai: { roles: { proposer: { ...role, baseUrl: stubFail.url }, summarizer: { ...role, baseUrl: stubFail.url } } } } }
    await rpc(host, 'calib.lineage.start', { ...failParams, forced: true, round: 'SUMMARY' })
    const afterFail = await driveToStop(host, lineageId, 'fail')
    const failedSummary = afterFail.rounds.filter((r: any) => r.round === 'SUMMARY' && r.status === 'done').pop()
    const failDoc = JSON.parse(fs.readFileSync(failedSummary.outPath, 'utf8'))
    assert.ok(failDoc.blockers.some((b: string) => b.startsWith('MAP_FAILED')))
    assert.ok(failDoc.chapters.every((c: any) => c.degraded === true))
    assert.equal(failDoc.tags.length, 10)
    assert.equal(sha256(r2.outPath), r2Hash)
    await stubFail.close()

    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
  } finally {
    host.child.kill()
    await stub.close().catch(() => undefined)
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})