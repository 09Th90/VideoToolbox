// @version 4.22.5

import {
  AGENT_PROTOCOL_VERSION,
  CALIB_HOST_EVENT,
  isRpcRequest,
  type CalibHostStartParams,
  type CalibHostLineageStartParams,
  type HostCapabilities,
  type RpcMessage
} from '@vt/shared'
import { RpcDispatcher, RpcHandlerError } from './rpc/dispatcher'
import { registerDiagnostics } from './diagnostics'
import { CalibHostService } from './calib/service'
import { StdioTransport } from './transport/stdio'
import { ElectronParentPortTransport } from './transport/electron-parent-port'
import type { HostTransport } from './transport/types'

/** v3 W3：Host 承载校准作业（calib.*）；ping / capabilities / shutdown 保留。 */
const HOST_NAME = 'vt-agent-host'
const HOST_VERSION = '0.4.0'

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

const calibService = new CalibHostService({
  workRoot: process.env.VT_CALIB_WORK_ROOT,
  onEvent: (event) => send({ method: CALIB_HOST_EVENT, params: event })
})

function requireParams<T>(params: unknown): T {
  if (!params || typeof params !== 'object') {
    throw new RpcHandlerError('invalid_params', 'params 必须是对象')
  }
  return params as T
}

dispatcher.register('calib.start', (params) => calibService.start(requireParams<CalibHostStartParams>(params)))
dispatcher.register('calib.cancel', (params) => {
  const { jobId } = requireParams<{ jobId: string }>(params)
  if (!jobId) throw new RpcHandlerError('invalid_params', '缺少 jobId')
  return calibService.cancel(jobId)
})
dispatcher.register('calib.resume', (params) => {
  const { jobId } = requireParams<{ jobId: string }>(params)
  if (!jobId) throw new RpcHandlerError('invalid_params', '缺少 jobId')
  return calibService.resume(jobId)
})
dispatcher.register('calib.status', (params) => {
  const { jobId } = (params ?? {}) as { jobId?: string }
  return calibService.status(jobId)
})
dispatcher.register('calib.lineage.resolve', (params) =>
  calibService.lineageResolve(requireParams<{ sourcePath: string; mode: string; workRoot?: string }>(params))
)
dispatcher.register('calib.lineage.start', (params) =>
  calibService.lineageStart(requireParams<CalibHostLineageStartParams>(params))
)
dispatcher.register('calib.lineage.status', (params) => {
  const { lineageId, workRoot } = requireParams<{ lineageId: string; workRoot?: string }>(params)
  if (!lineageId) throw new RpcHandlerError('invalid_params', '缺少 lineageId')
  return calibService.lineageStatus(lineageId, workRoot)
})
dispatcher.register('calib.lineage.resume', (params) => {
  const { lineageId, params: startParams, workRoot } = requireParams<{
    lineageId: string
    params?: CalibHostLineageStartParams
    workRoot?: string
  }>(params)
  if (!lineageId) throw new RpcHandlerError('invalid_params', '缺少 lineageId')
  return calibService.lineageResume(lineageId, startParams, workRoot)
})
dispatcher.register('calib.lineage.cancel', (params) => {
  const { lineageId } = requireParams<{ lineageId: string }>(params)
  if (!lineageId) throw new RpcHandlerError('invalid_params', '缺少 lineageId')
  return calibService.lineageCancel(lineageId)
})
dispatcher.register('calib.kb.promote', (params) =>
  calibService.kbPromote(requireParams<{ lineageId: string; kbPath: string; minConfidence?: number }>(params))
)
dispatcher.register('calib.dream.run', (params) => {
  const { workRoot } = (params ?? {}) as { workRoot?: string }
  return calibService.runDream(workRoot)
})
calibService.startDream()

async function handleMessage(message: unknown): Promise<void> {
  if (!isRpcRequest(message)) {
    log('忽略非请求消息（P0 仅支持 request/response）')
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
  calibService.dispose()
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

// 不再让 Host 静默消失：未捕获异常/拒绝一律落日志并按失败退出，
// Python 侧 _watch_process 会立刻失败 pending RPC，由流水线拉起新 Host。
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
