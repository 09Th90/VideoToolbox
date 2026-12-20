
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
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')

/**
 * v3 W3 门禁：headless stdio 与 Electron 同链路（同一 Host 产物）。
 * - calib.start（marker）全链路跑通黄金语料，时间轴/序号零改动；
 * - Host 被 kill 后以同 runId/workDir 重启续跑，输出 hash 与不间断运行一致。
 */

interface HostHandle {
  child: ChildProcessWithoutNullStreams
  lines: string[]
  send(message: unknown): void
  events(): Array<{ jobId: string; type: string; data?: Record<string, unknown> }>
  responses(): Array<{ id: string; result?: unknown; error?: { message?: string } }>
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
        .filter((m) => m.id) as Array<{ id: string; result?: unknown; error?: { message?: string } }>
    }
  }
}

async function waitFor(fn: () => boolean, timeoutMs = 90000): Promise<void> {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待 Host 超时')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** 被 kill 的进程 exitCode 为 null、signalCode 非空；两种终止都算已退出。 */
function hasExited(child: ChildProcessWithoutNullStreams): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

function timingLines(file: string): string[] {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/.test(line))
}

function startParams(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    sourcePath: SOURCE,
    mode: 'cockpit',
    maxCues: 4,
    python: { exe: process.env.VT_PYTHON_EXE || 'py', argsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'], serverPath: SERVER },
    proposer: { kind: 'marker' },
    ...overrides
  }
}

