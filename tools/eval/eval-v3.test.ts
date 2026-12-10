// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { goldenFiles, runEval, variantFiles } from './harness'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const HOST = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')

/**
 * v3 W8.2 门禁：
 * - 20 片源回归（16 fixtures + 4 确定性变体）：逐片铁律不变量 + verify 全绿、hash 可复现；
 * - 「两轮+总结」端到端黄金用例：marker 两轮真实接地 + stub summarizer 总结，
 *   只读铁律 / 防幻觉 tags / segments10 连续覆盖 / 轮尾沉淀候选 全断言。
 * 无真实 LLM key：stub 端点仅供门禁，不用于质量结论。
 */

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

test('W8.2 评测：20 片源回归铁律全绿，输出 hash 可复现', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-eval20-'))
  try {
    const files = [...goldenFiles(), ...variantFiles(temp)]
    assert.equal(files.length, 20)
    const report = await runEval(files, { mode: 'eval-w82', workRoot: path.join(temp, 'run1') })
    assert.equal(report.sources, 20)
    assert.ok(report.accepted > 0)
    for (const sample of report.samples) {
      assert.equal(sample.verifyOk, true, `${sample.file} verify 失败`)
      assert.deepEqual(
        sample.invariants,
        { cueCountPreserved: true, timelinePreserved: true, englishLinesUnchanged: true },
        `${sample.file} 铁律不变量破坏`
      )
      assert.match(sample.outputHash, /^[a-f0-9]{64}$/)
    }
    // 复现性：同两片源再跑一遍，hash 逐字一致。
    const again = await runEval(files.slice(0, 2), { mode: 'eval-w82', workRoot: path.join(temp, 'run2') })
    for (let i = 0; i < 2; i += 1) {
      assert.equal(again.samples[i].outputHash, report.samples[i].outputHash, `${files[i]} hash 不可复现`)
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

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

async function waitFor(fn: () => boolean, timeoutMs = 240000): Promise<void> {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待 Host 超时')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

let nextId = 1
async function rpc(host: HostHandle, method: string, params: unknown): Promise<any> {
  const id = `e${nextId++}`
  host.send({ id, method, params })
  await waitFor(() => host.responses().some((r) => r.id === id), 60000)
  const response = host.responses().find((r) => r.id === id)
  assert.equal(response?.error, undefined, response?.error?.message)
  return response?.result
}

async function driveToStop(host: HostHandle, lineageId: string, tag: string): Promise<any> {
  const startedPoll = Date.now()
  let seq = 0
  for (;;) {
    const pollId = `${tag}-${++seq}`
    host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
    await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
    const status = host.responses().find((r) => r.id === pollId)?.result
    if (status && status.driving === false) return status
    if (Date.now() - startedPoll > 240000) throw new Error('驱动超时')
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

/** stub OpenAI 兼容端点：章节 map / 总结 reduce 分流（与 W7 门禁同口径）。 */
function startStubLlm(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { messages?: Array<{ role: string; content: string }> }
      const system = parsed.messages?.find((m) => m.role === 'system')?.content ?? ''
      const user = parsed.messages?.find((m) => m.role === 'user')?.content ?? ''
      let content = '[]'
      if (system.includes('章节摘要子代理')) {
        content = JSON.stringify({ chapter_title: '玩法概览', chapter_digest: '本章讨论战双帕弥什玩法与终结技释放。', key_terms: ['终结技'], boundary_confidence: 0.8 })
      } else if (system.includes('总结合成子代理')) {
        const cueCount = Number(/全片共 (\d+) 条 cue/.exec(user)?.[1] ?? 0)
        const segments10 = Array.from({ length: 10 }, (_, i) => ({
          startCue: Math.floor((i * cueCount) / 10),
          endCue: i === 9 ? cueCount : Math.floor(((i + 1) * cueCount) / 10),
          label: `分段${i + 1}`
        }))
        content = JSON.stringify({ title: '战双帕弥什名场面合集', tags: ['战双帕弥什', '终结技', '编造词xyz'], synopsis: '全片围绕战双帕弥什玩法展开。', segments10 })
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'stub', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as { port: number }
      resolve({ url: `http://127.0.0.1:${address.port}`, close: () => new Promise((done) => server.close(() => done())) })
    })
  })
}

function parseBlocks(text: string): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const block of text.replace(/^﻿/, '').split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter((line) => line.length > 0)
    if (lines.length < 2) continue
    map.set(lines[0], lines.slice(2))
  }
  return map
}

test('W8.2 评测：两轮+总结黄金端到端（只读/防幻觉/连续分段/沉淀）', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-eval-lineage-'))
  const stub = await startStubLlm()
  const host = startHost()
  const role = { baseUrl: stub.url, apiKey: 'test-key', model: 'stub' }
  const base = {
    sourcePath: SOURCE,
    mode: 'pgr',
    workRoot: temp,
    python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: ['-3.12'], serverPath: SERVER }
  }
  try {
    const sourceHash = sha256(SOURCE)
    const started = await rpc(host, 'calib.lineage.start', { ...base, proposer: { kind: 'marker' }, stopAfter: 'R2' })
    const lineageId = started.lineageId as string
    const twoRounds = await driveToStop(host, lineageId, 'two')
    assert.equal(twoRounds.state, 'R2_DONE')
    const r1 = twoRounds.rounds.find((r: any) => r.round === 'R1' && r.status === 'done')
    const r2 = twoRounds.rounds.find((r: any) => r.round === 'R2' && r.status === 'done')
    assert.ok(r1?.outPath && r2?.outPath)
    const sourceCues = parseBlocks(fs.readFileSync(SOURCE, 'utf8'))
    const r1Cues = parseBlocks(fs.readFileSync(r1.outPath, 'utf8'))
    const r2Cues = parseBlocks(fs.readFileSync(r2.outPath, 'utf8'))
    let adopted = 0
    for (const [num, lines] of sourceCues) {
      const a = r1Cues.get(num)
      const b = r2Cues.get(num)
      assert.ok(a && b)
      if (a.join('\n') !== lines.join('\n')) {
        adopted += 1
        assert.deepEqual(b, a, `cue ${num} R1 已采纳被 R2 回退`)
      }
    }
    assert.ok(adopted > 0)
    const r2Hash = sha256(r2.outPath)

    // 总结轮：stub summarizer（R1/R2 已 done，额度不重开）。
    await rpc(host, 'calib.lineage.start', { ...base, proposer: { kind: 'agent', ai: { roles: { proposer: role, summarizer: role } } }, round: 'SUMMARY' })
    const complete = await driveToStop(host, lineageId, 'sum')
    assert.equal(complete.state, 'COMPLETE', JSON.stringify(complete.rounds))
    const summary = complete.rounds.find((r: any) => r.round === 'SUMMARY' && r.status === 'done')
    assert.ok(summary?.outPath?.endsWith('summary.json'))
    const doc = JSON.parse(fs.readFileSync(summary.outPath, 'utf8'))
    assert.ok(doc.tags.length <= 10)
    assert.ok(doc.tags.includes('战双帕弥什'))
    assert.ok(!doc.tags.includes('编造词xyz'))
    assert.equal(doc.segments10.length, 10)
    assert.equal(doc.segments10[0].startCue, 0)
    assert.equal(doc.segments10[9].endCue, sourceCues.size)
    for (let i = 1; i < 10; i += 1) assert.equal(doc.segments10[i].startCue, doc.segments10[i - 1].endCue)
    assert.deepEqual(doc.blockers, [])
    // 只读铁律 + 轮尾沉淀候选存在。
    assert.equal(sha256(r2.outPath), r2Hash)
    assert.equal(sha256(SOURCE), sourceHash)
    const memPath = path.join(temp, 'lineage', lineageId, 'memory.jsonl')
    const records = fs.readFileSync(memPath, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
    const cand = records.filter((r) => r.key.endsWith(':kb-candidates')).pop()
    assert.ok(cand?.payload?.candidates?.length >= 1, '轮尾应产学习候选')

    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
  } finally {
    host.child.kill()
    await stub.close().catch(() => undefined)
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})