
/**
 * CL-2 边界枚举映射单测（纯函数，不启动 Electron / Python）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calibEffortToHermes,
  calibStyleFromHermes,
  calibStyleToHermes,
  normalizeHermesCalibEffort
} from '../../apps/desktop/src/shared/settings-schema'

test('calib 风格双向映射：主仓空串/term-locked/rewrite ↔ Hermes smart/term/rewrite', () => {
  assert.equal(calibStyleToHermes(''), 'smart')
  assert.equal(calibStyleToHermes('term-locked'), 'term')
  assert.equal(calibStyleToHermes('rewrite'), 'rewrite')
  assert.equal(calibStyleToHermes('term'), 'term')
  assert.equal(calibStyleToHermes(undefined), 'smart')
  assert.equal(calibStyleFromHermes('smart'), '')
  assert.equal(calibStyleFromHermes('term'), 'term-locked')
  assert.equal(calibStyleFromHermes('term-locked'), 'term-locked')
  assert.equal(calibStyleFromHermes('rewrite'), 'rewrite')
  assert.equal(calibStyleFromHermes('unknown'), '')
})

test('calib 风格映射往返幂等且不产生第二套 canonical 值', () => {
  for (const style of ['', 'term-locked', 'rewrite'] as const) {
    assert.equal(calibStyleFromHermes(calibStyleToHermes(style)), style)
  }
  for (const style of ['smart', 'term', 'rewrite'] as const) {
    assert.equal(calibStyleToHermes(calibStyleFromHermes(style)), style)
  }
})

test('Hermes 思考档位兼容 none/minimal，canonical 写入保持五档', () => {
  assert.deepEqual(normalizeHermesCalibEffort('none'), { thinking: false, effort: 'low' })
  assert.deepEqual(normalizeHermesCalibEffort('minimal'), { thinking: true, effort: 'low' })
  assert.deepEqual(normalizeHermesCalibEffort('low', false), { thinking: false, effort: 'low' })
  assert.deepEqual(normalizeHermesCalibEffort('medium'), { thinking: true, effort: 'medium' })
  assert.deepEqual(normalizeHermesCalibEffort('极高'), { thinking: true, effort: 'xhigh' })
  assert.deepEqual(normalizeHermesCalibEffort('unknown-level'), { thinking: true, effort: 'high' })
  assert.deepEqual(normalizeHermesCalibEffort('', false, 'medium'), { thinking: false, effort: 'medium' })
  for (const level of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
    assert.equal(calibEffortToHermes(level), level)
  }
})
