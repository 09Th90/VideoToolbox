// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { CALIB_MCP_TOOLS } from '../../packages/shared/src/calib-tools'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

function listTools(): Promise<Array<{ name: string; inputSchema: { required?: string[] } }>> {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, ARGS, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('tools/list 超时'))
    }, 15000)
    reader.on('line', (line) => {
      const message = JSON.parse(line) as { id?: number; result?: { tools?: Array<{ name: string; inputSchema: { required?: string[] } }> } }
      if (message.id === 1) {
        clearTimeout(timer)
        resolve(message.result?.tools ?? [])
        child.stdin.end()
      }
    })
    child.on('error', reject)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })}\n`)
  })
}

test('schema parity：TS 清单 == Python tools/list 的名称与必填参数', async () => {
  const tools = await listTools()
  assert.deepEqual(
    tools.map((tool) => tool.name),
    CALIB_MCP_TOOLS.map((tool) => tool.name)
  )
  for (const spec of CALIB_MCP_TOOLS) {
    const remote = tools.find((tool) => tool.name === spec.name)
    assert.ok(remote, `Python 缺少工具 ${spec.name}`)
    assert.deepEqual([...(remote!.inputSchema.required ?? [])].sort(), [...spec.requiredArgs].sort(), `${spec.name} 必填参数不一致`)
  }
})
