import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveBudgetMs } from '../../apps/agent-host/src/calib/budget'

/** budgetMs 解析优先级：VT_CALIB_BUDGET_MS > config.budgetMs > preset.budget.budgetMs。 */
test('resolveBudgetMs：优先级 env > config > preset', () => {
  assert.equal(resolveBudgetMs(480000, 600000, '900000'), 900000)
  assert.equal(resolveBudgetMs(480000, 600000, ''), 600000)
  assert.equal(resolveBudgetMs(480000, 600000, undefined), 600000)
  assert.equal(resolveBudgetMs(480000, undefined, undefined), 480000)
})

test('resolveBudgetMs：非法/非正数忽略并回退下一级', () => {
  for (const bad of ['abc', '0', '-5', 'NaN', 'Infinity', ' ']) {
    assert.equal(resolveBudgetMs(480000, undefined, bad), 480000, `env=${bad} 应回退 preset`)
    assert.equal(resolveBudgetMs(480000, 600000, bad), 600000, `env=${bad} 应回退 config`)
  }
  assert.equal(resolveBudgetMs(480000, 0, undefined), 480000)
  assert.equal(resolveBudgetMs(480000, -1, undefined), 480000)
  assert.equal(resolveBudgetMs(480000, 12345.9, undefined), 12345)
  assert.equal(resolveBudgetMs(undefined, undefined, undefined), undefined)
})