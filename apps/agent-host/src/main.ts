
import {
  AGENT_PROTOCOL_VERSION,
  isRpcRequest,
  type HostCapabilities,
  type RpcMessage
} from '@vt/shared'
import { RpcDispatcher } from './rpc/dispatcher'
import { registerDiagnostics } from './diagnostics'
import { StdioTransport } from './transport/stdio'
import { ElectronParentPortTransport } from './transport/electron-parent-port'
import type { HostTransport } from './transport/types'

/**
 * Agent Host：保留 host.ping / host.capabilities / host.shutdown 与诊断探针。
 * 校准作业已迁移到主进程内置 Hermes-Agent 内核（bridge/kernel_host.py），Host 不再承载 calib.*。
 */
const HOST_NAME = 'vt-agent-host'
const HOST_VERSION = '0.5.0'

const startedAt = Date.now()
let stopping = false
let transport: HostTransport | null = null

function log(text: string): void {
  process.stderr.write(`[${HOST_NAME}] ${text}\n`)
}

const dispatcher = new RpcDispatcher()

function capabilities(): HostCapabilities {
  return {
    name: HOST_NAME,
    protocol: AGENT_PROTOCOL_VERSION,
    version: HOST_VERSION,
    node: process.versions.node,
    ...(process.versions.electron ? { electron: process.versions.electron } : {}),
    methods: dispatcher.methods()
  }
}

dispatcher.register('host.ping', () => ({ pong: true, ts: Date.now(), uptimeMs: Date.now() - startedAt }))
dispatcher.register('host.capabilities', () => capabilities())
registerDiagnostics(dispatcher)
dispatcher.register('host.shutdown', () => {
  setTimeout(() => void shutdown(0), 20)
  return { ok: true }
})

async function handleMessage(message: unknown): Promise<void> {
  if (!isRpcRequest(message)) {
    log('忽略非请求消息（仅支持 request/response）')
    return
  }
  const response = await dispatcher.handle(message)
  send(response)
}

function send(message: RpcMessage): void {
  if (!transport) return
  try {
    transport.send(message)
  } catch (error) {
    log(`发送失败：${(error as Error).message}`)
  }
}

async function shutdown(code: number): Promise<void> {
  if (stopping) return
  stopping = true
  dispatcher.close()
  await transport?.close().catch((error: unknown) => log(`关闭传输失败：${String(error)}`))
  transport = null
  setTimeout(() => process.exit(code), 30)
}

async function main(): Promise<void> {
  const forced = (process.env.VT_HOST_TRANSPORT || '').trim()
  const hasParentPort = typeof (process as unknown as { parentPort?: unknown }).parentPort === 'object'
  const useStdio = forced === 'stdio' || !hasParentPort

  transport = useStdio ? new StdioTransport() : new ElectronParentPortTransport()
  transport.onMessage((message) => void handleMessage(message))
  transport.onClose(() => void shutdown(0))
  await transport.start()
  log(`started pid=${process.pid} node=${process.versions.node} transport=${useStdio ? 'stdio' : 'parent-port'}`)

  // 诊断/混沌测试钩子：仅在显式开启诊断时允许定时崩溃，用于验证 Supervisor 重启。
  const crashMs = Number(process.env.VT_HOST_TEST_CRASH_MS || 0)
  if (crashMs > 0 && process.env.VT_HOST_DIAGNOSTICS === '1') {
    setTimeout(() => {
      log(`diagnostic crash after ${crashMs}ms`)
      process.exit(1)
    }, crashMs)
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(0))
}

process.on('uncaughtException', (error) => {
  log(`uncaughtException：${error instanceof Error ? error.stack || error.message : String(error)}`)
  void shutdown(1)
})
process.on('unhandledRejection', (reason) => {
  log(`unhandledRejection：${reason instanceof Error ? reason.stack || reason.message : String(reason)}`)
  void shutdown(1)
})

main().catch((error: unknown) => {
  log(`启动失败：${error instanceof Error ? error.stack || error.message : String(error)}`)
  process.exit(1)
})
