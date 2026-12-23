
/**
 * 模型自动识别服务测试（ZCode 化 M4）：纯 Node + tsx，不出真实网络。
 *
 * 覆盖：
 * 1. /models metadata 解析（context_length / reasoning_efforts）→ source=endpoint；
 * 2. 端点有列表但无 metadata / 请求失败 / 空列表 → source=fallback 明示 + 兜底表；
 * 3. SSRF 闸：私网 / 本机 / 链路本地 / 非 http(s) 拒绝；白名单不豁免内网 IP；
 * 4. 错误 redact：密钥明文不进 result.error；
 * 5. 单飞 + 缓存：同 base 并发只打一次端点；
 * 6. 上下文解析：手动覆盖 > 发现快照（同模型）> 启发兜底（readCalibContextTokens）。
 *
 * 运行：npm run test:settings:discover
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  checkDiscoverUrl,
  discoverAiModels,
  resetDiscoverCache
} from '../../apps/desktop/src/main/services/ai-discover'
import {
  readCalibAiRoles,
  readCalibContextTokens,
  resolveCalibMaxOutputTokens
} from '../../apps/desktop/src/main/services/calib-ai-config'
import {
  applySettingsRequest,
  invalidateSettingsStore,
  readSettingsStore,
  writeAiDiscovered
} from '../../apps/desktop/src/main/services/settings-store'
import { fallbackCaps, recommendOutputTokens } from '../../apps/desktop/src/shared/ai-model-caps'
import { contextLabel } from '../../apps/desktop/src/renderer/src/features/settings/schema/context-label'

function tempStore(): { root: string; restore: () => void } {
  const cwd = process.cwd()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ai-discover-'))
  process.chdir(root)
  invalidateSettingsStore()
  resetDiscoverCache()
  return {
    root,
    restore: () => {
      process.chdir(cwd)
      invalidateSettingsStore()
      resetDiscoverCache()
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

const BASE = 'https://stub.example/v1'

test('metadata 优先：context_length + reasoning_efforts → source=endpoint', async () => {
  const store = tempStore()
  try {
    applySettingsRequest({ ai: { baseUrl: BASE, textModel: 'glm-4.7', secret: 'sk-disc-0123456789' } })
    let calls = 0
    const result = await discoverAiModels(
      {},
      {
        fetchImpl: async (url, init) => {
          calls += 1
          assert.equal(url, `${BASE}/models`)
          assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer sk-disc-0123456789')
          return jsonResponse({
            data: [
              { id: 'glm-4.7', context_length: 200000, reasoning_efforts: ['high', 'xhigh', 'max'] },
              { id: 'glm-4.7-flash' }
            ]
          })
        }
      }
    )
    assert.equal(calls, 1)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'endpoint')
    assert.equal(result.models.length, 2)
    assert.equal(result.discovered?.contextTokens, 200000)
    assert.deepEqual(result.discovered?.efforts, ['high', 'xhigh', 'max'])
    assert.equal(readSettingsStore().ai.discovered?.source, 'endpoint')
  } finally {
    store.restore()
  }
})

test('端点无 metadata / 失败 / 空列表 → fallback 明示，不假装端点识别', async () => {
  const store = tempStore()
  try {
    applySettingsRequest({ ai: { baseUrl: BASE, textModel: 'deepseek-chat' } })
    const noMeta = await discoverAiModels({}, { fetchImpl: async () => jsonResponse({ data: [{ id: 'deepseek-chat' }] }) })
    assert.equal(noMeta.ok, true)
    assert.equal(noMeta.source, 'fallback')
    assert.equal(noMeta.discovered?.contextTokens, 128000)
    // deepseek-chat 未收录官方 reasoning_effort 档位文档，不猜测档位。
    assert.deepEqual(noMeta.discovered?.efforts, [])

    resetDiscoverCache()
    const failed = await discoverAiModels({}, { fetchImpl: async () => jsonResponse({ error: 'nope' }, 401) })
    assert.equal(failed.ok, true)
    assert.equal(failed.source, 'fallback')
    assert.ok(failed.error?.includes('401'))
    assert.ok(failed.models.some((item) => item.id === 'deepseek-reasoner'))

    resetDiscoverCache()
    const empty = await discoverAiModels({}, { fetchImpl: async () => jsonResponse({ data: [] }) })
    assert.equal(empty.source, 'fallback')
  } finally {
    store.restore()
  }
})

test('SSRF 闸：私网 / 本机 / 链路本地 / 非 http(s) 拒绝；白名单不豁免内网 IP', () => {
  for (const url of [
    'http://127.0.0.1:8080/v1',
    'http://10.0.0.5/v1',
    'http://192.168.1.7/v1',
    'http://172.16.0.9/v1',
    'http://169.254.169.254/latest',
    'http://[::1]/v1',
    'http://localhost/v1',
    'http://box.local/v1',
    'ftp://example.com/v1'
  ]) {
    const guard = checkDiscoverUrl(url, {})
    assert.equal(guard.ok, false, url)
  }
  // 白名单豁免名字启发，但不豁免内网 IP 字面量
  assert.equal(checkDiscoverUrl('http://localhost/v1', { VT_AI_DISCOVER_ALLOW: 'localhost' }).ok, true)
  assert.equal(checkDiscoverUrl('http://127.0.0.1/v1', { VT_AI_DISCOVER_ALLOW: '127.0.0.1' }).ok, false)
  assert.equal(checkDiscoverUrl('https://api.deepseek.com', {}).ok, true)
})

test('SSRF 拒绝走 discover 入口：ok=false 且不出网', async () => {
  const store = tempStore()
  try {
    applySettingsRequest({ ai: { baseUrl: 'http://127.0.0.1:9/v1', textModel: 'x' } })
    let calls = 0
    const result = await discoverAiModels({}, { fetchImpl: async () => { calls += 1; return jsonResponse({}) } })
    assert.equal(result.ok, false)
    assert.equal(calls, 0)
    assert.ok(result.error?.includes('SSRF'))
  } finally {
    store.restore()
  }
})

test('错误 redact：密钥明文不进 result.error', async () => {
  const store = tempStore()
  try {
    const secret = 'sk-redact-abcdef0123456789'
    applySettingsRequest({ ai: { baseUrl: BASE, textModel: 'glm-4.7', secret } })
    const result = await discoverAiModels(
      {},
      { fetchImpl: async () => { throw new Error(`connect failed auth=${secret}`) } }
    )
    assert.equal(result.source, 'fallback')
    assert.ok(result.error)
    assert.ok(!result.error.includes(secret))
  } finally {
    store.restore()
  }
})

test('单飞 + 60s 缓存：同 base 并发与连点只打一次端点', async () => {
  const store = tempStore()
  try {
    applySettingsRequest({ ai: { baseUrl: BASE, textModel: 'glm-4.7' } })
    let calls = 0
    const deps = {
      fetchImpl: async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 20))
        return jsonResponse({ data: [{ id: 'glm-4.7', context_window: 128000 }] })
      }
    }
    const [a, b] = await Promise.all([discoverAiModels({}, deps), discoverAiModels({}, deps)])
    assert.equal(calls, 1)
    assert.equal(a.source, 'endpoint')
    assert.equal(b.source, 'endpoint')
    const c = await discoverAiModels({}, deps)
    assert.equal(calls, 1)
    assert.equal(c.source, 'endpoint')
  } finally {
    store.restore()
  }
})

test('上下文解析：手动覆盖 > 发现快照（同模型）> 启发兜底', async () => {
  const store = tempStore()
  try {
    applySettingsRequest({ ai: { baseUrl: BASE, textModel: 'glm-4.7' } })
    // 无发现快照 → 启发兜底 200K
    assert.equal(readCalibContextTokens({ env: {} }), 200000)
    await discoverAiModels(
      {},
      { fetchImpl: async () => jsonResponse({ data: [{ id: 'glm-4.7', context_length: 160000 }] }) }
    )
    assert.equal(readCalibContextTokens({ env: {} }), 160000)
    // 换模型且未重新发现 → 回落启发兜底（不沿用旧模型窗口）
    applySettingsRequest({ ai: { textModel: 'deepseek-chat' } })
    assert.equal(readCalibContextTokens({ env: {} }), 128000)
    // 手动覆盖优先
    applySettingsRequest({ ai: { contextTokens: 64000 } })
    assert.equal(readCalibContextTokens({ env: {} }), 64000)
    // env 门禁覆盖口优先于手动
    assert.equal(readCalibContextTokens({ env: { VT_CALIB_CONTEXT_TOKENS: '32000' } }), 32000)
  } finally {
    store.restore()
  }
})

test('长上下文系列：auto 自动匹配模型最大上下文（deepseek-v4/v4.1、glm-5、qwen3.6+/qwen4）', () => {
  assert.equal(fallbackCaps('deepseek-v4.1-flash-1214').contextTokens, 1_000_000)
  assert.equal(fallbackCaps('deepseek-v4-pro').contextTokens, 1_000_000)
  assert.equal(fallbackCaps('deepseek-chat').contextTokens, 128_000)
  assert.equal(fallbackCaps('glm-5.4').contextTokens, 1_048_576)
  assert.equal(fallbackCaps('glm-5.3').contextTokens, 1_048_576)
  assert.equal(fallbackCaps('glm-4.7').contextTokens, 200_000)
  assert.equal(fallbackCaps('qwen3.8-max').contextTokens, 1_000_000)
  assert.equal(fallbackCaps('qwen4-max').contextTokens, 1_000_000)
  assert.equal(fallbackCaps('qwen-max').contextTokens, 128_000)
  // 展示文案：1M 系列不再显示成 1000K / 裸数字
  assert.equal(contextLabel(1_000_000), '1M')
  assert.equal(contextLabel(1_048_576), '1M')
  assert.equal(contextLabel(128_000), '128K')
})

test('自动模式跟随当前兜底表：旧 fallback 快照不钉死，端点 metadata 仍优先', async () => {
  const store = tempStore()
  try {
    applySettingsRequest({ ai: { baseUrl: BASE, textModel: 'deepseek-v4.1-flash-1214', contextTokens: 0 } })
    // 旧模型的 fallback 快照（128K）不影响当前模型
    writeAiDiscovered({
      model: 'deepseek-v4.1-flash-1017',
      contextTokens: 128000,
      efforts: ['low', 'medium', 'high'],
      source: 'fallback',
      at: '2026-12-19T13:43:37.076Z',
      models: [{ id: 'deepseek-v4.1-flash-1214' }]
    })
    assert.equal(readCalibContextTokens({ env: {} }), 1_000_000)

    // 同模型但 source=fallback 的旧快照同样不沿用，按当前兜底表重算
    writeAiDiscovered({
      model: 'deepseek-v4.1-flash-1214',
      contextTokens: 128000,
      efforts: ['low', 'medium', 'high'],
      source: 'fallback',
      at: '2026-12-19T13:43:37.076Z',
      models: [{ id: 'deepseek-v4.1-flash-1214' }]
    })
    assert.equal(readCalibContextTokens({ env: {} }), 1_000_000)

    // 端点确实返回 metadata 时，仍以端点为准
    resetDiscoverCache()
    const endpoint = await discoverAiModels(
      {},
      { fetchImpl: async () => jsonResponse({ data: [{ id: 'deepseek-v4.1-flash-1214', context_length: 512000 }] }) }
    )
    assert.equal(endpoint.source, 'endpoint')
    assert.equal(readCalibContextTokens({ env: {} }), 512000)

    // 端点只有模型列表、没有 metadata → fallback 记录也按模型表给 1M
    resetDiscoverCache()
    const noMeta = await discoverAiModels(
      {},
      { fetchImpl: async () => jsonResponse({ data: [{ id: 'deepseek-v4.1-flash-1214' }] }) }
    )
    assert.equal(noMeta.source, 'fallback')
    assert.equal(noMeta.discovered?.contextTokens, 1_000_000)
  } finally {
    store.restore()
  }
})

test('输出上限自动匹配：模型最大输出（deepseek-v4.1 393216）+ 端点 metadata 优先 + 手动覆盖优先', async () => {
  const store = tempStore()
  try {
    applySettingsRequest({ ai: { baseUrl: BASE, textModel: 'deepseek-v4.1-flash-1214', contextTokens: 0 } })
    // 无发现快照 → 兜底表模型最大输出 393216（不再被 32768 钳制）
    assert.equal(resolveCalibMaxOutputTokens({ env: {}, manualMaxTokens: 0 }), 393_216)
    assert.equal(recommendOutputTokens('deepseek-v4.1-flash-1214'), 393_216)
    assert.equal(recommendOutputTokens('glm-5.4'), 131_072)
    assert.equal(recommendOutputTokens('qwen4-max'), 262_144)
    assert.equal(recommendOutputTokens('qwen3.8-flash'), 131_072)
    assert.equal(recommendOutputTokens('deepseek-chat'), 32_768)

    // 手动覆盖优先；超绝对上限夹到 1M
    assert.equal(resolveCalibMaxOutputTokens({ env: {}, manualMaxTokens: 65536 }), 65_536)
    assert.equal(resolveCalibMaxOutputTokens({ env: {}, manualMaxTokens: 2_000_000 }), 1_048_576)

    // 端点返回 max_output_tokens → source=endpoint，快照保留 maxOutputTokens 并优先于兜底表
    resetDiscoverCache()
    const endpoint = await discoverAiModels(
      {},
      {
        fetchImpl: async () =>
          jsonResponse({ data: [{ id: 'deepseek-v4.1-flash-1214', max_output_tokens: 262144 }] })
      }
    )
    assert.equal(endpoint.source, 'endpoint')
    assert.equal(endpoint.models.find((m) => m.id === 'deepseek-v4.1-flash-1214')?.maxOutputTokens, 262144)
    assert.equal(
      readSettingsStore().ai.discovered?.models[0]?.maxOutputTokens,
      262144,
      '快照落盘不得丢 maxOutputTokens'
    )
    assert.equal(resolveCalibMaxOutputTokens({ env: {}, manualMaxTokens: 0 }), 262_144)

    // 换模型且未重新发现 → 回落兜底表（不沿用旧模型输出上限）
    applySettingsRequest({ ai: { textModel: 'qwen3.8-flash' } })
    assert.equal(resolveCalibMaxOutputTokens({ env: {}, manualMaxTokens: 0 }), 131_072)

    // env 门禁覆盖口优先于手动
    assert.equal(
      resolveCalibMaxOutputTokens({ env: { VT_CALIB_LLM_MAX_TOKENS: '8192' }, manualMaxTokens: 65536 }),
      8192
    )
  } finally {
    store.restore()
  }
})

test('ai.contextTokens 补丁校验：整数 0–2000000；ai.discovered 不可补丁', async () => {
  const store = tempStore()
  try {
    const { patchSettings } = await import('../../apps/desktop/src/main/services/settings')
    const ok = await patchSettings({ ai: { contextTokens: 128000 } })
    assert.equal(ok.ok, true)
    assert.ok(ok.changed?.includes('ai.contextTokens'))
    const bad = await patchSettings({ ai: { contextTokens: -5 } })
    assert.equal(bad.ok, false)
    const readonly = await patchSettings({ ai: { discovered: { model: 'x' } } as never })
    assert.equal(readonly.ok, false)
  } finally {
    store.restore()
  }
})

test('校准角色思考强度：按当前模型官方文档映射，不再把 xhigh/max 压成 high', () => {
  const store = tempStore()
  try {
    applySettingsRequest({
      ai: {
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        textModel: 'deepseek-v4.1-flash-1214',
        secret: 'sk-test-0123456789'
      }
    })
    assert.equal(
      readCalibAiRoles({ env: { VT_CALIB_REASONING_EFFORT: 'max', VT_CALIB_THINKING: '1' } }).roles.proposer
        ?.reasoningEffort,
      'max'
    )
    assert.equal(
      readCalibAiRoles({ env: { VT_CALIB_REASONING_EFFORT: 'xhigh', VT_CALIB_THINKING: '1' } }).roles.proposer
        ?.reasoningEffort,
      'high'
    )

    // 换模型后同一份设置值按新模型文档映射：Qwen3.8 的 high 落到 xhigh。
    applySettingsRequest({ ai: { textModel: 'qwen3.8-flash' } })
    assert.equal(
      readCalibAiRoles({ env: { VT_CALIB_REASONING_EFFORT: 'high', VT_CALIB_THINKING: '1' } }).roles.proposer
        ?.reasoningEffort,
      'xhigh'
    )

    // 未收录档位的模型不下发 reasoning_effort，避免端点 400。
    applySettingsRequest({ ai: { textModel: 'qwen3.7-plus' } })
    assert.equal(
      readCalibAiRoles({ env: { VT_CALIB_REASONING_EFFORT: 'max', VT_CALIB_THINKING: '1' } }).roles.proposer
        ?.reasoningEffort,
      undefined
    )
  } finally {
    store.restore()
  }
})