// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibMemoryStore,
  stableSubtitleId,
  type CalibReviewer
} from '../../packages/calib-memory/src/index'
import {
  CalibWorkflow,
  MarkerProposer,
  StdioCalibToolPort,
  type CalibToolPort
} from '../../packages/calib-workflow/src/index'
import type { CalibProposer, ProposeInput } from '../../packages/calib-workflow/src/proposer'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')

function port(): CalibToolPort {
  return new StdioCalibToolPort({ command: PYTHON, args: ARGS, cwd: ROOT, timeoutMs: 30000 })
}

class CaptureProposer implements CalibProposer {
  previousCounts: number[] = []
  async propose(input: ProposeInput) {
    this.previousCounts.push(input.previousChanges.length)
    return []
  }
}

test('工作流接入记忆：身份键全链路一致、reviewer 异常降级、parent_run 续接', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-g5-workflow-'))
  try {
    const store = new CalibMemoryStore()
    const brokenReviewer: CalibReviewer = {
      review: async () => {
        throw new Error('reviewer offline')
      }
    }
    const first = new CalibWorkflow({
      runId: 'mem-run-1',
      sourcePath: SOURCE,
      mode: 'workflow-g5',
      workDir: path.join(temp, 'run1'),
      maxCues: 25,
      maxChars: 3000,
      proposer: new MarkerProposer(),
      createPort: port,
      memoryStore: store,
      reviewer: brokenReviewer
    })
    const report1 = await first.run()
    assert.equal(report1.verify.ok, true)
    assert.equal(report1.runId, 'mem-run-1')
    assert.equal(report1.subtitleId, stableSubtitleId(report1.sourceSha256, 'workflow-g5'))
    assert.match(report1.runDigest, /^[a-f0-9]{64}$/)
    assert.equal(report1.reviews.length > 0, true)
    assert.equal(report1.reviews.every((review) => review.degraded), true)

    const events = fs
      .readFileSync(path.join(temp, 'run1', 'run.events.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    const starts = events.filter((event) => event.type === 'run.started')
    assert.equal(starts.length, 1)
    assert.equal(starts[0].data.subtitleId, report1.subtitleId)
    const commits = events.filter((event) => event.type === 'step.finished' && event.state === 'COMMIT')
    assert.ok(commits.length > 0)
    for (const commit of commits) {
      assert.equal(commit.data.subtitleId, report1.subtitleId)
      assert.equal(commit.data.runId, 'mem-run-1')
      assert.match(commit.chunkId, /^chunk-\d{3}$/)
      assert.match(commit.data.textHash, /^[a-f0-9]{64}$/)
    }

    const secondProposer = new CaptureProposer()
    const second = new CalibWorkflow({
      runId: 'mem-run-2',
      parentRunId: 'mem-run-1',
      sourcePath: SOURCE,
      mode: 'workflow-g5',
      workDir: path.join(temp, 'run2'),
      maxCues: 25,
      maxChars: 3000,
      proposer: secondProposer,
      createPort: port,
      memoryStore: store
    })
    const report2 = await second.run()
    assert.equal(report2.parentRunId, 'mem-run-1')
    assert.equal(report2.subtitleId, report1.subtitleId)
    assert.ok(secondProposer.previousCounts.every((count) => count > 0))
    assert.notEqual(report2.runDigest, report1.runDigest)
    assert.equal(report2.verify.ok, true)
    assert.equal(report2.changedCues, 0)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
