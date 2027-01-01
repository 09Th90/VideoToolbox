/**
 * Hermes 校准设置快照构造（纯函数）单测：思考强度优先级、旧 config 回退已移除、
 * hermes.enabled 恒 true、fixEn/report/statsOnly 默认值与透传、片源模式校验。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildHermesSettings,
  resolveEffectiveEffort,
  validateCalibModeKey
} from '../../apps/desktop/src/main/services/hermes-settings'
import type { StoredSettings } from '../../apps/desktop/src/main/services/settings-store'

function stored(calib: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): StoredSettings {
  const base = {
    version: 1,
    ai: { enabled: true, baseUrl: 'https://api.example/v1', secret: 'sk-fixture', textModel: 'main-model' },
    asr: {},
    dirs: {},
    calib: {
      chunkCues: 400,
      maxChars: 60000,
      style: '',
      thinking: true,
      webEnabled: true,
      reasoningEffort: 'medium',
      agentV3: false,
      modeKey: 'bi',
      mediaEnabled: false,
      clusterEnabled: false,
      clusterModels: [],
      ...calib
    },
    hermes: { enabled: true, backgroundReview: true },
    ...extra
  }
  return base as unknown as StoredSettings
}

test('resolveEffectiveEffort：自定义值 trim 后优先于下拉档位，都为空回落 high', () => {
  assert.equal(resolveEffectiveEffort('medium', '  ultra  '), 'ultra')
  assert.equal(resolveEffectiveEffort('high', '   '), 'high')
  assert.equal(resolveEffectiveEffort('low', ''), 'low')
  assert.equal(resolveEffectiveEffort('high', undefined), 'high')
  assert.equal(resolveEffectiveEffort('  ', ''), 'high')
  assert.equal(resolveEffectiveEffort('medium', 123), 'medium')
})

test('buildHermesSettings：自定义思考强度生效，旧 config.calibAdvanced 的 media/cluster 值不再影响输出', () => {
  const result = buildHermesSettings(stored({ reasoningEffort: 'medium' }), {
    calibAdvanced: {
      customReasoningEffort: ' ultra ',
      mediaEnabled: true,
      clusterEnabled: true,
      clusterMembers: 'legacy-a$high, legacy-b',
      maxTokens: 65536
    }
  })
  assert.equal(result.calib.reasoningEffort, 'ultra', 'customReasoningEffort 优先级最高')
  assert.equal(result.calib.mediaEnabled, false, 'config 旧 mediaEnabled 不得覆盖 settings-store')
  assert.equal(result.calib.clusterEnabled, false, 'config 旧 clusterEnabled 不得覆盖 settings-store')
  assert.deepEqual(result.calib.clusterModels, [], 'config 旧 clusterMembers 不得回退成集群成员')
  assert.equal(result.calib.modeKey, 'bi')
  assert.equal(result.ai.textModel, 'main-model')
  assert.equal(result.ai.key, 'sk-fixture')

  const withoutCustom = buildHermesSettings(stored({ reasoningEffort: 'xhigh' }), {
    calibAdvanced: { customReasoningEffort: '' }
  })
  assert.equal(withoutCustom.calib.reasoningEffort, 'xhigh')
})

test('buildHermesSettings：hermes.enabled 恒 true（历史 false 不再阻断），backgroundReview 缺省 true', () => {
  const disabled = buildHermesSettings(
    stored({}, { hermes: { enabled: false, backgroundReview: false } })
  )
  assert.equal(disabled.hermes.enabled, true)
  assert.equal(disabled.hermes.backgroundReview, false)

  const legacyMissing = buildHermesSettings(stored({}, { hermes: {} }))
  assert.equal(legacyMissing.hermes.enabled, true)
  assert.equal(legacyMissing.hermes.backgroundReview, true)
})

test('buildHermesSettings：fixEn/report/statsOnly 缺省 false/true/false，显式值原样透传', () => {
  const legacy = buildHermesSettings(stored({ fixEn: undefined, report: undefined, statsOnly: undefined }))
  assert.equal(legacy.calib.fixEn, false)
  assert.equal(legacy.calib.report, true)
  assert.equal(legacy.calib.statsOnly, false)

  const explicit = buildHermesSettings(stored({ fixEn: true, report: false, statsOnly: true }))
  assert.equal(explicit.calib.fixEn, true)
  assert.equal(explicit.calib.report, false)
  assert.equal(explicit.calib.statsOnly, true)
})

test('buildHermesSettings：集群成员 trim / 去重 / 忽略空项 / 最多 8 个', () => {
  const result = buildHermesSettings(
    stored({ clusterModels: [' a ', 'b', 'a', '', '  ', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 42] })
  )
  assert.deepEqual(result.calib.clusterModels, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
})

test('validateCalibModeKey：目录内值通过，目录外值拒绝并报出取值；缺省回落保存值或 bi', () => {
  assert.deepEqual(validateCalibModeKey(undefined, 'endo-ko'), { ok: true, modeKey: 'endo-ko' })
  assert.deepEqual(validateCalibModeKey('', 'endo-bi'), { ok: true, modeKey: 'endo-bi' })
  assert.deepEqual(validateCalibModeKey('wuwa-ko', 'bi'), { ok: true, modeKey: 'wuwa-ko' })
  assert.deepEqual(validateCalibModeKey('  bi  ', 'endo-ko'), { ok: true, modeKey: 'bi' })
  assert.deepEqual(validateCalibModeKey(undefined, undefined), { ok: true, modeKey: 'bi' })

  const bad = validateCalibModeKey('not-a-real-mode', 'endo-ko')
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.match(bad.error, /未知片源模式：not-a-real-mode/)

  const badSaved = validateCalibModeKey(undefined, 'ko')
  assert.equal(badSaved.ok, false, '保存值非法也必须拒绝，不能静默通过')
})
