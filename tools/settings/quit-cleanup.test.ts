// @version 4.26.0

import assert from 'node:assert/strict'
import test from 'node:test'

import { createQuitCleanup } from '../../apps/desktop/src/main/services/quit-cleanup'

test('createQuitCleanup 幂等：多次调用只执行一次', async () => {
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const cleanup = createQuitCleanup([
    async () => {
      calls += 1
      await gate
    }
  ])
  const first = cleanup()
  const second = cleanup()
  assert.equal(first, second)
  release()
  await Promise.all([first, second])
  await cleanup()
  assert.equal(calls, 1)
})

test('单任务同步抛错不影响其它任务收口', async () => {
  const done: string[] = []
  const cleanup = createQuitCleanup([
    () => {
      done.push('sync-throw')
      throw new Error('boom')
    },
    () => {
      done.push('sync-ok')
    },
    async () => {
      done.push('async-ok')
    }
  ])
  await cleanup()
  assert.deepEqual(done.sort(), ['async-ok', 'sync-ok', 'sync-throw'])
})

test('全局超时兜底：卡住的任务不会阻断退出', async () => {
  const started = Date.now()
  const cleanup = createQuitCleanup([() => new Promise<void>(() => {})], 30)
  await cleanup()
  assert.ok(Date.now() - started >= 20)
  assert.ok(Date.now() - started < 1000)
})