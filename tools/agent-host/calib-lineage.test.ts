
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const HOST = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')

/**
 * v3 W5 门禁：同谱系两轮端到端（Host 内轮次驱动器）。
 * - R1→R2 串行 settle；R2 起点 = r1_out，不回退 R1 已采纳文本；
 * - 额度：默认每轮一次，重复 start 不开新 run；
 * - Host kill → 重启标 interrupted，不自动复活；显式 lineage.resume 才续跑。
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

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function hasExited(child: ChildProcessWithoutNullStreams): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

function timingLines(file: string): string[] {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/.test(line))
}

/** 块解析：序号 → 文本行（不含序号/时间轴）。 */
function parseBlocks(text: string): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const block of text.replace(/^﻿/, '').split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter((line) => line.length > 0)
    if (lines.length < 2) continue
    map.set(lines[0], lines.slice(2))
  }
  return map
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

function lineageParams(workRoot: string): Record<string, unknown> {
  return {
    sourcePath: SOURCE,
    mode: 'pgr',
    workRoot,
    python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'], serverPath: SERVER },
    proposer: { kind: 'marker' },
    // W5 门禁只验两轮；SUMMARY 由 W7 门禁覆盖（缺省 stopAfter 已改 SUMMARY）。
    stopAfter: 'R2'
  }
}

