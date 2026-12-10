// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const ENTRY = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')

/** 启动 Host 的 stdio 适配器，按行收发 NDJSON。 */
function startHost() {
  assert.ok(fs.existsSync(ENTRY), `缺少 Host 产物：${ENTRY}（先 npm run build）`)
  const child = spawn(process.execPath, [ENTRY], {
    cwd: ROOT,
    env: { ...process.env, VT_HOST_TRANSPORT: 'stdio' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const lines: string[] = []
  let buffer = ''
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) lines.push(line)
      index = buffer.indexOf('\n')
    }
  })
  const stderr: string[] = []
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk.toString('utf8')))
  return { child, lines, stderr }
}

async function waitFor(fn: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待超时')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test('headless stdio：host.ping → capabilities → shutdown，退出码 0', async () => {
  const { child, lines, stderr } = startHost()
  const send = (message: unknown): void => child.stdin.write(`${JSON.stringify(message)}\n`)

  send({ id: 'p1', method: 'host.ping' })
  await waitFor(() => lines.length >= 1)
  const ping = JSON.parse(lines[0]) as { id: string; result?: { pong?: boolean; uptimeMs?: number } }
  assert.equal(ping.id, 'p1')
  assert.equal(ping.result?.pong, true)
  assert.equal(typeof ping.result?.uptimeMs, 'number')

  send({ id: 'c1', method: 'host.capabilities' })
  await waitFor(() => lines.length >= 2)
  const capabilities = JSON.parse(lines[1]) as { result?: { protocol?: number; methods?: string[] } }
  assert.equal(capabilities.result?.protocol, 1)
  for (const method of ['host.ping', 'host.capabilities', 'host.shutdown']) {
    assert.ok(capabilities.result?.methods?.includes(method), `capabilities 缺少 ${method}`)
  }

  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  send({ id: 's1', method: 'host.shutdown' })
  const code = await exited
  assert.equal(code, 0, `stderr=${stderr.join('')}`)
})

test('headless stdio：未知方法与非法帧不压垮 Host', async () => {
  const { child, lines } = startHost()
  child.stdin.write('not-json\n')
  child.stdin.write(`${JSON.stringify({ id: 'x1', method: 'no.such.method' })}\n`)
  await waitFor(() => lines.length >= 1)
  const response = JSON.parse(lines[0]) as { error?: { code?: string } }
  assert.equal(response.error?.code, 'method_not_found')
  child.kill()
})
