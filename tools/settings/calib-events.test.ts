import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldClaimEvent } from '../../apps/desktop/src/renderer/src/features/subtitle/calib-events'

test('当前无作业：第一条非作废事件可认领（早到事件早于 start 返回值）', () => {
  assert.equal(shouldClaimEvent('job-1', null, new Set()), true)
  assert.equal(shouldClaimEvent('', null, new Set()), false, '空 jobId 不得认领')
})

test('已有当前作业：只接受同一 jobId 的事件', () => {
  assert.equal(shouldClaimEvent('job-1', 'job-1', new Set()), true)
  assert.equal(shouldClaimEvent('job-2', 'job-1', new Set()), false)
})

test('作废/旧作业的迟到事件即使当前为空也不认领、不写入', () => {
  const ignored = new Set(['job-old'])
  assert.equal(shouldClaimEvent('job-old', null, ignored), false)
  assert.equal(shouldClaimEvent('job-old', 'job-new', ignored), false)
  assert.equal(shouldClaimEvent('job-new', null, ignored), true)
})

test('模拟重开一轮：旧作业已加入忽略集后其迟到 done/log 被忽略，新作业事件正常接收', () => {
  const ignored = new Set<string>()
  let current: string | null = 'job-1'
  // 开始新作业前作废旧 job-1 并清空当前
  ignored.add(current)
  current = null
  // job-1 迟到日志
  assert.equal(shouldClaimEvent('job-1', current, ignored), false)
  assert.equal(current, null)
  // job-2 首个事件认领
  assert.equal(shouldClaimEvent('job-2', current, ignored), true)
  current = 'job-2'
  assert.equal(shouldClaimEvent('job-2', current, ignored), true)
  assert.equal(shouldClaimEvent('job-1', current, ignored), false)
})
