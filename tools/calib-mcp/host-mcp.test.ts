// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const HOST = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')

function startHost() {
  const child = spawn(process.execPath, [HOST], {
    cwd: ROOT,
    env: {
      ...process.env,
      VT_HOST_TRANSPORT: 'stdio',
      VT_HOST_DIAGNOSTICS: '1',
      VT_PYTHON_EXE: process.env.VT_PYTHON_EXE || 'py'
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
  const lines: string[] = []
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    if (line.trim()) lines.push(line)
  })
  return { child, lines }
}

async function waitFor(fn: () => boolean, timeoutMs = 20000): Promise<void> {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待 Host 响应超时')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test('Host → Python MCP：mcpProbe 列出 22 个工具并调用 calib_ping', async () => {
  const { child, lines } = startHost()
  try {
    child.stdin.write(
      `${JSON.stringify({
        id: 'm1',
        method: 'host.mcpProbe',
        params: { serverPath: SERVER, pythonPath: process.env.VT_PYTHON_EXE || 'py', timeoutMs: 20000 }
      })}\n`
    )
    await waitFor(() => lines.length >= 1, 30000)
    const response = JSON.parse(lines[0]) as {
      result?: { toolNames?: string[]; call?: { structuredContent?: { data?: { pong?: boolean } } } }
      error?: { message?: string }
    }
    assert.equal(response.error, undefined, response.error?.message)
    assert.equal(response.result?.toolNames?.length, 22)
    assert.ok(response.result?.toolNames?.includes('calib_commit_chunk'))
    assert.equal(response.result?.call?.structuredContent?.data?.pong, true)
  } finally {
    child.kill()
  }
})
