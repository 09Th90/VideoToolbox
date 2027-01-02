/**
 * AI 双写：桌面设置段 → 引擎（经 `agent_cli settings patch` 下发）。
 * 纯逻辑 + 假执行器：不启动 Python、不读写真实引擎配置。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildEngineAiPatch,
  syncAiToEngine
} from '../../apps/desktop/src/main/services/ai-engine-sync'
import type { PythonCliOutcome, PythonCliRequest } from '../../apps/desktop/src/main/services/python-cli'
import type { StoredAi } from '../../apps/desktop/src/main/services/settings-store'

function aiSection(overrides: Partial<StoredAi> = {}): StoredAi {
  return {
    enabled: true,
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    textModel: 'deepseek-v4.1-flash-1214',
    visionModel: 'qwen3.8-flash',
    secret: 'sk-test-ai',
    contextTokens: 0,
    discovered: null,
    ...overrides
  }
}

function fakeRunner(
  capture: { requests: PythonCliRequest[] },
  options: { stdout?: string; stderr?: string; code?: number | null } = {}
): (request: PythonCliRequest) => Promise<PythonCliOutcome> {
  return async (request) => {
    capture.requests.push(request)
    return {
      code: options.code ?? 0,
      stdout: options.stdout ?? JSON.stringify({ ok: true, command: 'patch', changed: ['ai.baseUrl'] }),
      stderr: options.stderr ?? '',
      timedOut: false,
      durationMs: 1
    }
  }
}

test('AI 段经 settings patch 下发完整字段，密钥只走 stdin', async () => {
  const capture = { requests: [] as PythonCliRequest[] }
  const result = await syncAiToEngine(aiSection(), { env: {}, runner: fakeRunner(capture) })

  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  assert.equal(capture.requests.length, 1)

  const request = capture.requests[0]
  assert.deepEqual(request.args, ['settings', 'patch', '--stdin', '--json'])
  const payload = JSON.parse(String(request.stdin)) as Record<string, Record<string, unknown>>
  assert.deepEqual(payload.ai, {
    enabled: true,
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    textModel: 'deepseek-v4.1-flash-1214',
    visionModel: 'qwen3.8-flash',
    secret: 'sk-test-ai'
  })
  assert.equal(request.args.join(' ').includes('sk-test-ai'), false)
})

test('密钥留空不下发 secret（引擎保留旧密钥）', () => {
  const patch = buildEngineAiPatch(aiSection({ secret: '' }))
  assert.equal('secret' in patch, false)
})

test('clearSecret 显式下发清除标记', () => {
  const patch = buildEngineAiPatch(aiSection({ secret: '' }), { clearSecret: true })
  assert.equal(patch.clearSecret, true)
})

test('接口地址或文本模型为空时跳过：不启动 Python', async () => {
  const capture = { requests: [] as PythonCliRequest[] }
  const result = await syncAiToEngine(aiSection({ baseUrl: '  ' }), {
    env: {},
    runner: fakeRunner(capture)
  })
  assert.equal(result.ok, true)
  assert.equal(result.changed, false)
  assert.equal(result.skipped, 'unconfigured-ai')
  assert.equal(capture.requests.length, 0)
})

test('引擎拒绝补丁时如实失败，错误文本不含密钥', async () => {
  const capture = { requests: [] as PythonCliRequest[] }
  const result = await syncAiToEngine(aiSection(), {
    env: {},
    runner: fakeRunner(capture, {
      code: 1,
      stdout: JSON.stringify({
        ok: false,
        command: 'patch',
        error: { code: 'invalid_value', message: 'ai.baseUrl 不能为空：sk-test-ai' }
      })
    })
  })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /ai\.baseUrl 不能为空/)
  assert.equal((result.error ?? '').includes('sk-test-ai'), false)
})

test('没配 Python 根目录时不启动子进程，如实失败', async () => {
  const result = await syncAiToEngine(aiSection(), { env: {} })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /VT_PYTHON_ROOT|未配置/)
})
