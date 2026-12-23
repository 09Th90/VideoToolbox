
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COOKIE_BROWSERS,
  DECISION_ENDPOINTS,
  clampCalibTokens,
  clampConcurrency,
  collectDecisionMode,
  cookieRowsOf,
  decisionEnabledOf,
  normalizeV2Patch,
  validateV2Patch
} from '../../apps/desktop/src/shared/settings-v2'

test('决策模式：总闸关一律落 off，开则保留下拉档位', () => {
  assert.equal(collectDecisionMode(false, 'shadow'), 'off')
  assert.equal(collectDecisionMode(false, 'auto'), 'off')
  assert.equal(collectDecisionMode(true, 'shadow'), 'shadow')
  assert.equal(collectDecisionMode(true, 'assist'), 'assist')
  assert.equal(collectDecisionMode(true, 'auto'), 'auto')
})

test('Jev 总闸读取：有键看键，无键由 decision_mode 推导', () => {
  assert.equal(decisionEnabledOf({ enabled: true, mode: 'off' }), true)
  assert.equal(decisionEnabledOf({ enabled: false, mode: 'auto' }), false)
  assert.equal(decisionEnabledOf({ mode: 'off' }), false)
  assert.equal(decisionEnabledOf({ mode: 'shadow' }), true)
  assert.equal(decisionEnabledOf({}), true, '缺省按 shadow 处理')
})

test('并发夹取与 Python 一致：1–6，越界夹取不报错', () => {
  assert.equal(clampConcurrency(0), 1)
  assert.equal(clampConcurrency(9), 6)
  assert.equal(clampConcurrency(3), 3)
  assert.equal(clampConcurrency(3.9), 3)
  assert.equal(clampConcurrency('4'), 4)
  assert.equal(clampConcurrency('abc', 2), 2)
})

test('token 预算夹取：输入下限 32768，输出 0=自动、手动下限 512、上限 1M', () => {
  assert.deepEqual(clampCalibTokens({ contextTokens: 1000, maxTokens: 100 }), {
    contextTokens: 32768,
    maxTokens: 512
  })
  assert.deepEqual(clampCalibTokens({ contextTokens: 9999999, maxTokens: 9999999 }), {
    contextTokens: 1048576,
    maxTokens: 1048576
  })
  assert.deepEqual(clampCalibTokens({ contextTokens: 1000000, maxTokens: 65536 }), {
    contextTokens: 1000000,
    maxTokens: 65536
  })
  assert.deepEqual(clampCalibTokens({ contextTokens: 1000000, maxTokens: 0 }), {
    contextTokens: 1000000,
    maxTokens: 0
  })
  assert.deepEqual(clampCalibTokens({}), { contextTokens: 128000, maxTokens: 0 })
})

test('Cookie 行显隐：browser/file/guest/auto 各自对应', () => {
  assert.deepEqual(cookieRowsOf('browser'), { browser: true, file: false, guest: false })
  assert.deepEqual(cookieRowsOf('file'), { browser: false, file: true, guest: false })
  assert.deepEqual(cookieRowsOf('guest'), { browser: false, file: false, guest: true })
  assert.deepEqual(cookieRowsOf('auto'), { browser: true, file: true, guest: false })
})

test('v2 补丁校验：未知字段 / 未知分区 / 类型错 / 枚举越界都要报', () => {
  assert.deepEqual(validateV2Patch({ decision: { enabled: true, mode: 'auto', baseUrl: '' } }), [])

  const unknownField = validateV2Patch({ decision: { enabled: true, mode: 'auto', baseUrl: '', extra: 1 } })
  assert.equal(unknownField[0]?.code, 'unknown-field')
  assert.equal(unknownField[0]?.field, 'decision.extra')

  const unknownSection = validateV2Patch({ nope: {} })
  assert.equal(unknownSection[0]?.code, 'unknown-section')

  const badType = validateV2Patch({ downloads: { maxConcurrent: 'many' } })
  assert.equal(badType[0]?.code, 'invalid-type')

  const badEnum = validateV2Patch({ decision: { mode: 'off' } })
  assert.equal(badEnum[0]?.code, 'invalid-enum', 'off 只能由总闸表达，不能直接写')

  const badBrowser = validateV2Patch({ downloads: { cookieBrowser: 'ie' } })
  assert.equal(badBrowser[0]?.code, 'invalid-enum')

  const badEndpoint = validateV2Patch({ decision: { baseUrl: 'https://example.com/v1' } })
  assert.equal(badEndpoint[0]?.code, 'invalid-enum')

  for (const endpoint of DECISION_ENDPOINTS) {
    assert.deepEqual(validateV2Patch({ decision: { baseUrl: endpoint } }), [])
  }
  for (const browser of COOKIE_BROWSERS) {
    assert.deepEqual(validateV2Patch({ downloads: { cookieBrowser: browser } }), [])
  }
})

