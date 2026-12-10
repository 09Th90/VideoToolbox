// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibWorkflow,
  MarkerProposer,
  StdioCalibToolPort,
  type CalibProposer,
  type CalibToolPort,
  type ProposeInput,
  type ProposedChange
} from '../../packages/calib-workflow/src/index'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const FIXTURES = path.join(ROOT, 'tools', 'fixtures')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

function port(): CalibToolPort {
  return new StdioCalibToolPort({ command: PYTHON, args: ARGS, cwd: ROOT, timeoutMs: 60000 })
}

function workflow(workDir: string, proposer: CalibProposer, createProposer: () => CalibProposer, concurrency: number) {
  return new CalibWorkflow({
    sourcePath: path.join(FIXTURES, 'fixture_bi.srt'),
    mode: 'windowed-prefetch',
    workDir,
    maxCues: 25,
    maxChars: 3000,
    proposer,
    createProposer,
    chunkConcurrency: concurrency,
    prefetchWindow: 4,
    createPort: port
  })
}

test('窗口化并发的输出与串行逐字一致', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-windowed-'))
  try {
    const sequential = await workflow(
      path.join(temp, 'sequential'),
      new MarkerProposer(),
      () => new MarkerProposer(),
      1
    ).run()
    const concurrent = await workflow(
      path.join(temp, 'concurrent'),
      new MarkerProposer(),
      () => new MarkerProposer(),
      2
    ).run()

    assert.equal(sequential.verify.ok, true, sequential.verify.errors.join('；'))
    assert.equal(concurrent.verify.ok, true, concurrent.verify.errors.join('；'))
    assert.equal(concurrent.outputSha256, sequential.outputSha256)
    assert.equal(concurrent.committedChunks, sequential.committedChunks)
    assert.equal(concurrent.concurrency?.chunkConcurrency, 2)
    assert.ok((concurrent.concurrency?.prefetchHits ?? 0) > 0, '应当有块命中预取')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('窗口预取不会超过配置的并发上限', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-windowed-cap-'))
  let active = 0
  let maxActive = 0
  class SlowMarkerProposer extends MarkerProposer {
    async propose(input: ProposeInput): Promise<ProposedChange[]> {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 40))
      try {
        return await super.propose(input)
      } finally {
        active -= 1
      }
    }
  }
  try {
    const report = await workflow(
      path.join(temp, 'capped'),
      new SlowMarkerProposer(),
      () => new SlowMarkerProposer(),
      2
    ).run()
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(maxActive, 2)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('预取失败会回退串行 propose，不丢块', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-windowed-fallback-'))
  let primaryCalls = 0
  class FlakyOnceProposer extends MarkerProposer {
    async propose(input: ProposeInput): Promise<ProposedChange[]> {
      primaryCalls += 1
      if (primaryCalls === 1) throw new Error('TEST：模拟预取失败')
      return super.propose(input)
    }
  }
  try {
    const report = await workflow(
      path.join(temp, 'fallback'),
      new FlakyOnceProposer(),
      () => new MarkerProposer(),
      2
    ).run()
    assert.equal(report.verify.ok, true, report.verify.errors.join('；'))
    assert.equal(report.skippedChunks?.length ?? 0, 0)
    assert.ok((report.concurrency?.prefetchFallbacks ?? 0) >= 1)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
