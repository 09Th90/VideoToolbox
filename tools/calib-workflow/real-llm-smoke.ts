// @version 4.22.5

import fs from 'node:fs'
import path from 'node:path'
import {
  CalibWorkflow,
  StdioCalibToolPort,
  type WorkflowEvent
} from '../../packages/calib-workflow/src/index'
import { createCalibProposer, resolveCalibLlmSettings } from '../../apps/desktop/src/main/services/calib-llm'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

async function main(): Promise<void> {
  const config = resolveCalibLlmSettings({
    env: process.env,
    pythonExe: PYTHON,
    pythonArgsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'],
    serverPath: SERVER
  })
  console.log(JSON.stringify({
    event: 'llm.config',
    source: config.dataDir || 'env',
    style: config.style,
    maxTokens: config.maxTokens,
    timeoutMs: config.timeoutMs
  }))
  const workDir = path.join(ROOT, 'docs', 'gates', 'p8-evidence-calib-merge', `real-api-${Date.now()}`)
  fs.mkdirSync(workDir, { recursive: true })
  const events: WorkflowEvent[] = []
  const workflow = new CalibWorkflow({
    sourcePath: SOURCE,
    mode: 'bi',
    workDir,
    maxCues: 40,
    maxChars: 6000,
    proposer: createCalibProposer({
      env: process.env,
      pythonExe: PYTHON,
      pythonArgsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'],
      serverPath: SERVER
    }),
    createPort: () =>
      new StdioCalibToolPort({
        command: PYTHON,
        args: ARGS,
        cwd: ROOT,
        timeoutMs: 60000
      }),
    onEvent: (event) => {
      events.push(event)
      if (event.type === 'state.entered') process.stdout.write(`[state] ${event.state}\n`)
      if (event.type === 'step.finished' && event.state === 'PROPOSE') {
        const data = event.data as { changes?: unknown[]; round?: number }
        process.stdout.write(`[propose] chunk=${event.chunkId} round=${data.round} changes=${data.changes?.length ?? 0}\n`)
      }
      if (event.type === 'step.finished' && event.state === 'VALIDATE') {
        const data = event.data as { ok?: boolean; errors?: string[] }
        process.stdout.write(`[validate] chunk=${event.chunkId} ok=${data.ok} errors=${(data.errors ?? []).join(' | ')}\n`)
      }
    }
  })
  const report = await workflow.run()
  console.log(JSON.stringify({
    event: 'report',
    workDir,
    outputPath: report.outputPath,
    cueCount: report.cueCount,
    chunkCount: report.chunkCount,
    committedChunks: report.committedChunks,
    changedCues: report.changedCues,
    verify: report.verify,
    invariants: report.invariants,
    durationMs: report.durationMs,
    eventCount: events.length
  }, null, 2))
  if (!report.verify.ok || report.changedCues <= 0) process.exitCode = 1
}

main().catch((error) => {
  console.error('REAL_API_SMOKE_FAILED:', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
