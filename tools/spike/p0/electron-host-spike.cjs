// @version 4.22.5

/**
 * P0 Electron spike：真实 Electron 45 + utilityProcess + MessageChannelMain。
 *
 * 覆盖：
 *  1. utilityProcess.fork 启动 apps/agent-host/dist/agent-host.cjs；
 *  2. MessageChannelMain 下发 port，Host 侧 process.parentPort 接收；
 *  3. host.ping / host.capabilities（Node 24.22.3 / Electron 45.5.0）；
 *  4. 1 MB 消息往返；
 *  5. node:sqlite 在 utilityProcess 内 WAL 写入/重开；
 *  6. Host 用 stdio 启动 Python MCP Server 并调用 calib_ping。
 *
 * 运行：npx electron tools/spike/p0/electron-host-spike.cjs
 */
const { app, utilityProcess, MessageChannelMain } = require('electron')
const { execFileSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../../..')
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

function fail(error) {
  console.error('=== P0 ELECTRON SPIKE FAIL ===')
  console.error(error && error.stack ? error.stack : error)
  app.exit(1)
}

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const child = utilityProcess.fork(HOST_ENTRY, [], {
    serviceName: 'vt-agent-host-spike',
    stdio: 'pipe',
    env: { ...process.env, VT_HOST_DIAGNOSTICS: '1' }
  })
  child.stdout?.on('data', (chunk) => process.stderr.write(`[host:out] ${chunk}`))
  child.stderr?.on('data', (chunk) => process.stderr.write(`[host:err] ${chunk}`))

  const { port1, port2 } = new MessageChannelMain()
  child.postMessage({ type: 'init' }, [port2])
  port1.start()

  const pending = new Map()
  let nextId = 1
  port1.on('message', (event) => {
    const message = event.data
    if (!message || typeof message.id !== 'string') return
    const call = pending.get(message.id)
    if (!call) return
    pending.delete(message.id)
    clearTimeout(call.timer)
    if (message.error) call.reject(new Error(`${message.error.code}: ${message.error.message}`))
    else call.resolve(message.result)
  })

  function call(method, params, timeoutMs = 25000) {
    const id = String(nextId++)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`RPC 超时：${method}`))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      port1.postMessage({ id, method, params })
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
    assert(/^24\./.test(capabilities.node), `Host Node 为 24.x，实际 ${capabilities.node}`)
    assert(/^45\./.test(String(capabilities.electron)), `Host Electron 为 45.x，实际 ${capabilities.electron}`)

    const big = randomBytes(1024 * 1024).toString('base64')
    const echo = await call('host.echo', { text: big })
    assert(echo.bytes > 1024 * 1024, '1MB 消息完整往返')

    const sqlite = await call('host.sqliteProbe', {})
    assert(sqlite.available === true, `node:sqlite 可用：${JSON.stringify(sqlite)}`)
    assert(sqlite.count === 3 && sqlite.reopenedCount === 3, 'sqlite 写入/重开读取一致')
    assert(String(sqlite.journalMode).toLowerCase() === 'wal', 'sqlite WAL 生效')

    const mcp = await call('host.mcpProbe', { serverPath: MCP_SERVER, pythonPath: resolvePython() })
    assert(Array.isArray(mcp.toolNames) && mcp.toolNames.includes('calib_ping'), 'MCP tools/list 含 calib_ping')
    assert(mcp.call?.structuredContent?.data?.pong === true, 'MCP tools/call ping 成功')

    await call('host.shutdown', {}).catch(() => {})

    console.log(
      JSON.stringify(
        {
          transport: 'MessageChannelMain',
          electron: process.versions.electron,
          host: {
            node: capabilities.node,
            electron: capabilities.electron,
            version: capabilities.version,
            methods: capabilities.methods
          },
          echoBytes: echo.bytes,
          sqlite,
          mcp: {
            toolNames: mcp.toolNames,
            durationMs: mcp.durationMs,
            python: mcp.call.structuredContent.data.python
          }
        },
        null,
        2
      )
    )
    console.log('=== P0 ELECTRON SPIKE PASS ===')
    setTimeout(() => app.exit(0), 300)
  } catch (error) {
    child.kill()
    fail(error)
  }
}).catch(fail)
