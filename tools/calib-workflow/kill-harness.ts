// @version 4.22.5

import path from 'node:path'
import { CalibWorkflow, MarkerProposer, StdioCalibToolPort } from '../../packages/calib-workflow/src/index'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

// 子进程：跑到第 N 个 commit 检查点后硬退出，模拟 Host/Python 被 kill。
const [sourcePath, workDir, runId, killAfterRaw] = process.argv.slice(2)
const killAfter = Number(killAfterRaw)
const python = process.env.VT_PYTHON_EXE || 'py'
const server = path.join(ROOT, 'python', 'calib_mcp_server.py')
const args = process.env.VT_PYTHON_EXE ? [server] : ['-3.12', server]

async function main(): Promise<void> {
  const workflow = new CalibWorkflow({
    runId,
    sourcePath,
    mode: 'workflow-kill',
    workDir,
    maxCues: 25,
    maxChars: 3000,
    proposer: new MarkerProposer(),
    createPort: () =>
      new StdioCalibToolPort({
        command: python,
        args,
        cwd: ROOT,
        timeoutMs: 30000
      }),
    onCheckpoint: (_event, commitCount) => {
      if (commitCount >= killAfter) process.exit(137)
    }
  })
  await workflow.run()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
