// @version 4.22.5

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  StdioCalibToolPort,
  type ChunkContext,
  type PlanChunk
} from '../../packages/calib-workflow/src/index'
import { createCalibProposer } from '../../apps/desktop/src/main/services/calib-llm'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

async function main(): Promise<void> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-real-probe-'))
  const port = new StdioCalibToolPort({ command: PYTHON, args: ARGS, cwd: ROOT, timeoutMs: 60000 })
  await port.start()
  try {
    const session = await port.callTool<{ sessionId: string; cueCount: number }>('calib_session_open', {
      sourcePath: SOURCE,
      mode: 'bi',
      workDir
    })
    const plan = await port.callTool<{ chunks: PlanChunk[]; count: number }>('calib_plan', {
      sessionId: session.sessionId,
      maxCues: 40,
      maxChars: 6000
    })
    const chunk = plan.chunks[0]
    const context = await port.callTool<ChunkContext>('calib_chunk_context', {
      sessionId: session.sessionId,
      chunkId: chunk.chunkId
    })
    const proposer = createCalibProposer({
      env: process.env,
      pythonExe: PYTHON,
      pythonArgsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'],
      serverPath: SERVER
    })
    const changes = await proposer.propose({
      mode: 'bi',
      chunk: context,
      round: 0,
      feedback: [],
      previousChanges: []
    })
    console.log(`chunk=${chunk.chunkId} cues=${context.cues.length} changes=${changes.length}`)
    for (const change of changes.slice(0, 5)) {
      const source = context.cues.find((cue) => cue.cueIndex === change.cueIndex)
      console.log('\n--- cue', change.cueIndex, '---')
      console.log('SOURCE:', JSON.stringify(source?.lines))
      console.log('CHANGE:', JSON.stringify(change.text.split('\n')))
    }
    const validation = await port.callTool<{ ok: boolean; errors: string[] }>('calib_validate_change', {
      sessionId: session.sessionId,
      chunkId: chunk.chunkId,
      validationToken: context.validationToken,
      changes
    })
    console.log('\nvalidation:', JSON.stringify(validation, null, 2))
  } finally {
    await port.close()
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('PROBE_FAILED:', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
