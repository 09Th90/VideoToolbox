/**
 * 主进程当前设置源 AI 调用桥单测（不启动 Electron / 真实 Python 子进程）。
 * 运行：node --import tsx --test tools/calib/settings-ai-chat.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSettingsAiOptions,
  handlePipelineAiCall,
  handlePipelineAiChat,
  pipelineAiStatus,
  type SettingsAiRuntime
} from '../../apps/desktop/src/main/services/settings-ai-chat'
import type { StoredSettings } from '../../apps/desktop/src/main/services/settings-store'

const runtime: SettingsAiRuntime = {
  pythonRoot: 'C:/tmp/engine',
  pythonExe: 'C:/tmp/python.exe',
  pythonArgsPrefix: [],
  serverPath: 'C:/tmp/calib_mcp_server.py'
}

test('buildSettingsAiOptions：连接信息只取当前设置角色，不读旧 ai_config', () => {
  const built = buildSettingsAiOptions(
    runtime,
    { VT_CALIB_LLM_THINKING: '0' },
    {
      roles: {
        proposer: {
          baseUrl: 'https://token-plan.example/v1',
          model: 'deepseek-v4.1-flash-1214',
          apiKey: 'settings-secret'
        }
      }
    }
  )
  assert.equal(built.ok, true)
  assert.equal(built.options?.pythonExe, runtime.pythonExe)
  assert.equal(built.options?.env?.VT_CALIB_LLM_BASE_URL, 'https://token-plan.example/v1')
  assert.equal(built.options?.env?.VT_CALIB_LLM_MODEL, 'deepseek-v4.1-flash-1214')
  assert.equal(built.options?.env?.VT_CALIB_LLM_API_KEY, 'settings-secret')
  assert.equal(built.options?.env?.VT_CALIB_LLM_THINKING, '0')

  const disabled = buildSettingsAiOptions(runtime, {}, {
    roles: {},
    error: 'AI 已在设置中关闭，CalibAgent 需要启用 AI 才能执行'
  })
  assert.equal(disabled.ok, false)
  assert.equal(disabled.code, 'ai-disabled')
})

test('handlePipelineAiChat：透传系统/用户消息并包装当前设置源调用', async () => {
  let captured:
    | {
        runtime: SettingsAiRuntime
        messages: Array<{ role: string; content: string }>
        overrides: Record<string, unknown>
      }
    | undefined
  const stored = {
    calib: { thinking: false, reasoningEffort: 'high' }
  } as unknown as StoredSettings
  const outcome = await handlePipelineAiChat(
    { prompt: '生成发布素材', system: '系统提示', maxTokens: 1234 },
    runtime,
    {
      readSettings: () => stored,
      complete: async (usedRuntime, messages, overrides) => {
        captured = { runtime: usedRuntime, messages, overrides: overrides ?? {} }
        return { ok: true, content: '{"title":"x"}' }
      }
    }
  )
  assert.equal(outcome.ok, true)
  assert.equal((outcome.result as Record<string, unknown>).content, '{"title":"x"}')
  assert.equal(captured?.runtime, runtime)
  assert.deepEqual(captured?.messages, [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: '生成发布素材' }
  ])
  assert.equal(captured?.overrides.maxTokens, 1234)
  assert.equal(captured?.overrides.temperature, 0.2)
  assert.equal(captured?.overrides.timeoutMs, 300000)
  const env = captured?.overrides.env as NodeJS.ProcessEnv
  assert.equal(env.VT_CALIB_LLM_THINKING, '0')
  assert.equal(env.VT_CALIB_LLM_EFFORT, 'high')

  const missingPrompt = await handlePipelineAiChat({ prompt: '   ' }, runtime)
  assert.equal(missingPrompt.ok, false)
  assert.equal(missingPrompt.error?.code, 'invalid-request')
})

test('handlePipelineAiChat：上游 401 / 配置失败返回结构化错误，不泄漏密钥', async () => {
  const stored = {
    calib: { thinking: true, reasoningEffort: 'high' }
  } as unknown as StoredSettings
  const failed = await handlePipelineAiChat(
    { prompt: '生成发布素材' },
    runtime,
    {
      readSettings: () => stored,
      complete: async () => ({
        ok: false,
        code: 'ai-call-failed',
        error: 'HTTP 401: 令牌已过期或验证不正确'
      })
    }
  )
  assert.equal(failed.ok, false)
  assert.equal(failed.error?.code, 'ai-call-failed')
  assert.match(failed.error?.message ?? '', /HTTP 401/)
  assert.doesNotMatch(failed.error?.message ?? '', /settings-secret/)

  const disabled = await handlePipelineAiChat(
    { prompt: '生成发布素材' },
    runtime,
    {
      readSettings: () => stored,
      complete: async () => ({ ok: false, code: 'ai-disabled', error: 'AI 已在设置中关闭' })
    }
  )
  assert.equal(disabled.ok, false)
  assert.equal(disabled.error?.code, 'ai-disabled')
})

test('ai.status 与分发：读取当前设置源的 enabled，非 AI 方法交回原桥', async () => {
  const stored = { calib: {}, ai: { enabled: false } } as unknown as StoredSettings
  assert.deepEqual(pipelineAiStatus({ readSettings: () => stored }), {
    ok: true,
    result: { enabled: false }
  })
  const status = await handlePipelineAiCall('ai.status', {}, runtime, {
    readSettings: () => stored
  })
  assert.deepEqual(status, { ok: true, result: { enabled: false } })

  const unknown = await handlePipelineAiCall('calib.round.start', {}, runtime)
  assert.equal(unknown, null)
})
