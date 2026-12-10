// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibWorkflow,
  IllegalTransitionError,
  MarkerProposer,
  StdioCalibToolPort,
  WorkflowStateMachine,
  type CalibToolPort
} from '../../packages/calib-workflow/src/index'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const FIXTURES = path.join(ROOT, 'tools', 'fixtures')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

function port(): CalibToolPort {
  return new StdioCalibToolPort({ command: PYTHON, args: ARGS, cwd: ROOT, timeoutMs: 30000 })
}

function workflow(source: string, workDir: string, runId?: string) {
  return new CalibWorkflow({
    runId,
    sourcePath: path.join(FIXTURES, source),
    mode: 'workflow-g4',
    workDir,
    maxCues: 25,
    maxChars: 3000,
    proposer: new MarkerProposer(),
    createPort: port
  })
}

test('状态机：合法链路通过，非法迁移拒绝', () => {
  const machine = new WorkflowStateMachine()
  for (const state of ['PLAN', 'PREPARE', 'PROPOSE', 'VALIDATE', 'COMMIT', 'MERGE', 'VERIFY', 'REPORT', 'DONE'] as const) {
    machine.enter(state)
  }
  assert.equal(machine.state, 'DONE')
  assert.throws(() => new WorkflowStateMachine().enter('COMMIT'), IllegalTransitionError)
  assert.throws(() => new WorkflowStateMachine('VALIDATE').enter('REPORT'), IllegalTransitionError)
})

