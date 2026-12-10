// @version 4.22.5

/**
 * sync-service 单测（纯 Node / 假执行器，不拉 Python）。
 *
 * 覆盖：环境门禁、快照映射、成功/失败/超时三条返回路径。
 * 真实通道往返由 tools/calib-sync 与 tools/voiceprint 的桥测试负责。
 *
 * 运行：node --import tsx --test tools/settings/sync-service.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import {
  buildSyncEnv,
  createSyncService,
  DEFAULT_SYNC_TIMEOUT_MS
} from '../../apps/desktop/src/main/services/sync-service'
import type { PythonCliOutcome, PythonCliRequest } from '../../apps/desktop/src/main/services/python-cli'

const BRIDGE = path.resolve(import.meta.dirname, '..', '..', 'python', 'sync_bridge.py')

function outcome(partial: Partial<PythonCliOutcome>): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1, ...partial }
}

const STATUS_PAYLOAD = {
  ok: true,
  command: 'status',
  data: {
    engineRoot: 'D:/engine',
    dataRoot: 'D:/engine',
    calib: {
      available: true,
      enabled: true,
      remoteOk: true,
      appliedEntries: 777,
      inboxFiles: 18,
      kbConfirmed: 323,
      pushedLedger: 422,
      conflicts: 2
    },
    voiceprint: { available: true, templates: 11, synced: 8, local_only: 3, pending: 0, conflicts: 1 }
  }
}

test('buildSyncEnv：默认只补路径，不额外加门禁', () => {
  const env = buildSyncEnv({
    base: { PATH: 'x' },
    engineRoot: 'D:/engine',
    dataRoot: 'D:/engine',
    gate: false
  })
  assert.equal(env.PATH, 'x')
  assert.equal(env.VT_DATA_ROOT, 'D:/engine')
  assert.equal(env.VT_CALIB_ENGINE_ROOT, 'D:/engine')
  assert.equal(env.VT_NO_CALIB_SYNC, undefined)
  assert.equal(env.VT_NO_VP_SYNC, undefined)
})

test('buildSyncEnv：关闭自动上传时给两条通道加引擎侧门禁', () => {
  const env = buildSyncEnv({ base: {}, dataRoot: 'D:/d', gate: true })
  assert.equal(env.VT_NO_CALIB_SYNC, '1')
  assert.equal(env.VT_NO_VP_SYNC, '1')
})

test('status：把桥的 JSON 映射成渲染层快照', async () => {
  const calls: PythonCliRequest[] = []
  const service = createSyncService({
    bridgePath: BRIDGE,
    runner: async (request) => {
      calls.push(request)
      return outcome({ stdout: JSON.stringify(STATUS_PAYLOAD) })
    }
  })

  const result = await service.status()
  assert.equal(result.ok, true)
  assert.equal(calls[0]?.args[0], 'status')
  assert.equal(calls[0]?.timeoutMs, DEFAULT_SYNC_TIMEOUT_MS)
  assert.equal(result.snapshot?.calib.appliedEntries, 777)
  assert.equal(result.snapshot?.calib.conflicts, 2)
  assert.equal(result.snapshot?.voiceprint.templates, 11)
  assert.equal(result.snapshot?.voiceprint.local_only, 3)
})

test('status：桥返回 ok=false 时原样透出错误码与文案', async () => {
  const service = createSyncService({
    bridgePath: BRIDGE,
    runner: async () =>
      outcome({
        stdout: JSON.stringify({ ok: false, command: 'status', code: 'engine-not-found', error: '未找到 calib_core' })
      })
  })
  const result = await service.status()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'engine-not-found')
  assert.match(result.message, /未找到 calib_core/)
})

test('status：输出无法解析时如实失败，不抛异常', async () => {
  const service = createSyncService({
    bridgePath: BRIDGE,
    runner: async () => outcome({ code: 1, stdout: 'Traceback...', stderr: 'boom' })
  })
  const result = await service.status()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'bad-output')
  assert.match(result.message, /无法解析/)
})

test('status：超时给出可读结论', async () => {
  const service = createSyncService({
    bridgePath: BRIDGE,
    timeoutMs: 50,
    runner: async () => outcome({ timedOut: true, timeoutKind: 'hard' })
  })
  const result = await service.status()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'timeout')
  assert.match(result.message, /超时/)
})

test('pull：校准成功时摘要含生效条数与收件箱数', async () => {
  const service = createSyncService({
    bridgePath: BRIDGE,
    runner: async (request) =>
      request.args[0] === 'calib-pull'
        ? outcome({
            stdout: JSON.stringify({
              ok: true,
              command: 'calib-pull',
              data: { ...STATUS_PAYLOAD.data, calib: { ...STATUS_PAYLOAD.data.calib, pulled: true } }
            })
          })
        : outcome({ stdout: JSON.stringify(STATUS_PAYLOAD) })
  })
  const result = await service.pull('calib')
  assert.equal(result.ok, true)
  assert.match(result.message, /生效 777 条/)
  assert.match(result.message, /收件箱 18 文件/)
})

test('pull：远端不可用时 ok=false 且保留现场快照', async () => {
  const offline = { ...STATUS_PAYLOAD.data, calib: { ...STATUS_PAYLOAD.data.calib, remoteOk: false, appliedEntries: 0 } }
  const service = createSyncService({
    bridgePath: BRIDGE,
    runner: async (request) =>
      request.args[0] === 'calib-pull'
        ? outcome({
            stdout: JSON.stringify({ ok: false, command: 'calib-pull', code: 'remote-unavailable', error: '远端不可用：D:/x' })
          })
        : outcome({ stdout: JSON.stringify({ ok: true, command: 'status', data: offline }) })
  })
  const result = await service.pull('calib')
  assert.equal(result.ok, false)
  assert.match(result.message, /远端不可用/)
  assert.equal(result.snapshot?.calib.remoteOk, false)
})

test('push：自动上传关闭时以门禁信封失败（不静默成功）', async () => {
  const service = createSyncService({
    bridgePath: BRIDGE,
    autoUpload: () => false,
    runner: async () =>
      outcome({
        stdout: JSON.stringify({ ok: false, command: 'calib-push', code: 'disabled', error: '上传已被 VT_NO_CALIB_SYNC 关闭。' })
      })
  })
  const result = await service.push('calib')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'disabled')
})
