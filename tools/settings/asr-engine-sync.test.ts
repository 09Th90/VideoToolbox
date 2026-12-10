// @version 4.22.5

/**
 * ASR 双写：桌面设置段 → 引擎（经 `agent_cli settings patch` 下发）。
 * 纯逻辑 + 假执行器：不启动 Python、不读写真实引擎配置。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildEngineAsrPatch,
  syncAsrToEngine
} from '../../apps/desktop/src/main/services/asr-engine-sync'
import type { PythonCliOutcome, PythonCliRequest } from '../../apps/desktop/src/main/services/python-cli'
import type { StoredAsr } from '../../apps/desktop/src/main/services/settings-store'

function asrSection(overrides: Partial<StoredAsr> = {}): StoredAsr {
  return {
    mode: 'service',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-audio-3.0-asr-flash',
    prompt: '',
    protocol: 'auto',
    language: '自动检测',
    diarize: true,
    separate: false,
    localModel: '',
    localModelDir: '',
    secret: 'sk-test-asr',
    ...overrides
  }
}

interface Capture {
  requests: PythonCliRequest[]
}

function fakeRunner(
  capture: Capture,
  options: { stdout?: string; stderr?: string; code?: number | null } = {}
): (request: PythonCliRequest) => Promise<PythonCliOutcome> {
  return async (request) => {
    capture.requests.push(request)
    return {
      code: options.code ?? 0,
      stdout: options.stdout ?? JSON.stringify({ ok: true, command: 'patch', changed: ['asr.mode'] }),
      stderr: options.stderr ?? '',
      timedOut: false,
      durationMs: 1
    }
  }
}

test('云端模式经 settings patch 下发完整 asr 段，参数只走 stdin', async () => {
  const capture: Capture = { requests: [] }
  const result = await syncAsrToEngine(asrSection(), { env: {}, runner: fakeRunner(capture) })

  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  assert.equal(capture.requests.length, 1)

  const request = capture.requests[0]
  assert.deepEqual(request.args, ['settings', 'patch', '--stdin', '--json'])
  const payload = JSON.parse(String(request.stdin)) as Record<string, Record<string, unknown>>
  assert.deepEqual(payload.asr, {
    mode: 'service',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-audio-3.0-asr-flash',
    prompt: '',
    protocol: 'auto',
    language: '自动检测',
    diarize: true,
    separate: false,
    secret: 'sk-test-asr'
  })
  // 密钥不得出现在 argv
  assert.equal(request.args.join(' ').includes('sk-test-asr'), false)
})

test('本地模式不下发空的本地模型字段，避免清掉引擎已选模型', () => {
  const patch = buildEngineAsrPatch(asrSection({ mode: 'local', localModel: '', localModelDir: '' }))
  assert.equal(patch.mode, 'local')
  assert.equal('localModel' in patch, false)
  assert.equal('localModelDir' in patch, false)
})

test('本地模式带上模型名与目录', () => {
  const patch = buildEngineAsrPatch(
    asrSection({ mode: 'local', localModel: 'large-v3-turbo', localModelDir: 'D:\\models\\fw' })
  )
  assert.equal(patch.localModel, 'large-v3-turbo')
  assert.equal(patch.localModelDir, 'D:\\models\\fw')
})

test('密钥留空不下发 secret（引擎保留旧密钥）', () => {
  const patch = buildEngineAsrPatch(asrSection({ secret: '' }))
  assert.equal('secret' in patch, false)
})

test('clearSecret 显式下发清除标记', () => {
  const patch = buildEngineAsrPatch(asrSection({ secret: '' }), { clearSecret: true })
  assert.equal(patch.clearSecret, true)
})

test('云端模式没有密钥时整段跳过：不启动 Python、不切空凭据端点', async () => {
  const capture: Capture = { requests: [] }
  const result = await syncAsrToEngine(asrSection({ secret: '' }), {
    env: {},
    runner: fakeRunner(capture)
  })
  assert.equal(result.ok, true)
  assert.equal(result.changed, false)
  assert.equal(result.skipped, 'unconfigured-service')
  assert.equal(capture.requests.length, 0)
})

test('云端模式没有接口地址时跳过', async () => {
  const capture: Capture = { requests: [] }
  const result = await syncAsrToEngine(asrSection({ baseUrl: '  ' }), {
    env: {},
    runner: fakeRunner(capture)
  })
  assert.equal(result.ok, true)
  assert.equal(result.skipped, 'unconfigured-service')
  assert.equal(capture.requests.length, 0)
})

test('引擎拒绝补丁时如实失败并带上原因', async () => {
  const capture: Capture = { requests: [] }
  const result = await syncAsrToEngine(asrSection({ mode: 'local', localModel: '' }), {
    env: {},
    runner: fakeRunner(capture, {
      code: 1,
      stdout: JSON.stringify({
        ok: false,
        command: 'patch',
        error: { code: 'invalid_value', message: 'local 模式必须填写 asr.localModel 或 asr.localModelDir' }
      })
    })
  })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /local 模式必须填写/)
  assert.match(result.error ?? '', /invalid_value/)
})

test('stdout 不是 JSON 时给出可读错误（带 stderr 摘要）', async () => {
  const capture: Capture = { requests: [] }
  const result = await syncAsrToEngine(asrSection(), {
    env: {},
    runner: fakeRunner(capture, { code: 1, stdout: 'Traceback (most recent call last):', stderr: 'boom' })
  })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /未返回可解析结果/)
  assert.match(result.error ?? '', /boom/)
})

test('stdout 被日志前缀污染时仍能解析最后一行 JSON', async () => {
  const capture: Capture = { requests: [] }
  const result = await syncAsrToEngine(asrSection(), {
    env: {},
    runner: fakeRunner(capture, {
      stdout: 'loading engine...\n{"ok":true,"command":"patch","changed":["asr.mode"]}\n'
    })
  })
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
})

test('没配 Python 根目录时不启动子进程，如实失败', async () => {
  const result = await syncAsrToEngine(asrSection(), { env: {} })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /VT_PYTHON_ROOT|未配置/)
})