test('normalizeV2Patch 只夹取已声明数值，不动其它字段', () => {
  const base = {
    downloads: { maxConcurrent: 2, cookieMode: 'auto' as const, cookieBrowser: 'chrome' as const, cookieFile: '' },
    calibAdvanced: {
      contextTokens: 1000000,
      maxTokens: 65536,
      mediaEnabled: false,
      thinkRounds: 0,
      clusterEnabled: false,
      clusterSubModel: '',
      clusterMaxConcurrency: 0,
      clusterMembers: '',
      clusterRounds: 1,
      customReasoningEffort: ''
    }
  }
  const out = normalizeV2Patch(
    {
      downloads: { maxConcurrent: 99 },
      calibAdvanced: {
        thinkRounds: 999,
        clusterRounds: 0,
        clusterSubModel: '  deepseek-v4.1-flash-1214$high  ',
        clusterMaxConcurrency: 99
      }
    },
    base
  ) as Record<string, any>
  assert.equal(out.downloads.maxConcurrent, 6)
  assert.equal(out.calibAdvanced.thinkRounds, 64)
  assert.equal(out.calibAdvanced.clusterRounds, 0)
  const roundsHigh = normalizeV2Patch({ calibAdvanced: { clusterRounds: 99 } }, base) as Record<string, any>
  assert.equal(roundsHigh.calibAdvanced.clusterRounds, 5)
  const roundsLow = normalizeV2Patch({ calibAdvanced: { clusterRounds: -3 } }, base) as Record<string, any>
  assert.equal(roundsLow.calibAdvanced.clusterRounds, 0)
  assert.equal(out.calibAdvanced.clusterSubModel, 'deepseek-v4.1-flash-1214$high')
  assert.equal(out.calibAdvanced.clusterMaxConcurrency, 8)
  assert.equal(out.calibAdvanced.maxTokens, 65536, '未提交的输出上限保留基线值（65536 已在 512–1048576 合法区间内）')
})

test('集群子模型与并发上限：类型校验、上下界夹取', () => {
  assert.deepEqual(validateV2Patch({ calibAdvanced: { clusterSubModel: 'model$high', clusterMaxConcurrency: 6 } }), [])
  assert.equal(
    validateV2Patch({ calibAdvanced: { clusterSubModel: 123 } })[0]?.field,
    'calibAdvanced.clusterSubModel'
  )
  assert.equal(
    validateV2Patch({ calibAdvanced: { clusterMaxConcurrency: 'many' } })[0]?.field,
    'calibAdvanced.clusterMaxConcurrency'
  )
  assert.deepEqual(validateV2Patch({ calibAdvanced: { customReasoningEffort: 'ultra' } }), [])
  assert.equal(
    validateV2Patch({ calibAdvanced: { customReasoningEffort: 123 } })[0]?.field,
    'calibAdvanced.customReasoningEffort'
  )
  const base = {
    downloads: { maxConcurrent: 2, cookieMode: 'auto' as const, cookieBrowser: 'chrome' as const, cookieFile: '' },
    calibAdvanced: {
      contextTokens: 1000000,
      maxTokens: 65536,
      mediaEnabled: false,
      thinkRounds: 0,
      clusterEnabled: false,
      clusterSubModel: '',
      clusterMaxConcurrency: 0,
      clusterMembers: '',
      clusterRounds: 1,
      customReasoningEffort: ''
    }
  }
  const low = normalizeV2Patch({ calibAdvanced: { clusterMaxConcurrency: -3 } }, base) as Record<string, any>
  assert.equal(low.calibAdvanced.clusterMaxConcurrency, 0)
  const high = normalizeV2Patch({ calibAdvanced: { clusterMaxConcurrency: 4.9 } }, base) as Record<string, any>
  assert.equal(high.calibAdvanced.clusterMaxConcurrency, 4)
  const trimmed = normalizeV2Patch(
    { calibAdvanced: { customReasoningEffort: '  ultra  ' } },
    base
  ) as Record<string, any>
  assert.equal(trimmed.calibAdvanced.customReasoningEffort, 'ultra')
})
