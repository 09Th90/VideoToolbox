// @version 4.22.5

import assert from 'node:assert/strict'
import test from 'node:test'
import { WorkflowStateMachine } from '../../packages/calib-workflow/src/state-machine'
import { normalizeCueText } from '../../packages/calib-workflow/src/llm-proposer'

test('重放旧 run 无 live chunk：PLAN 可以直接进入 CONSISTENCY', () => {
  const machine = new WorkflowStateMachine()
  machine.enter('PLAN')
  assert.equal(machine.enter('CONSISTENCY'), 'CONSISTENCY')
  assert.equal(machine.enter('MERGE'), 'MERGE')
})

test('normalizeCueText 保留源行 >> 说话人前缀', () => {
  const source = ['>> 我们希望他们来']
  assert.equal(normalizeCueText(source, '我们希望他们来'), '>> 我们希望他们来')
})

test('normalizeCueText 不破坏英文参考行', () => {
  const source = ['English line', '中文一句']
  assert.equal(normalizeCueText(source, '中文一句'), 'English line\n中文一句')
})
