// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibWorkflow,
  NoopProposer,
  StdioCalibToolPort,
  type CalibToolPort,
  type WorkflowEvent
} from '../../packages/calib-workflow/src/index'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

function stamp(seconds: number): string {
  const hh = String(Math.floor(seconds / 3600)).padStart(2, '0')
  const mm = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')
  const ss = String(seconds % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss},000`
}

function makeSrt(count: number, file: string): void {
  const blocks = []
  for (let index = 1; index <= count; index += 1) {
    blocks.push(`${index}\n${stamp(index * 2)} --> ${stamp(index * 2 + 1)}\n第 ${index} 行中文字幕\n`)
  }
  fs.writeFileSync(file, `${blocks.join('\n')}\n`, 'utf8')
}

function port(): CalibToolPort {
  return new StdioCalibToolPort({ command: PYTHON, args: ARGS, cwd: ROOT, timeoutMs: 60000 })
}

test('性能：1000 cue 全链路 < 30s，进程 RSS 峰值 < 500MB', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-perf-'))
  const source = path.join(temp, 'perf_1000.srt')
  makeSrt(1000, source)
  let peakRss = process.memoryUsage().rss
  const started = Date.now()
  try {
    const events: WorkflowEvent[] = []
    const workflow = new CalibWorkflow({
      runId: 'perf-1000',
      sourcePath: source,
      mode: 'perf',
      workDir: path.join(temp, 'work'),
      maxCues: 40,
      maxChars: 100000,
      proposer: new NoopProposer(),
      createPort: port,
      onEvent: (event) => {
        events.push(event)
        peakRss = Math.max(peakRss, process.memoryUsage().rss)
      }
    })
    const report = await workflow.run()
    const elapsed = Date.now() - started
    assert.equal(report.cueCount, 1000)
    assert.equal(report.chunkCount, 25)
    assert.equal(report.verify.ok, true)
    assert.equal(report.changedCues, 0)
    assert.ok(elapsed < 30000, `1000 cue 耗时 ${elapsed}ms`)
    const peakMb = peakRss / 1024 / 1024
    assert.ok(peakMb < 500, `RSS 峰值 ${peakMb.toFixed(1)}MB`)
    console.log(`[perf] cues=1000 chunks=${report.chunkCount} elapsed=${elapsed}ms peakRss=${peakMb.toFixed(1)}MB events=${events.length}`)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
