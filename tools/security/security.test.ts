
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'fixture_fixen.srt')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

class Client {
  child: ChildProcessWithoutNullStreams
  private seq = 1
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()

  constructor() {
    this.child = spawn(PYTHON, ARGS, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      const message = JSON.parse(line)
      if (typeof message.id !== 'number') return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message))
      else pending.resolve(message.result)
    })
  }

  request(method: string, params: unknown): Promise<any> {
    const id = this.seq++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  async call(name: string, args: Record<string, unknown>): Promise<any> {
    const response = await this.request('tools/call', { name, arguments: args })
    if (response.isError) throw new Error(response.content?.[0]?.text || name)
    return response.structuredContent.data
  }

  close(): void {
    this.child.kill()
  }
}

async function expectError(client: Client, name: string, args: Record<string, unknown>) {
  await assert.rejects(() => client.call(name, args), undefined, `${name} 应拒绝 ${JSON.stringify(args)}`)
}

test('安全：SSRF 拦截本机/内网/非 HTTP，路径写入不得越界', async () => {
  const client = new Client()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-security-'))
  try {
    for (const url of [
      'http://127.0.0.1:8080/',
      'http://localhost/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'file:///C:/Windows/win.ini',
      'http://example.com@127.0.0.1/'
    ]) {
      await expectError(client, 'web_fetch', { url })
    }
    const session = await client.call('calib_session_open', {
      sourcePath: SOURCE,
      mode: 'security',
      workDir: path.join(temp, 'work')
    })
    const evil = path.join(os.tmpdir(), `vt-evil-${process.pid}-${Date.now()}.srt`)
    await expectError(client, 'calib_finalize', { sessionId: session.sessionId, outPath: evil })
    assert.equal(fs.existsSync(evil), false, '越界文件不应被写出')
    await expectError(client, 'calib_verify', { sessionId: session.sessionId, outputPath: evil })
    await client.call('calib_session_close', { sessionId: session.sessionId })
  } finally {
    client.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('安全：畸形入参返回错误而不是崩溃，源文件不存在不泄漏内容', async () => {
  const client = new Client()
  try {
    await expectError(client, 'calib_session_open', { sourcePath: path.join(ROOT, 'tools', 'fixtures', 'missing.srt'), mode: 'x' })
    await expectError(client, 'calib_session_open', { sourcePath: path.join('C:', 'Windows', 'win.ini'), mode: 'x' })
    const session = await client.call('calib_session_open', { sourcePath: SOURCE, mode: 'security' })
    await expectError(client, 'calib_plan', { sessionId: session.sessionId, maxCues: 'NaN' })
    await expectError(client, 'calib_validate_change', { sessionId: session.sessionId, chunkId: 'chunk-000', validationToken: 'x', changes: 'not-array' })
    await client.call('calib_session_close', { sessionId: session.sessionId })
  } finally {
    client.close()
  }
})

test('安全：子进程不经过 shell，仓库源码无硬编码密钥', () => {
  const python = fs.readFileSync(SERVER, 'utf8')
  const mediaAgent = fs.readFileSync(path.join(ROOT, 'engine', 'src', 'features', 'calibrate', 'calib_media_agent.py'), 'utf8')
  assert.doesNotMatch(python, /shell\s*=\s*True/)
  assert.doesNotMatch(mediaAgent, /shell\s*=\s*True/)
  assert.match(mediaAgent, /subprocess\.run\(cmd, stdout=subprocess\.PIPE, stderr=subprocess\.PIPE,/)
  for (const file of [
    'apps/desktop/src/main/services/hermes-runner.ts',
    'apps/desktop/src/main/services/hermes-probe.ts',
    'apps/desktop/src/main/services/calib-job-ipc.ts',
    'apps/desktop/src/renderer/src/features/subtitle/components/CalibPane.tsx'
  ]) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
    assert.doesNotMatch(text, /sk-[A-Za-z0-9]{8,}|api[_-]?key\s*[:=]\s*['"][^'"]+['"]/i, file)
  }
})
