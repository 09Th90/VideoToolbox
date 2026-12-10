// @version 4.22.5

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

async function main() {
  const PYROOT = 'D:\\Agent Work\\软件开发\\视频工具箱'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sup-json-'))
  fs.mkdirSync(path.join(root, 'data'), { recursive: true })
  process.env.VT_PYTHON_ROOT = PYROOT
  process.env.VT_PYTHON_EXE = path.join(PYROOT, 'tools', 'python', 'python.exe')
  process.env.VT_DATA_ROOT = root
  process.env.PYTHONUTF8 = '1'
  process.env.PYTHONIOENCODING = 'utf-8'
  const unhandled: string[] = []
  process.on('unhandledRejection', (e: any) => unhandled.push(String(e && e.stack || e)))
  const { PipelineDaemonService } = await import('file:///D:/Agent%20Work/%E8%BD%AF%E4%BB%B6%E5%BC%80%E5%8F%91/%E8%A7%86%E9%A2%91%E5%B7%A5%E5%85%B7%E7%AE%B1-TypeScript/apps/desktop/src/main/services/pipeline-daemon.ts')
  const svc = new PipelineDaemonService({ onState: () => {}, onLog: () => {} })
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const first = await svc.command({ op: 'pipeline.status' })
  const pid1 = (svc as any).transport?.pid
  ;(svc as any).transport.write('[]')
  await sleep(4000)
  const lock = path.join(root, 'pipeline_daemon.lock')
  console.log(JSON.stringify({
    firstOk: first.ok, pid1, state: svc.state, error: svc.lastError,
    restarts: svc.restartCount,
    lock: fs.existsSync(lock) ? JSON.parse(fs.readFileSync(lock, 'utf8')).pid : null,
    unhandled: unhandled.map((x) => x.split('\n')[0]),
  }))
  await svc.dispose('probe done').catch(() => {})
}
main().catch((e) => { console.error('FAIL', e); process.exit(1) })
