// @version 4.22.5

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

async function main() {
  const PYROOT = 'D:\\Agent Work\\软件开发\\视频工具箱'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sup-crash-'))
  fs.mkdirSync(path.join(root, 'data'), { recursive: true })
  process.env.VT_PYTHON_ROOT = PYROOT
  process.env.VT_PYTHON_EXE = path.join(PYROOT, 'tools', 'python', 'python.exe')
  process.env.VT_DATA_ROOT = root
  process.env.PYTHONUTF8 = '1'
  process.env.PYTHONIOENCODING = 'utf-8'

  const { PipelineDaemonService } = await import('file:///D:/Agent%20Work/%E8%BD%AF%E4%BB%B6%E5%BC%80%E5%8F%91/%E8%A7%86%E9%A2%91%E5%B7%A5%E5%85%B7%E7%AE%B1-TypeScript/apps/desktop/src/main/services/pipeline-daemon.ts')
  const logs: string[] = []
  const svc = new PipelineDaemonService({
    onState: () => {},
    onLog: (scope: string, text: string, level: string) => logs.push(`[${level}] ${text}`),
  })
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const result = await svc.command({ op: 'pipeline.status' })
  const pid = (svc as any).transport?.pid
  console.log('STATUS', JSON.stringify({ ok: result.ok, state: svc.state, pid, root }))
  if (!pid) { console.log('NO_PID'); process.exit(2) }
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
  for (let i = 0; i < 24; i++) {
    await sleep(500)
    if (svc.state === 'failed') break
  }
  console.log('AFTER_KILL', JSON.stringify({ state: svc.state, error: svc.lastError, restarts: svc.restartCount }))
  console.log('LOGS', JSON.stringify(logs.slice(-12)))
  const lock = path.join(root, 'pipeline_daemon.lock')
  console.log('LOCK_EXISTS', fs.existsSync(lock), fs.existsSync(lock) ? fs.readFileSync(lock, 'utf8').replace(/\s+/g, ' ') : '')
  await svc.dispose('probe done')
  console.log('DISPOSED', svc.state)
}
main().catch((e) => { console.error('FAIL', e); process.exit(1) })
