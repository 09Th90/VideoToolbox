// @version 4.22.5

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

async function run(label: string, mode: 'json' | 'kill') {
  const PYROOT = 'D:\\Agent Work\\软件开发\\视频工具箱'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `vt-sup-${mode}-`))
  fs.mkdirSync(path.join(root, 'data'), { recursive: true })
  process.env.VT_PYTHON_ROOT = PYROOT
  process.env.VT_PYTHON_EXE = path.join(PYROOT, 'tools', 'python', 'python.exe')
  process.env.VT_DATA_ROOT = root
  process.env.PYTHONUTF8 = '1'
  process.env.PYTHONIOENCODING = 'utf-8'
  const { PipelineDaemonService } = await import('file:///D:/Agent%20Work/%E8%BD%AF%E4%BB%B6%E5%BC%80%E5%8F%91/%E8%A7%86%E9%A2%91%E5%B7%A5%E5%85%B7%E7%AE%B1-TypeScript/apps/desktop/src/main/services/pipeline-daemon.ts')
  const logs: string[] = []
  const svc = new PipelineDaemonService({ onState: () => {}, onLog: (scope: string, text: string, level: string) => logs.push(`[${level}] ${text}`) })
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const first = await svc.command({ op: 'pipeline.status' })
  const pid1 = (svc as any).transport?.pid
  if (mode === 'json') (svc as any).transport.write('[]')
  else execFileSync('taskkill', ['/PID', String(pid1), '/T', '/F'], { windowsHide: true })
  let sawFailed = false
  let pid2: number | undefined
  for (let i = 0; i < 30; i++) {
    await sleep(200)
    if (svc.state === 'failed') { sawFailed = true; break }
    if (svc.state === 'ready' && (svc as any).transport?.pid !== pid1) { pid2 = (svc as any).transport?.pid; break }
  }
  const lock = path.join(root, 'pipeline_daemon.lock')
  console.log(label, JSON.stringify({
    firstOk: first.ok, pid1, state: svc.state, pid2, sawFailed,
    error: svc.lastError, restarts: svc.restartCount,
    lock: fs.existsSync(lock) ? JSON.parse(fs.readFileSync(lock, 'utf8')).pid : null,
    logs: logs.slice(-6),
  }))
  await svc.dispose('probe done')
}

async function main() {
  await run('JSON_CRASH_1', 'json')
  await run('JSON_CRASH_2', 'json')
  await run('TASKKILL_1', 'kill')
  await run('TASKKILL_2', 'kill')
}
main().catch((e) => { console.error('FAIL', e); process.exit(1) })
