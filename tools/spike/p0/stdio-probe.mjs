#!/usr/bin/env node
// @version 4.22.5

/**
 * P0 headless 探针：直接以 stdio 启动真实 agent-host 产物，验证 RPC 契约。
 * 用法：node tools/spike/p0/stdio-probe.mjs
 */
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const HOST_ENTRY = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
const MCP_SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')

function resolvePython() {
  if (process.env.VT_PYTHON_EXE) return process.env.VT_PYTHON_EXE
  try {
    return execFileSync('py', ['-3.12', '-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).trim()
  } catch {
    return 'python'
  }
}

function lineReader(stream, onMessage) {
  let buffer = ''
  stream.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      try {
        onMessage(JSON.parse(line))
      } catch {
        process.stderr.write(`[probe] 非 JSON 输出：${line.slice(0, 200)}\n`)
      }
    }
  })
}

const child = spawn(process.execPath, [HOST_ENTRY], {
  cwd: ROOT,
  env: { ...process.env, VT_HOST_TRANSPORT: 'stdio', VT_HOST_DIAGNOSTICS: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true
})
child.stderr.on('data', (chunk) => process.stderr.write(`[host] ${chunk}`))

const pending = new Map()
let nextId = 1
lineReader(child.stdout, (message) => {
  if (typeof message.id !== 'string') return
  const call = pending.get(message.id)
  if (!call) return
  pending.delete(message.id)
  clearTimeout(call.timer)
  if (message.error) call.reject(new Error(`${message.error.code}: ${message.error.message}`))
  else call.resolve(message.result)
})

function call(method, params, timeoutMs = 20000) {
  const id = String(nextId++)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`RPC 超时：${method}`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
  })
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`)
}

try {
  const ping = await call('host.ping', {})
  assert(ping.pong === true, 'host.ping 返回 pong')

  const capabilities = await call('host.capabilities', {})
  assert(capabilities.name === 'vt-agent-host', 'capabilities.name')
  assert(/^24\./.test(capabilities.node), `Host Node 版本为 24.x，实际 ${capabilities.node}`)

  const big = randomBytes(1024 * 1024).toString('base64')
  const echo = await call('host.echo', { text: big })
  assert(echo.bytes > 1024 * 1024, '1MB 消息完整往返')

  const sqlite = await call('host.sqliteProbe', {})
  assert(sqlite.available === true, `node:sqlite 可用（实际：${JSON.stringify(sqlite)}）`)
  assert(sqlite.count === 3 && sqlite.reopenedCount === 3, 'sqlite 写入/重开读取一致')
  assert(String(sqlite.journalMode).toLowerCase() === 'wal', 'sqlite WAL 生效')

  const mcp = await call('host.mcpProbe', { serverPath: MCP_SERVER, pythonPath: resolvePython() })
  assert(Array.isArray(mcp.toolNames) && mcp.toolNames.includes('calib_ping'), 'MCP tools/list 含 calib_ping')
  assert(mcp.call?.structuredContent?.data?.pong === true, 'MCP tools/call ping 成功')

  console.log(
    JSON.stringify(
      {
        transport: 'stdio',
        host: { node: capabilities.node, version: capabilities.version, methods: capabilities.methods },
        echoBytes: echo.bytes,
        sqlite,
        mcp: { toolNames: mcp.toolNames, durationMs: mcp.durationMs, python: mcp.call.structuredContent.data.python }
      },
      null,
      2
    )
  )
  console.log('=== P0 STDIO PROBE PASS ===')
  await call('host.shutdown', {}).catch(() => {})
  child.stdin.end()
  setTimeout(() => process.exit(0), 200)
} catch (error) {
  console.error('=== P0 STDIO PROBE FAIL ===')
  console.error(error)
  child.kill()
  process.exit(1)
}
