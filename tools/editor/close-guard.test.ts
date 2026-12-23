/**
 * 关窗确认全局存储（renderer/app/close-guard）单元测试。
 *
 * 回归背景：点 × 关闭失败——未保存拦截的确认框曾挂在编辑页内部，切到其它页后
 * `.page:not(.active)` 是 display:none，对话框跟着消失，而 beforeunload 依旧拦着
 * 关窗，用户看到的就是「点 × 没反应」。现在请求交给壳层（App）渲染，这里锁住
 * 存储的订阅 / 取消 / 确认语义。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  confirmCloseGuard,
  dismissCloseGuard,
  getCloseGuardSnapshot,
  requestCloseGuard,
  subscribeCloseGuard
} from '../../apps/desktop/src/renderer/src/app/close-guard'

test('close-guard：request 写入快照并通知订阅者，dismiss 清空', () => {
  assert.equal(getCloseGuardSnapshot(), null)
  let notified = 0
  const off = subscribeCloseGuard(() => {
    notified += 1
  })
  try {
    const confirm = () => {}
    requestCloseGuard({ label: '关闭窗口将丢弃未保存改动', confirm })
    assert.equal(notified, 1)
    assert.equal(getCloseGuardSnapshot()?.label, '关闭窗口将丢弃未保存改动')

    dismissCloseGuard()
    assert.equal(notified, 2)
    assert.equal(getCloseGuardSnapshot(), null)

    // 已关闭时重复 dismiss 是空操作，不再通知
    dismissCloseGuard()
    assert.equal(notified, 2)
  } finally {
    off()
  }
})

test('close-guard：连点 × 只保留最新一条请求；确认后先收起再执行 confirm', () => {
  const calls: string[] = []
  requestCloseGuard({ label: '第一次', confirm: () => calls.push('first') })
  requestCloseGuard({ label: '第二次', confirm: () => calls.push('second') })
  assert.equal(getCloseGuardSnapshot()?.label, '第二次')

  let notified = 0
  const off = subscribeCloseGuard(() => {
    notified += 1
  })
  try {
    confirmCloseGuard()
    assert.deepEqual(calls, ['second'], '只执行最新请求的确认动作')
    assert.equal(getCloseGuardSnapshot(), null, '确认后确认框立即收起')
    assert.equal(notified, 1)

    confirmCloseGuard()
    assert.deepEqual(calls, ['second'], '空快照下确认是空操作')
    assert.equal(notified, 1)
  } finally {
    off()
  }
})

test('close-guard：取消订阅后不再收到通知', () => {
  let notified = 0
  const off = subscribeCloseGuard(() => {
    notified += 1
  })
  off()
  requestCloseGuard({ label: 'x', confirm: () => {} })
  assert.equal(notified, 0)
  dismissCloseGuard()
})