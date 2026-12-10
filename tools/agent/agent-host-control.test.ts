// @version 4.22.5

/**
 * agentHost:control 通道透传单测（纯 Node / 假 control 依赖）。
 *
 * 验证 apps/desktop/src/main/ipc/features/agent-host.ts 的 createAgentHostHandlers：
 * - 注入的 control 实现会收到完整 request（action / method / params 原样透传）；
 * - 通道处理器不把渲染层状态写死：返回结果来自注入实现；
 * - 只注册契约声明的三个 agentHost 通道，未注册的通道不存在。
 *
 * 运行：node --import tsx --test tools/agent/agent-host-control.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createAgentHostHandlers } from '../../apps/desktop/src/main/ipc/features/agent-host'
import { IPC_CHANNEL_LIST } from '../../apps/desktop/src/shared/ipc-contract'
import type { AgentHostControlRequest, AgentHostControlResult, AgentHostStatus } from '../../apps/desktop/src/shared/types'

const fakeStatus: AgentHostStatus = {
  state: 'stopped',
  pid: null,
  restarts: 0,
  lastPingMs: null,
  readyAt: null,
  lastError: null,
  entry: null,
  transport: 'utility-process'
}

test('control 通道把 request 原样透传给注入实现，结果不被写死', async () => {
  const calls: AgentHostControlRequest[] = []
  const injected: AgentHostControlResult = {
    ok: true,
    status: fakeStatus,
    result: { pong: true },
    methods: ['host.capabilities', 'host.ping']
  }
  const handlers = createAgentHostHandlers({
    control: async (request) => {
      calls.push(request)
      return injected
    }
  })

  const request: AgentHostControlRequest = { action: 'rpc', method: 'host.ping', params: { x: 1 } }
  const result = await handlers['agentHost:control']?.({} as never, request)

  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], request)
  assert.deepEqual(result, injected)
  assert.equal(result?.result, injected.result)
})

test('control 收到生命周期动作时同样透传 action', async () => {
  const calls: AgentHostControlRequest[] = []
  const handlers = createAgentHostHandlers({
    control: async (request) => {
      calls.push(request)
      return { ok: true, status: fakeStatus }
    }
  })

  await handlers['agentHost:control']?.({} as never, { action: 'restart' })
  assert.deepEqual(calls[0], { action: 'restart' })
})

test('只注册契约声明的 agentHost 通道，未注册通道不存在', () => {
  const handlers = createAgentHostHandlers({
    control: async () => ({ ok: true, status: fakeStatus })
  })
  const keys = Object.keys(handlers).sort()
  assert.deepEqual(keys, ['agentHost:control', 'agentHost:ping', 'agentHost:status'].sort())

  for (const key of keys) {
    assert.ok(IPC_CHANNEL_LIST.includes(key as (typeof IPC_CHANNEL_LIST)[number]), `${key} 不在契约清单中`)
  }
  assert.equal((handlers as Record<string, unknown>)['agentHost:unknown'], undefined)
  assert.equal((handlers as Record<string, unknown>)['automation:command'], undefined)
})
