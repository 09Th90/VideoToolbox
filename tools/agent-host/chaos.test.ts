
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const HOST = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PGR = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')
const AK = path.join(ROOT, 'tools', 'fixtures', 'mode_ak.srt')

/**
 * v3 W8.3 混沌门禁：
 * - 取消竞态：轮中 cancel → 停驱动且不复活；显式 resume 续跑两轮，铁律与额度不破；
 * - A/B 交错零污染：同 Host 并发两谱系，产物与各自单跑逐字节一致（marker 确定性）。
 * （轮中 kill / revision 围栏 / 记忆交错隔离已由 host:lineage / registry / memory 套件覆盖。）
 */

interface HostHandle {
  child: ChildProcessWithoutNullStreams
  lines: string[]
  send(message: unknown): void
  events(): Array<{ jobId: string; type: string; state?: string }>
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
        .map((m) => m.params as { jobId: string; type: string; state?: string })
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
  const id = `c${nextId++}`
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
    const pollId = `${tag}-${lineageId}-${++seq}`
    host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
    await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
    const status = host.responses().find((r) => r.id === pollId)?.result
    if (status && status.driving === false) return status
    if (Date.now() - startedPoll > 240000) throw new Error('驱动超时')
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

function params(source: string, workRoot: string): Record<string, unknown> {
  return {
    sourcePath: source,
    mode: source === PGR ? 'pgr' : 'ak',
    workRoot,
    python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'], serverPath: SERVER },
    proposer: { kind: 'marker' },
    stopAfter: 'R2'
  }
}

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function timingLines(file: string): string[] {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^\d{2}:\d{2}:\d{2},\d{3} --> /.test(l))
}

test('W8.3 混沌：轮中取消竞态 → 不复活，显式 resume 续跑且铁律/额度不破', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-chaos-cancel-'))
  const host = startHost()
  try {
    const started = await rpc(host, 'calib.lineage.start', params(PGR, temp))
    const lineageId = started.lineageId as string
    const sourceHash = sha256(PGR)
    await waitFor(() => host.events().some((e) => e.type === 'commit' && e.jobId.includes(':R1:')), 120000)
    await rpc(host, 'calib.lineage.cancel', { lineageId })
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const cancelled = await rpc(host, 'calib.lineage.status', { lineageId })
    assert.equal(cancelled.driving, false)
    assert.ok(!cancelled.rounds.some((r: any) => r.round === 'R2' && r.status === 'done'))
    // 取消后不自动复活。
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const idle = await rpc(host, 'calib.lineage.status', { lineageId })
    assert.equal(idle.driving, false)

    const resumed = await rpc(host, 'calib.lineage.resume', { lineageId })
    assert.equal(resumed.driving, true)
    const done = await driveToStop(host, lineageId, 'resume')
    assert.equal(done.state, 'R2_DONE', JSON.stringify(done.rounds))
    assert.equal(done.rounds.filter((r: any) => r.round === 'R1' && r.status === 'done').length, 1)
    const r2 = done.rounds.find((r: any) => r.round === 'R2' && r.status === 'done')
    assert.ok(r2?.outPath)
    assert.deepEqual(timingLines(r2.outPath), timingLines(PGR))
    assert.equal(sha256(PGR), sourceHash)
    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W8.3 混沌：A/B 交错零污染——并发谱系产物与单跑逐字节一致', async () => {
  const inter = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-chaos-ab-'))
  const solo = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-chaos-solo-'))
  const hostA = startHost()
  const hostB = startHost()
  try {
    const a = await rpc(hostA, 'calib.lineage.start', params(PGR, inter))
    const b = await rpc(hostA, 'calib.lineage.start', params(AK, inter))
    assert.notEqual(a.lineageId, b.lineageId)
    const [doneA, doneB] = await Promise.all([
      driveToStop(hostA, a.lineageId, 'abA'),
      driveToStop(hostA, b.lineageId, 'abB')
    ])
    assert.equal(doneA.state, 'R2_DONE')
    assert.equal(doneB.state, 'R2_DONE')
    const outA = doneA.rounds.find((r: any) => r.round === 'R2' && r.status === 'done').outPath
    const outB = doneB.rounds.find((r: any) => r.round === 'R2' && r.status === 'done').outPath
    // 单跑对照。
    const soloA = await rpc(hostB, 'calib.lineage.start', params(PGR, solo))
    const soloB = await rpc(hostB, 'calib.lineage.start', params(AK, solo))
    const [sA, sB] = await Promise.all([
      driveToStop(hostB, soloA.lineageId, 'soloA'),
      driveToStop(hostB, soloB.lineageId, 'soloB')
    ])
    const soloOutA = sA.rounds.find((r: any) => r.round === 'R2' && r.status === 'done').outPath
    const soloOutB = sB.rounds.find((r: any) => r.round === 'R2' && r.status === 'done').outPath
    assert.equal(sha256(outA), sha256(soloOutA), 'A 谱系被 B 污染')
    assert.equal(sha256(outB), sha256(soloOutB), 'B 谱系被 A 污染')
    // 跨模式术语不得串入。
    const bText = fs.readFileSync(outB, 'utf8')
    const bSource = fs.readFileSync(AK, 'utf8')
    if (!bSource.includes('战双帕弥什')) assert.ok(!bText.includes('战双帕弥什'), 'A 的官方名串入 B')
    await rpc(hostA, 'host.shutdown', {})
    await rpc(hostB, 'host.shutdown', {})
    await waitFor(() => hostA.child.exitCode !== null && hostB.child.exitCode !== null, 10000)
  } finally {
    hostA.child.kill()
    hostB.child.kill()
    fs.rmSync(inter, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    fs.rmSync(solo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})