test('headless stdio：calib.start marker 全链路 → done，时间轴/序号零改动', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-calib-host-'))
  const host = startHost()
  try {
    const sourceHash = sha256(SOURCE)
    const workDir = path.join(temp, 'run')
    host.send({
      id: 's1',
      method: 'calib.start',
      params: startParams({ jobId: 'j-full', runId: 'R-full', workDir, workRoot: temp })
    })
    await waitFor(() => host.responses().some((r) => r.id === 's1'))
    const started = host.responses().find((r) => r.id === 's1')
    assert.equal(started?.error, undefined, started?.error?.message)

    await waitFor(() => host.events().some((e) => e.jobId === 'j-full' && e.type === 'job.done'))
    const events = host.events().filter((e) => e.jobId === 'j-full')
    assert.ok(events.some((e) => e.type === 'commit'))
    assert.ok(events.filter((e) => e.type === 'stage').length >= 8)

    host.send({ id: 'q1', method: 'calib.status', params: { jobId: 'j-full' } })
    await waitFor(() => host.responses().some((r) => r.id === 'q1'))
    const status = host.responses().find((r) => r.id === 'q1')?.result as {
      state: string
      stage: string
      chunks: number
      commits: number
      outputPath: string
      report: { runId: string }
    }
    assert.equal(status.state, 'done')
    assert.equal(status.stage, 'DONE')
    assert.ok(status.chunks > 0)
    assert.equal(status.commits, status.chunks)
    assert.equal(status.report.runId, 'R-full')

    // 铁律：时间轴零改动；源文件不被触碰。
    assert.deepEqual(timingLines(status.outputPath), timingLines(SOURCE))
    assert.equal(sha256(SOURCE), sourceHash)
    // marker 确实落盘（确定性提议器证明 commit 链路真实生效）。
    assert.ok(fs.readFileSync(status.outputPath, 'utf8').includes('（校准）'))

    host.send({ id: 'bye', method: 'host.shutdown' })
    await waitFor(() => host.child.exitCode !== null, 10000)
    assert.equal(host.child.exitCode, 0)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('headless stdio：delegate 权威引擎全链路（term 规则接地）→ done，铁律零破坏', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-calib-delegate-'))
  const host = startHost()
  try {
    const sourceHash = sha256(SOURCE)
    const workDir = path.join(temp, 'run')
    host.send({
      id: 'd1',
      method: 'calib.start',
      params: startParams({
        jobId: 'j-delegate', runId: 'R-delegate', workDir, workRoot: temp,
        mode: 'pgr', engine: 'delegate', sessionStyle: 'term'
      })
    })
    await waitFor(() => host.responses().some((r) => r.id === 'd1'))
    const started = host.responses().find((r) => r.id === 'd1')
    assert.equal(started?.error, undefined, started?.error?.message)

    await waitFor(() => host.events().some((e) => e.jobId === 'j-delegate' && (e.type === 'job.done' || e.type === 'job.failed')))
    const failed = host.events().find((e) => e.jobId === 'j-delegate' && e.type === 'job.failed')
    assert.equal(failed, undefined, `delegate 作业失败：${JSON.stringify(failed?.data)}`)
    host.send({ id: 'd2', method: 'calib.status', params: { jobId: 'j-delegate' } })
    await waitFor(() => host.responses().some((r) => r.id === 'd2'))
    const status = host.responses().find((r) => r.id === 'd2')?.result as {
      state: string
      chunks: number
      commits: number
      outputPath: string
    }
    assert.equal(status.state, 'done')
    assert.ok(status.chunks > 0)
    assert.equal(status.commits, status.chunks)

    // 铁律：时间轴/序号零改动；源不被触碰；输出是真实规则替换而非 marker 后缀。
    assert.deepEqual(timingLines(status.outputPath), timingLines(SOURCE))
    assert.equal(sha256(SOURCE), sourceHash)
    const output = fs.readFileSync(status.outputPath, 'utf8')
    assert.ok(!output.includes('（校准）'))
    assert.notEqual(sha256(status.outputPath), sourceHash)
    assert.ok(output.includes('终结技') || output.includes('战双帕弥什'))

    host.send({ id: 'bye', method: 'host.shutdown' })
    await waitFor(() => host.child.exitCode !== null, 10000)
    assert.equal(host.child.exitCode, 0)
  } finally {
    host.child.kill()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Host kill → 同 runId/workDir 重启续跑，输出 hash 与不间断运行一致', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-calib-kill-'))
  let hostA = startHost()
  let hostB = startHost()
  try {
    // 对照组：不间断完整运行。
    const controlDir = path.join(temp, 'control')
    hostA.send({
      id: 'c2',
      method: 'calib.start',
      params: startParams({ jobId: 'j-control2', runId: 'R-control', workDir: controlDir, workRoot: temp })
    })
    await waitFor(() => hostA.events().some((e) => e.jobId === 'j-control2' && e.type === 'job.done'))
    hostA.send({ id: 'c3', method: 'calib.status', params: { jobId: 'j-control2' } })
    await waitFor(() => hostA.responses().some((r) => r.id === 'c3'))
    const controlStatus = hostA.responses().find((r) => r.id === 'c3')?.result as { outputPath: string }
    const controlHash = sha256(controlStatus.outputPath)

    // 实验组：第一个 commit 后 kill Host。
    const killDir = path.join(temp, 'kill')
    hostA.send({
      id: 'k1',
      method: 'calib.start',
      params: startParams({ jobId: 'j-kill', runId: 'R-kill', workDir: killDir, workRoot: temp })
    })
    await waitFor(() => hostA.events().some((e) => e.jobId === 'j-kill' && e.type === 'commit'))
    hostA.child.kill()
    await waitFor(() => hasExited(hostA.child), 10000)

    // 新 Host 以同 runId/workDir 续跑（事件日志重放已提交块）。
    hostB.send({
      id: 'r1',
      method: 'calib.start',
      params: startParams({ jobId: 'j-resume', runId: 'R-kill', workDir: killDir, workRoot: temp, resume: true })
    })
    await waitFor(() => hostB.events().some((e) => e.jobId === 'j-resume' && e.type === 'job.done'))
    hostB.send({ id: 'r2', method: 'calib.status', params: { jobId: 'j-resume' } })
    await waitFor(() => hostB.responses().some((r) => r.id === 'r2'))
    const resumed = hostB.responses().find((r) => r.id === 'r2')?.result as {
      state: string
      outputPath: string
      report: { runId: string; resumed: boolean; replayedCommits: number }
    }
    assert.equal(resumed.state, 'done')
    assert.equal(resumed.report.runId, 'R-kill')
    assert.equal(resumed.report.resumed, true)
    assert.ok(resumed.report.replayedCommits >= 1)
    assert.deepEqual(timingLines(resumed.outputPath), timingLines(SOURCE))
    assert.equal(sha256(resumed.outputPath), controlHash)
  } finally {
    hostA.child.kill()
    hostB.child.kill()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})