test('端到端 3 个黄金片源：状态完整、不变量 100%、输出 hash 可复核', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g4-e2e-'))
  try {
    for (const source of ['fixture_bi.srt', 'mode_pgr.srt', 'mode_zho.srt']) {
      const workDir = path.join(temp, source.replace(/\.srt$/, ''))
      const report = await workflow(source, workDir).run()
      assert.equal(report.verify.ok, true, `${source}: ${report.verify.errors.join('；')}`)
      assert.deepEqual(report.invariants, {
        cueCountPreserved: true,
        timelinePreserved: true,
        englishLinesUnchanged: true
      })
      assert.ok(fs.existsSync(report.outputPath))
      assert.match(report.outputSha256, /^[a-f0-9]{64}$/)
      assert.ok(report.changedCues > 0, `${source} 应至少提交一处 Mock 改动`)

      const events = fs.readFileSync(path.join(workDir, 'run.events.jsonl'), 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line))
      const states = events.filter((event) => event.type === 'state.entered').map((event) => event.state)
      for (const state of ['OPEN', 'PLAN', 'PREPARE', 'PROPOSE', 'VALIDATE', 'COMMIT', 'MERGE', 'VERIFY', 'REPORT', 'DONE']) {
        assert.ok(states.includes(state), `${source} 缺少状态 ${state}`)
      }
      assert.equal(events.at(-1)?.type, 'run.finished')
      assert.ok(fs.existsSync(path.join(workDir, 'workflow-report.json')))
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('硬杀后恢复：从最后 commit 检查点续跑，输出 hash 与不中断一致', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g4-resume-'))
  try {
    const source = 'mode_pgr.srt'
    const uninterruptedDir = path.join(temp, 'uninterrupted')
    const baseline = await workflow(source, uninterruptedDir).run()

    const killDir = path.join(temp, 'killed')
    const runId = 'resume-run-001'
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(ROOT, 'tools', 'calib-workflow', 'kill-harness.ts'),
        path.join(FIXTURES, source),
        killDir,
        runId,
        '2'
      ],
      { cwd: ROOT, stdio: 'ignore', windowsHide: true }
    )
    const exitCode = await new Promise<number>((resolve) => child.on('exit', (code) => resolve(code ?? -1)))
    assert.equal(exitCode, 137)
    assert.ok(fs.existsSync(path.join(killDir, 'run.events.jsonl')))

    const resumed = await workflow(source, killDir, runId).run()
    assert.equal(resumed.resumed, true)
    assert.equal(resumed.replayedCommits, 2)
    assert.equal(resumed.outputSha256, baseline.outputSha256)
    assert.equal(resumed.cueCount, baseline.cueCount)
    assert.equal(resumed.verify.ok, true)
    assert.equal(resumed.invariants.englishLinesUnchanged, true)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('串行/并发结果一致：每个 run 独立 MCP 进程、输出 hash 相同', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g4-concurrency-'))
  try {
    const sources = ['fixture_bi.srt', 'mode_pgr.srt', 'mode_zho.srt']
    const serial: string[] = []
    for (const source of sources) {
      serial.push((await workflow(source, path.join(temp, 'serial', source)).run()).outputSha256)
    }
    const parallel = await Promise.all(
      sources.map((source) => workflow(source, path.join(temp, 'parallel', source)).run())
    )
    assert.deepEqual(
      parallel.map((report) => report.outputSha256),
      serial
    )
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('单块提议失败降级跳过：其余块照常提交，输出产出且报告点名跳过块', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g4-skip-'))
  try {
    const workDir = path.join(temp, 'skip')
    const marker = new MarkerProposer()
    const flaky = {
      async propose(input: Parameters<typeof marker.propose>[0]) {
        if (input.chunk.chunkId === 'chunk-002') throw new Error('模拟子代理超过最大轮次')
        return marker.propose(input)
      }
    }
    const report = await new CalibWorkflow({
      sourcePath: path.join(FIXTURES, 'fixture_bi.srt'),
      mode: 'workflow-g4',
      workDir,
      maxCues: 25,
      maxChars: 3000,
      proposer: flaky,
      createPort: port
    }).run()

    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.skippedChunks?.length, 1)
    assert.equal(report.skippedChunks?.[0]?.chunkId, 'chunk-002')
    assert.equal(report.committedChunks, report.chunkCount - 1)
    assert.ok(fs.existsSync(report.outputPath))
    // 正式产物通过校验后，滚动快照应当已被清掉。
    assert.equal(fs.existsSync(report.outputPath.replace(/\.srt$/, '.partial.srt')), false)
    const events = fs.readFileSync(path.join(workDir, 'run.events.jsonl'), 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line))
    assert.ok(events.some((event) => event.type === 'chunk.skipped' && event.chunkId === 'chunk-002'))
    assert.equal(events.at(-1)?.type, 'run.finished')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('最后一块提议失败也能收尾：跳过末块仍产出完整 SRT', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g4-skip-last-'))
  try {
    const marker = new MarkerProposer()
    const flaky = {
      async propose(input: Parameters<typeof marker.propose>[0]) {
        // fixture 142 个有效 cue / maxCues 25 → 6 块，chunk-006 即末块。
        if (input.chunk.chunkId === 'chunk-006') throw new Error('模拟末块失败')
        return marker.propose(input)
      }
    }
    const report = await new CalibWorkflow({
      sourcePath: path.join(FIXTURES, 'fixture_bi.srt'),
      mode: 'workflow-g4',
      workDir: path.join(temp, 'skip-last'),
      maxCues: 25,
      maxChars: 3000,
      proposer: flaky,
      createPort: port
    }).run()

    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.skippedChunks?.length, 1)
    assert.equal(report.skippedChunks?.[0]?.chunkId, 'chunk-006')
    assert.ok(fs.existsSync(report.outputPath))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('校验连续被引擎拒绝也降级跳过：不整单失败，其余块照常提交', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g4-validate-skip-'))
  try {
    const base = port()
    const rejecting: CalibToolPort = {
      start: () => base.start(),
      close: () => base.close(),
      async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
        if (name === 'calib_validate_change' && args.chunkId === 'chunk-002') {
          return { ok: false, errors: ['TEST：模拟权威引擎连续拒绝'] } as T
        }
        return base.callTool<T>(name, args)
      }
    }
    const report = await new CalibWorkflow({
      sourcePath: path.join(FIXTURES, 'fixture_bi.srt'),
      mode: 'workflow-g4',
      workDir: path.join(temp, 'validate-skip'),
      maxCues: 25,
      maxChars: 3000,
      proposer: new MarkerProposer(),
      createPort: () => rejecting
    }).run()

    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.skippedChunks?.length, 1)
    assert.equal(report.skippedChunks?.[0]?.chunkId, 'chunk-002')
    assert.match(report.skippedChunks?.[0]?.reason ?? '', /连续 3 轮校验未通过/)
    assert.equal(report.committedChunks, report.chunkCount - 1)
    assert.ok(fs.existsSync(report.outputPath))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