test('W5 Host：同谱系 R1→R2 端到端，R2 不回退 R1，额度每轮一次', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-lineage-'))
  const host = startHost()
  try {
    const sourceHash = sha256(SOURCE)
    const started = await rpc(host, 'calib.lineage.start', lineageParams(temp))
    const lineageId = started.lineageId as string
    assert.ok(lineageId)
    assert.equal(started.driving, true)

    // 轮询直到驱动器停（R2 settle 后 stopAfter=R2）。
    const startedPoll = Date.now()
    let status: any
    let pollSeq = 0
    for (;;) {
      const pollId = `poll-${lineageId}-${++pollSeq}`
      host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
      await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
      status = host.responses().find((r) => r.id === pollId)?.result
      if (status && status.driving === false) break
      if (Date.now() - startedPoll > 240000) throw new Error('两轮驱动超时')
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    assert.equal(status.state, 'R2_DONE')
    const r1 = status.rounds.find((r: any) => r.round === 'R1' && r.status === 'done')
    const r2 = status.rounds.find((r: any) => r.round === 'R2' && r.status === 'done')
    assert.ok(r1?.outPath, JSON.stringify(status.rounds))
    assert.ok(r2?.outPath)
    assert.equal(r1.presetVersion, '1.3.1')
    assert.equal(r2.presetVersion, '1.3.1')

    // R1 真实接地改动；R2 不得回退 R1 已采纳文本（R2 可在 R1 未改的 cue 上继续精校）。
    const r1Text = fs.readFileSync(r1.outPath, 'utf8')
    assert.ok(r1Text.includes('终结技') || r1Text.includes('战双帕弥什'))
    const sourceCues = parseBlocks(fs.readFileSync(SOURCE, 'utf8'))
    const r1Cues = parseBlocks(r1Text)
    const r2Cues = parseBlocks(fs.readFileSync(r2.outPath, 'utf8'))
    assert.equal(r1Cues.size, sourceCues.size)
    assert.equal(r2Cues.size, sourceCues.size)
    let adopted = 0
    for (const [num, sourceLines] of sourceCues) {
      const a = r1Cues.get(num)
      const b = r2Cues.get(num)
      assert.ok(a && b)
      if (a.join('\n') !== sourceLines.join('\n')) {
        adopted += 1
        assert.deepEqual(b, a, `cue ${num} 的 R1 已采纳文本被 R2 回退`)
      }
    }
    assert.ok(adopted > 0)
    assert.deepEqual(timingLines(r2.outPath), timingLines(SOURCE))
    assert.equal(sha256(SOURCE), sourceHash)

    // 额度：重复 start 同谱系不开新 R1/R2 run（SUMMARY 已接 W7，重复 start 会合法推进总结）。
    const again = await rpc(host, 'calib.lineage.start', lineageParams(temp))
    assert.equal(again.lineageId, lineageId)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const quotaId = `quota-${lineageId}`
    host.send({ id: quotaId, method: 'calib.lineage.status', params: { lineageId } })
    await waitFor(() => host.responses().some((r) => r.id === quotaId), 30000)
    const after = host.responses().find((r) => r.id === quotaId)?.result
    assert.equal(after.rounds.filter((r: any) => r.status === 'done' && r.round === 'R1').length, 1)
    assert.equal(after.rounds.filter((r: any) => r.status === 'done' && r.round === 'R2').length, 1)

    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
    assert.equal(host.child.exitCode, 0)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 Host：一校产物当输入 → 直接进二校，不从 R1 重跑', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-lineage-adopt-'))
  const host = startHost()
  try {
    // 造一份「原始源 + 一校产物」：产物必须在原始源同一目录、按 <根名>.calib.srt 命名。
    const root = path.join(temp, 'ep01.srt')
    fs.copyFileSync(SOURCE, root)
    const artifact = path.join(temp, 'ep01.calib.srt')
    // 内容不需要与源不同：本用例只验「入口轮次」，二校的文本质量由别的门禁覆盖。
    fs.copyFileSync(SOURCE, artifact)
    const rootHash = sha256(root)

    const started = await rpc(host, 'calib.lineage.start', {
      ...lineageParams(path.join(temp, 'work')),
      sourcePath: artifact,
      stopAfter: 'R2'
    })
    assert.equal(started.driving, true)
    const lineageId = started.lineageId as string
    const adopted = started.rounds.find((round: any) => round.round === 'R1')
    assert.equal(adopted?.status, 'done', '一校产物应登记为该谱系的 R1 产物，而不是开新区跑一校')
    assert.equal(path.resolve(String(adopted?.outPath)), path.resolve(artifact))

    const startedPoll = Date.now()
    let status: any
    let pollSeq = 0
    for (;;) {
      const pollId = `poll-${lineageId}-${++pollSeq}`
      host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
      await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
      status = host.responses().find((r) => r.id === pollId)?.result
      if (status && status.driving === false) break
      if (Date.now() - startedPoll > 120000) throw new Error('二校驱动超时')
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    assert.equal(status.state, 'R2_DONE', JSON.stringify(status.rounds))
    const r2 = status.rounds.find((r: any) => r.round === 'R2' && r.status === 'done')
    assert.ok(r2?.outPath)
    assert.deepEqual(timingLines(r2.outPath), timingLines(artifact))
    assert.equal(sha256(root), rootHash, '原始源不得被改写')

    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 Host：工作目录的一校产物 + rootPath 原始源 → 建立谱系并直接进二校', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-lineage-rootpath-'))
  const host = startHost()
  try {
    // 模拟流水线布局：原始源在原片目录，一校产物单独放在作业工作目录。
    const originDir = path.join(temp, 'origin')
    const workDir = path.join(temp, 'job-work')
    fs.mkdirSync(originDir, { recursive: true })
    fs.mkdirSync(workDir, { recursive: true })
    const root = path.join(originDir, 'ep01.zh.srt')
    fs.copyFileSync(SOURCE, root)
    const artifact = path.join(workDir, 'ep01.zh.calib.srt')
    fs.copyFileSync(SOURCE, artifact)
    const rootHash = sha256(root)

    const started = await rpc(host, 'calib.lineage.start', {
      ...lineageParams(path.join(temp, 'workroot')),
      sourcePath: artifact,
      rootPath: root,
      stopAfter: 'R2'
    })
    const lineageId = started.lineageId as string
    assert.ok(lineageId)
    const adopted = started.rounds.find((round: any) => round.round === 'R1')
    assert.equal(adopted?.status, 'done', '一校产物应登记为 R1 产物')
    assert.equal(path.resolve(String(adopted?.outPath)), path.resolve(artifact))

    const startedPoll = Date.now()
    let status: any
    let pollSeq = 0
    for (;;) {
      const pollId = `poll-${lineageId}-${++pollSeq}`
      host.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
      await waitFor(() => host.responses().some((r) => r.id === pollId), 30000)
      status = host.responses().find((r) => r.id === pollId)?.result
      if (status && status.driving === false) break
      if (Date.now() - startedPoll > 120000) throw new Error('二校驱动超时')
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    assert.equal(status.state, 'R2_DONE', JSON.stringify(status.rounds))
    const r2 = status.rounds.find((r: any) => r.round === 'R2' && r.status === 'done')
    assert.ok(r2?.outPath)
    assert.deepEqual(timingLines(r2.outPath), timingLines(artifact))
    assert.equal(sha256(root), rootHash, '原始源不得被改写')

    await rpc(host, 'host.shutdown', {})
    await waitFor(() => host.child.exitCode !== null, 10000)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 Host：kill 后 interrupted 不自动复活，显式 resume 续跑两轮', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-lineage-kill-'))
  let hostA = startHost()
  let hostB = startHost()
  try {
    const started = await rpc(hostA, 'calib.lineage.start', lineageParams(temp))
    const lineageId = started.lineageId as string
    // 第一个 R1 commit 后 kill（失败/停驱动则快返带快照）。
    await waitFor(
      () =>
        hostA.events().some(
          (e) =>
            (e.type === 'commit' && e.jobId.includes(':R1:')) ||
            e.type === 'job.failed' ||
            (e.type === 'stage' && e.state === 'drive/stopped')
        ),
      120000
    )
    const early = hostA.events().find((e) => e.type === 'job.failed' || (e.type === 'stage' && e.state === 'drive/stopped'))
    assert.equal(early, undefined, `R1 未产出 commit 即停：${JSON.stringify(early?.data ?? hostA.events().slice(-6))}`)
    hostA.child.kill()
    await waitFor(() => hasExited(hostA.child), 10000)

    // 新 Host 同 workRoot：在途轮标 interrupted；start 不自动复活。
    const restarted = await rpc(hostB, 'calib.lineage.start', lineageParams(temp))
    assert.equal(restarted.lineageId, lineageId)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const interruptedId = `interrupted-${lineageId}`
    hostB.send({ id: interruptedId, method: 'calib.lineage.status', params: { lineageId } })
    await waitFor(() => hostB.responses().some((r) => r.id === interruptedId), 30000)
    const interrupted = hostB.responses().find((r) => r.id === interruptedId)?.result
    assert.equal(interrupted.driving, false)
    assert.equal(interrupted.recoverable.length, 1)
    assert.equal(interrupted.recoverable[0].round, 'R1')
    assert.equal(interrupted.recoverable[0].status, 'interrupted')
    assert.ok(!interrupted.rounds.some((r: any) => r.status === 'done'))

    // 显式「继续上次」。
    const resumed = await rpc(hostB, 'calib.lineage.resume', { lineageId })
    assert.equal(resumed.driving, true)
    const startedPoll = Date.now()
    let status: any
    let pollSeq = 0
    for (;;) {
      const pollId = `poll-${lineageId}-${++pollSeq}`
      hostB.send({ id: pollId, method: 'calib.lineage.status', params: { lineageId } })
      await waitFor(() => hostB.responses().some((r) => r.id === pollId), 30000)
      status = hostB.responses().find((r) => r.id === pollId)?.result
      if (status && status.driving === false) break
      if (Date.now() - startedPoll > 240000) throw new Error('恢复驱动超时')
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    assert.equal(status.state, 'R2_DONE', JSON.stringify(status.rounds))
    const r1 = status.rounds.find((r: any) => r.round === 'R1' && r.status === 'done')
    const r2 = status.rounds.find((r: any) => r.round === 'R2' && r.status === 'done')
    assert.ok(r1?.outPath && r2?.outPath)
    const sourceCues = parseBlocks(fs.readFileSync(SOURCE, 'utf8'))
    const r1Cues = parseBlocks(fs.readFileSync(r1.outPath, 'utf8'))
    const r2Cues = parseBlocks(fs.readFileSync(r2.outPath, 'utf8'))
    for (const [num, sourceLines] of sourceCues) {
      const a = r1Cues.get(num)
      const b = r2Cues.get(num)
      if (a && b && a.join('\n') !== sourceLines.join('\n')) {
        assert.deepEqual(b, a, `cue ${num} 的 R1 已采纳文本被 R2 回退`)
      }
    }
    assert.deepEqual(timingLines(r2.outPath), timingLines(SOURCE))
  } finally {
    for (const host of [hostA, hostB]) {
      if (host.child.pid && process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(host.child.pid), '/T', '/F'], { stdio: 'ignore' })
      } else {
        host.child.kill()
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})