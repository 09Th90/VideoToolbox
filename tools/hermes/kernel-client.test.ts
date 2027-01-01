/**
 * 内核客户端超时策略单测（纯 Node，无真实子进程；用伪 stdio 流模拟协议帧）。
 * 覆盖：timeoutMs<=0 不设定时器、正数超时 reject、run_job 默认无硬超时、配置指纹含集群字段。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as os from 'node:os'
import {
  KernelBridgeClient,
  configFingerprintOf,
  runJobTimeoutMs
} from '../../apps/desktop/src/main/services/hermes-kernel/client'

interface ClientInternals {
  child: unknown
  alive: boolean
  handleFrame(msg: Record<string, unknown>): void
  sendRaw(type: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
}

function fakeClient(): { client: KernelBridgeClient; internals: ClientInternals; written: string[] } {
  const client = new KernelBridgeClient({ root: os.tmpdir() })
  const written: string[] = []
  const stream = {
    write(frame: string, _enc: string, cb?: (err?: Error | null) => void): boolean {
      written.push(frame)
      cb?.(null)
      return true
    }
  }
  const internals = client as unknown as ClientInternals
  internals.child = { stdio: [null, null, null, stream, null] }
  internals.alive = true
  return { client, internals, written }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('sendRaw：timeoutMs=0 不创建超时定时器，回复帧到达时正常 resolve', async () => {
  const { internals, written } = fakeClient()
  let settled = false
  const promise = internals.sendRaw('run_job', { jobId: 'j1' }, 0).then((msg) => {
    settled = true
    return msg
  })
  assert.equal(written.length, 1, '请求帧应立即写出')
  await sleep(80)
  assert.equal(settled, false, 'timeoutMs=0 时不应因超时被 reject')
  internals.handleFrame({ type: 'reply', id: 1, ok: true, result: { ok: true, answer: 42 } })
  const reply = await promise
  assert.equal((reply.result as Record<string, unknown>).answer, 42)
})

test('sendRaw：正数 timeoutMs 到期 reject 并报超时', async () => {
  const { internals } = fakeClient()
  // 超时定时器是 unref 的（不阻止进程退出）；测试里需要另外保活事件循环等它触发。
  const keepAlive = setTimeout(() => undefined, 200)
  try {
    await assert.rejects(() => internals.sendRaw('probe', {}, 30), /内核请求 probe 超时/)
  } finally {
    clearTimeout(keepAlive)
  }
})

test('runJob 默认无硬超时（2h 定时器已移除）', async () => {
  assert.equal(runJobTimeoutMs(), 0)
  const { client, internals } = fakeClient()
  client.start = async () => undefined
  let settled = false
  const promise = client.runJob({ jobId: 'j2' }).then((result) => {
    settled = true
    return result
  })
  await sleep(80)
  assert.equal(settled, false, 'run_job 不应在有硬超时时被自动中止')
  internals.handleFrame({ type: 'reply', id: 1, ok: true, result: { ok: true, finalResponse: 'done' } })
  const res = await promise
  assert.equal(res.finalResponse, 'done')
})

test('runJob 仍可显式传入正数 timeoutMs 用于测试/调试', async () => {
  const { client } = fakeClient()
  client.start = async () => undefined
  const keepAlive = setTimeout(() => undefined, 200)
  try {
    await assert.rejects(() => client.runJob({ jobId: 'j3' }, 25), /内核请求 run_job 超时/)
  } finally {
    clearTimeout(keepAlive)
  }
})

test('configFingerprintOf：集群开关与成员列表变化会改变指纹，其余字段不变时指纹稳定', () => {
  const base = {
    ai: { baseUrl: 'https://api.example/v1', key: 'sk-x', textModel: 'main' },
    calib: { reasoningEffort: 'high', webEnabled: true, clusterEnabled: false, clusterModels: [] },
    hermes: { backgroundReview: true },
    mcp: { serverPath: '/s' }
  }
  const fp = configFingerprintOf(base)
  assert.equal(configFingerprintOf(structuredClone(base)), fp, '相同参数指纹必须稳定')

  const clusterOn = structuredClone(base)
  clusterOn.calib.clusterEnabled = true
  assert.notEqual(configFingerprintOf(clusterOn), fp, 'clusterEnabled 变化必须改变指纹')

  const withMembers = structuredClone(base)
  withMembers.calib.clusterModels = ['ref-a', 'ref-b']
  assert.notEqual(configFingerprintOf(withMembers), fp, 'clusterModels 变化必须改变指纹')

  const effort = structuredClone(base)
  effort.calib.reasoningEffort = 'ultra'
  assert.notEqual(configFingerprintOf(effort), fp, '思考强度变化必须改变指纹')
})
