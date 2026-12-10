// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentEventBridge } from '../../apps/desktop/src/main/services/agent-event-bridge'
import { CalibJobService } from '../../apps/desktop/src/main/services/calib-job'
import { AgentRpcClient } from '../../apps/desktop/src/main/agent/rpc-client'
import type { CalibHostClient } from '../../apps/desktop/src/main/services/calib-host-client'
import type { CalibHostStartParams } from '@vt/shared'
import type { CalibAgentEvent, CalibJobStatus } from '../../apps/desktop/src/shared/types'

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
    // 产物落在源字幕同目录（作业目录只放中间件）；以状态里的落点为准。
    assert.ok(fs.existsSync(done.outputPath as string))
    const seqs = events.map((event) => event.seq)
    assert.deepEqual(seqs, Array.from({ length: seqs.length }, (_, index) => index + 1))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('CalibJobService：start 接受用户输出路径并写入状态/报告', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g6-out-'))
  try {
    const jobs = service(temp)
    const outPath = path.join(temp, 'custom', 'picked.calib.srt')
    const started = jobs.start({ sourcePath: SOURCE, mode: 'cockpit', outPath })
    assert.equal(started.outputPath, outPath)
    const done = await waitFor(() => {
      const status = jobs.status(started.jobId)
      return !Array.isArray(status) && status.state === 'done' ? status : undefined
    })
    assert.equal(done.outputPath, outPath)
    assert.ok(fs.existsSync(outPath))
    assert.equal((done.report as { outputPath?: string }).outputPath, outPath)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('二校：一校产物再丢进来 → 第 2 轮、从一校稿起步、产物 .calib2、一校稿不被覆盖', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g6-second-'))
  try {
    const source = path.join(temp, 'ep01.zh.srt')
    fs.copyFileSync(SOURCE, source)
    const jobs = service(path.join(temp, 'jobs'))

    const first = jobs.start({ sourcePath: source, mode: 'cockpit', workDir: path.join(temp, 'r1') })
    assert.equal(first.roundNo, 1)
    assert.match(first.outputPath ?? '', /ep01\.zh\.calib\.srt$/)
    const firstDone = await waitFor(() => {
      const status = jobs.status(first.jobId)
      return !Array.isArray(status) && status.state === 'done' ? status : undefined
    })
    const firstPath = firstDone.outputPath as string
    const firstHash = createHash('sha256').update(fs.readFileSync(firstPath)).digest('hex')

    // 二校同目录自动发现官方中文参考（文件名不带 .calib），并注入 R2。
    const official = path.join(temp, 'ep01.official.zh.srt')
    fs.copyFileSync(SOURCE, official)

    // 用户把一校产物当输入再跑一次：必须是二校，不是重复一校。
    const second = jobs.start({ sourcePath: firstPath, mode: 'cockpit', workDir: path.join(temp, 'r2') })
    assert.equal(second.roundNo, 2)
    assert.match(second.outputPath ?? '', /ep01\.zh\.calib2\.srt$/, '不得再叠出 .calib.calib')
    const secondDone = await waitFor(() => {
      const status = jobs.status(second.jobId)
      return !Array.isArray(status) && status.state === 'done' ? status : undefined
    })

    assert.equal(
      createHash('sha256').update(fs.readFileSync(firstPath)).digest('hex'),
      firstHash,
      '二校不得改写一校稿'
    )
    assert.ok(fs.existsSync(secondDone.outputPath as string))
    const firstReport = firstDone.report as { cueCount: number }
    const secondReport = secondDone.report as { cueCount: number; sourcePath: string; official?: { total: number; matched: number } }
    assert.equal(secondReport.cueCount, firstReport.cueCount)
    assert.equal(secondReport.sourcePath, firstPath)
    assert.ok(secondReport.official && secondReport.official.total > 0, '二校应读取官方中文参考')
    assert.ok(secondReport.official && secondReport.official.matched > 0, '官方中文参考应对齐到源 cue')

    // Python 会话确实按第 2 轮打开（round 一路带到了引擎侧）。
    const events = fs
      .readFileSync(path.join(temp, 'r2', 'run.events.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { type: string; state?: string; data?: { round?: number } })
    const opened = events.find((event) => event.type === 'step.finished' && event.state === 'OPEN')
    assert.equal(opened?.data?.round, 2)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Host 托管：默认落点仍传源字幕同目录，成品不落 calib-jobs', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g6-host-out-'))
  try {
    const source = path.join(temp, 'ep04.zh.srt')
    fs.copyFileSync(SOURCE, source)
    let received: CalibHostStartParams | undefined
    const host = {
      start: async (params: CalibHostStartParams): Promise<CalibJobStatus> => {
        received = params
        const at = Date.now()
        return {
          jobId: params.jobId as string,
          state: 'done',
          stage: 'DONE',
          sourcePath: params.sourcePath,
          mode: params.mode,
          runId: params.runId as string,
          workDir: params.workDir as string,
          outputPath: params.outPath as string,
          startedAt: at,
          updatedAt: at,
          chunks: 1,
          commits: 1
        }
      }
    } as unknown as CalibHostClient
    const jobs = new CalibJobService({ workRoot: path.join(temp, 'jobs'), serverPath: SERVER, host })
    const started = jobs.start({ sourcePath: source, mode: 'cockpit' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const beside = path.join(temp, 'ep04.zh.calib.srt')
    assert.equal(started.outputPath, beside)
    assert.equal(received?.outPath, beside, 'Host 必须收到源目录落点，而不是 undefined')
    assert.equal(path.dirname(received?.outPath as string), temp)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('字幕校准页走 CalibAgent，作业服务与页面不携带密钥', () => {
  const pane = fs.readFileSync(
    path.join(ROOT, 'apps/desktop/src/renderer/src/features/subtitle/components/CalibPane.tsx'),
    'utf8'
  )
  const hook = fs.readFileSync(
    path.join(ROOT, 'apps/desktop/src/renderer/src/features/subtitle/hooks/useSubtitleWorkspace.ts'),
    'utf8'
  )
  const job = fs.readFileSync(path.join(ROOT, 'apps/desktop/src/main/services/calib-job.ts'), 'utf8')
  for (const text of [pane, hook, job]) {
    assert.doesNotMatch(text, /api[_-]?key|authorization|bearer\s|sk-[a-z0-9]/i)
  }
  assert.match(hook, /window\.vt\?\.calibAgent/)
  assert.match(hook, /calibAgent/)
  assert.match(hook, /\.start\(/)
  assert.match(pane, /开始校准/)
  assert.match(pane, /取消/)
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
