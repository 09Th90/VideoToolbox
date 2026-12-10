// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const HOST = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const ZHO = path.join(ROOT, 'tools', 'fixtures', 'mode_zho.srt')

/**
 * v3 W8.3 性能门禁：
 * - 4h 语料（4800 cue × 3s）Host 常驻 R1 全链路 RSS 峰值 < 500MB；
 * - 分块粒度复核（每块 ≤ maxCues，块数 = ceil）；
 * - 用量报表核对：stub 端点 usage 与 report.usage.llm 逐请求对齐。
 * （单块 ≤ 窗口 60% 由 calib:longrun 3200 cue 门禁覆盖。）
 */

function stamp(seconds: number): string {
  const hh = String(Math.floor(seconds / 3600)).padStart(2, '0')
  const mm = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')
  const ss = String(seconds % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss},000`
}

function make4h(file: string): number {
  const count = 4800
  const blocks: string[] = []
  for (let i = 1; i <= count; i += 1) {
    blocks.push(`${i}\n${stamp(i * 3)} --> ${stamp(i * 3 + 2)}\n第 ${i} 句中文台词，帕弥什病毒仍在扩散\n`)
  }
  fs.writeFileSync(file, `${blocks.join('\n')}\n`, 'utf8')
  return count
}

function rssMb(pid: number): number {
  const out = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout || ''
  const match = /"([\d,]+) K"\s*$/m.exec(out.trim())
  if (!match) return 0
  return Number(match[1].replace(/,/g, '')) / 1024
}

interface HostHandle {
  child: ChildProcessWithoutNullStreams
  lines: string[]
  send(message: unknown): void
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
    responses() {
      return lines
        .map((line) => JSON.parse(line) as { id?: string })
        .filter((m) => m.id) as Array<{ id: string; result?: any; error?: { message?: string } }>
    }
  }
}

async function waitFor(fn: () => boolean, timeoutMs = 300000): Promise<void> {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待 Host 超时')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

let nextId = 1
async function rpc(host: HostHandle, method: string, params: unknown): Promise<any> {
  const id = `p${nextId++}`
  host.send({ id, method, params })
  await waitFor(() => host.responses().some((r) => r.id === id), 60000)
  const response = host.responses().find((r) => r.id === id)
  assert.equal(response?.error, undefined, response?.error?.message)
  return response?.result
}

test('W8.3 性能：4h 语料 Host 常驻 RSS < 500MB，分块粒度与用量报表核对', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-perf4h-'))
  const source = path.join(temp, 'perf_4h.srt')
  const count = make4h(source)
  const host = startHost()
  let peak = 0
  const sample = (): void => {
    peak = Math.max(peak, rssMb(host.child.pid))
  }
  try {
    const started = await rpc(host, 'calib.lineage.start', {
      sourcePath: source,
      mode: 'pgr',
      workRoot: temp,
      python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: ['-3.12'], serverPath: SERVER },
      proposer: { kind: 'marker' },
      stopAfter: 'R1'
    })
    const lineageId = started.lineageId as string
    const startedPoll = Date.now()
    let seq = 0
    let status: any
    for (;;) {
      sample()
      const pollId = `perf-${++seq}`
      host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
      await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
      status = host.responses().find((r) => r.id === pollId)?.result
      if (status && status.driving === false) break
      if (Date.now() - startedPoll > 300000) throw new Error('4h 语料驱动超时')
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    sample()
    assert.equal(status.state, 'R1_DONE', JSON.stringify(status.rounds))
    const r1 = status.rounds.find((r: any) => r.round === 'R1' && r.status === 'done')
    assert.ok(r1?.outPath)
    assert.ok(peak > 0 && peak < 500, `Host RSS 峰值 ${peak.toFixed(1)}MB`)
    const jobId = r1.runId
    assert.ok(jobId)
    const job = await rpc(host, 'calib.status', { jobId })
    assert.equal(job.report.cueCount, count)
    // 分块粒度：cue 上限 40 + 字符预算双约束 ⇒ 块数 ≥ ceil(cues/40)，且不得整片单块。
    assert.ok(job.report.chunkCount >= Math.ceil(count / 40), `块数 ${job.report.chunkCount}`)
    assert.ok(job.report.chunkCount <= count / 10, `块数过碎 ${job.report.chunkCount}`)
    assert.equal(job.report.verify.ok, true)
    console.log(`[perf4h] cues=${count} chunks=${job.report.chunkCount} peakRss=${peak.toFixed(1)}MB`)

    // 用量报表核对：stub 端点每请求 10/5 tokens，report.usage.llm 必须逐请求对齐。
    let requests = 0
    const stub = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        requests += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'stub', choices: [{ index: 0, message: { role: 'assistant', content: '[]' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
      })
    })
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', () => resolve()))
    const address = stub.address() as { port: number }
    const role = { baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'test-key', model: 'stub' }
    const small = await rpc(host, 'calib.lineage.start', {
      sourcePath: ZHO,
      mode: 'zho',
      workRoot: path.join(temp, 'usage'),
      python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: ['-3.12'], serverPath: SERVER },
      proposer: { kind: 'agent', ai: { roles: { proposer: role } } },
      stopAfter: 'R1'
    })
    const smallStatus = await (async () => {
      const t0 = Date.now()
      let n = 0
      for (;;) {
        const pollId = `usage-${++n}`
        host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId: small.lineageId } })
        await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
        const st = host.responses().find((r) => r.id === pollId)?.result
        if (st && st.driving === false) return st
        if (Date.now() - t0 > 120000) throw new Error('用量用例超时')
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    })()
    const smallR1 = smallStatus.rounds.find((r: any) => r.round === 'R1' && r.status === 'done')
    const smallJob = await rpc(host, 'calib.status', { jobId: smallR1.runId })
    const llm = smallJob.report.usage?.llm?.proposer
    assert.ok(llm, JSON.stringify(smallJob.report.usage ?? {}))
    assert.equal(llm.requests, requests)
    assert.equal(llm.promptTokens, requests * 10)
    assert.equal(llm.completionTokens, requests * 5)
    await new Promise<void>((resolve) => stub.close(() => resolve()))
    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})