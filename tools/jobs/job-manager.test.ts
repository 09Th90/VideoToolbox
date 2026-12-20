/**
 * JobManager 纯 Node 单测（不启动 Electron / Python）。
 * 运行：node --import tsx --test tools/jobs/job-manager.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  JobManager,
  handleJobCommand,
  type JobContext,
  type JobOutcomeInfo,
  type JobRunner,
  type JobSubmitSpec
} from '../../apps/desktop/src/main/services/jobs/job-manager'
import type { JobEvent, JobSnapshot } from '../../apps/desktop/src/shared/job-contract'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

function successOutcome(summary = ''): JobOutcomeInfo {
  return { status: 'succeeded', summary }
}

test('JobManager: 提交-运行-成功并按池并发 FIFO', async () => {
  const events: JobEvent[] = []
  const manager = new JobManager({
    pools: { demo: 1 },
    emit: (event) => events.push(event),
    progressThrottleMs: 0
  })
  const gates = [deferred<string>(), deferred<string>()]
  const started: string[] = []
  const makeSpec = (id: string, index: number): JobSubmitSpec<string> => ({
    id,
    kind: 'download',
    title: `任务 ${id}`,
    pool: 'demo',
    createRunner: (): JobRunner<string> => ({
      start: async (ctx) => {
        started.push(id)
        ctx.report({ stage: '下载', progress: 10 })
        return gates[index].promise
      },
      outcome: (result) => successOutcome(result)
    })
  })
  const first = manager.submit(makeSpec('a', 0))
  const second = manager.submit(makeSpec('b', 1))

  assert.deepEqual(started, ['a'])
  assert.equal(manager.getSnapshot('b')?.status, 'queued')
  gates[0].resolve('first-result')
  const c1 = await first.completion
  assert.equal(c1.status, 'succeeded')
  assert.equal(c1.result, 'first-result')
  await waitFor(() => started.includes('b'))
  gates[1].resolve('second-result')
  const c2 = await second.completion
  assert.equal(c2.status, 'succeeded')
  assert.equal(c2.result, 'second-result')
  assert.equal(manager.getSnapshot('a')?.resultSummary, 'first-result')
  assert.ok(events.some((e) => e.snapshot.id === 'b' && e.snapshot.status === 'queued'))
  assert.ok(events.some((e) => e.snapshot.id === 'b' && e.snapshot.status === 'running'))
  assert.ok(events.at(-1)?.snapshot.finishedAt)
  manager.dispose()
})

test('JobManager: 重复 id 拒绝，非法 pool/空 command 处理', async () => {
  const manager = new JobManager({ pools: { demo: 1 } })
  manager.submit({
    id: 'dup',
    kind: 'download',
    title: 'one',
    pool: 'demo',
    createRunner: () => ({
      start: async () => 'ok',
      outcome: () => successOutcome()
    })
  })
  assert.throws(() => {
    manager.submit({
      id: 'dup',
      kind: 'download',
      title: 'two',
      pool: 'demo',
      createRunner: () => ({ start: async () => 1, outcome: () => successOutcome() })
    })
  }, /已存在/)

  const invalid = await handleJobCommand(manager, { action: 'cancel', jobId: '   ' })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.error.code, 'invalid-request')

  const missing = await handleJobCommand(manager, { action: 'get', jobId: 'nope' })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.error.code, 'not-found')

  const listed = await handleJobCommand(manager, { action: 'list' })
  assert.equal(listed.ok, true)
  if (listed.ok && 'jobs' in listed) assert.equal(listed.jobs.length, 1)
  manager.dispose()
})

test('JobManager: 排队取消直接终态且不启动 runner；运行取消优先并忽略迟到进度', async () => {
  const manager = new JobManager({ pools: { demo: 1 }, progressThrottleMs: 0 })
  const gate = deferred<string>()
  const started: string[] = []
  let cancelCalls = 0
  let aborted = false
  const first = manager.submit({
    id: 'run',
    kind: 'split',
    title: '运行中',
    pool: 'demo',
    capabilities: { pause: true, retry: true },
    createRunner: (): JobRunner<string> => ({
      start: async (ctx) => {
        started.push('run')
        ctx.signal.addEventListener('abort', () => {
          aborted = true
        })
        return gate.promise
      },
      cancel: async () => {
        cancelCalls += 1
        setTimeout(() => gate.resolve('late-result'), 5)
      },
      outcome: () => ({ status: 'canceled', error: { code: 'canceled', message: '已取消', detail: null, retryable: false }, retry: true }),
      pause: async () => {}
    })
  })
  const queued = manager.submit({
    id: 'queued',
    kind: 'split',
    title: '排队中',
    pool: 'demo',
    createRunner: () => ({
      start: async () => {
        started.push('queued')
        return 'never'
      },
      outcome: () => successOutcome()
    })
  })
  await waitFor(() => started.includes('run'))
  const canceledQueued = await manager.cancel('queued')
  assert.equal(canceledQueued.status, 'canceled')
  const cq = await queued.completion
  assert.equal(cq.status, 'canceled')
  assert.equal(cq.result, undefined)
  assert.deepEqual(started, ['run'])

  const paused = manager.pause('run')
  const canceled = await manager.cancel('run')
  assert.equal(canceled.status, 'canceling')
  await paused
  const c1 = await first.completion
  assert.equal(c1.status, 'canceled')
  assert.equal(aborted, true)
  assert.equal(cancelCalls, 1)
  const snap = manager.getSnapshot('run')
  assert.equal(snap?.status, 'canceled')
  assert.equal(snap?.finishedAt !== null, true)
  manager.dispose()
})

test('JobManager: 暂停释放槽位、恢复先拿槽再调用 resume；排队暂停不占槽', async () => {
  const manager = new JobManager({ pools: { demo: 1 }, progressThrottleMs: 0 })
  const pauseGate = deferred<void>()
  const resumeGate = deferred<void>()
  const finishGate = deferred<string>()
  const log: string[] = []
  const first = manager.submit({
    id: 'dl',
    kind: 'download',
    title: '下载',
    pool: 'demo',
    capabilities: { pause: true, resume: true, retry: true },
    createRunner: (): JobRunner<string> => ({
      start: async (ctx) => {
        log.push('start')
        ctx.report({ progress: 30, speed: 1200, eta: 10 })
        return finishGate.promise
      },
      pause: async () => {
        log.push('pause')
        await pauseGate.promise
      },
      resume: async () => {
        log.push('resume')
        await resumeGate.promise
      },
      outcome: () => successOutcome()
    })
  })
  const second = manager.submit({
    id: 'second',
    kind: 'download',
    title: '第二',
    pool: 'demo',
    createRunner: (): JobRunner<string> => ({
      start: async () => {
        log.push('second-start')
        return 'second'
      },
      outcome: () => successOutcome()
    })
  })
  await waitFor(() => log.includes('start'))
  const pausing = manager.pause('dl')
  assert.equal(manager.getSnapshot('dl')?.status, 'pausing')
  pauseGate.resolve()
  await pausing
  const pausedSnap = manager.getSnapshot('dl')
  assert.equal(pausedSnap?.status, 'paused')
  assert.equal(pausedSnap?.speed, 0)
  assert.equal(pausedSnap?.eta, null)

  await second.completion
  assert.ok(log.includes('second-start'))

  const resuming = manager.resume('dl')
  assert.equal(manager.getSnapshot('dl')?.status, 'resuming')
  // 槽位被占用时恢复必须排队，不能直接调用 runner.resume
  await waitFor(() => log.includes('resume'))
  assert.equal(manager.getSnapshot('dl')?.status, 'resuming')
  resumeGate.resolve()
  await resuming
  await waitFor(() => manager.getSnapshot('dl')?.status === 'running')
  finishGate.resolve('done')
  const c = await first.completion
  assert.equal(c.status, 'succeeded')
  assert.deepEqual(log, ['start', 'pause', 'second-start', 'resume'])

  // 排队阶段暂停：不启动、不进 active；恢复才启动
  const m2 = new JobManager({ pools: { demo: 1 }, progressThrottleMs: 0 })
  const block = deferred<void>()
  const started: string[] = []
  const h1 = m2.submit({
    id: 'b1',
    kind: 'download',
    title: 'b1',
    pool: 'demo',
    createRunner: () => ({
      start: async () => {
        started.push('b1')
        return block.promise
      },
      outcome: () => successOutcome()
    })
  })
  const h2 = m2.submit({
    id: 'b2',
    kind: 'download',
    title: 'b2',
    pool: 'demo',
    capabilities: { pause: true, resume: true },
    createRunner: () => ({
      start: async () => {
        started.push('b2')
        return 'b2-done'
      },
      outcome: () => successOutcome()
    })
  })
  const paused2 = await m2.pause('b2')
  assert.equal(paused2.status, 'paused')
  assert.deepEqual(started, ['b1'])
  const res2 = await m2.resume('b2')
  assert.equal(res2.status, 'queued')
  block.resolve()
  await h1.completion
  const c2 = await h2.completion
  assert.equal(c2.result, 'b2-done')
  m2.dispose()
  manager.dispose()
})

test('JobManager: 失败重试递增 attempt、旧结果失效，retry=false 或达上限关闭', async () => {
  const manager = new JobManager({ pools: { demo: 1 }, progressThrottleMs: 0 })
  let starts = 0
  const spec: JobSubmitSpec<string> = {
    id: 'retry',
    kind: 'download',
    title: '重试任务',
    pool: 'demo',
    maxAttempts: 3,
    capabilities: { retry: true },
    createRunner: (): JobRunner<string> => {
      const index = ++starts
      return {
        start: async () => {
          if (index === 1) throw new Error('boom-1')
          if (index === 2) return 'ok-2'
          return 'should-not-run'
        },
        outcome: () => ({ status: 'succeeded' }),
        errorOutcome: (error) => ({
          status: 'failed',
          error: { code: 'download-failed', message: String((error as Error).message), detail: null, retryable: true },
          retry: true
        })
      }
    }
  }
  const handle = manager.submit(spec)
  const c1 = await handle.completion
  assert.equal(c1.status, 'failed')
  assert.equal(manager.getSnapshot('retry')?.capabilities.retry, true)
  const retried = manager.retry('retry')
  assert.equal(retried.attempt, 2)
  assert.equal(retried.status, 'running')
  await waitFor(() => manager.getSnapshot('retry')?.status === 'succeeded')
  assert.equal(manager.getSnapshot('retry')?.attempt, 2)
  assert.equal(manager.getSnapshot('retry')?.capabilities.retry, false)
  await assert.rejects(async () => manager.retry('retry'), /只有失败或已取消/)
  manager.dispose()

  // outcome.retry=false：失败后不开放重试
  const m2 = new JobManager({ pools: { demo: 1 } })
  m2.submit({
    id: 'no-retry',
    kind: 'split',
    title: '不可重试',
    pool: 'demo',
    maxAttempts: 2,
    capabilities: { retry: true },
    createRunner: () => ({
      start: async () => 'partial',
      outcome: () => ({
        status: 'failed',
        error: { code: 'partial', message: '部分产物', detail: null, retryable: false, partialOutput: true },
        retry: false
      })
    })
  })
  await waitFor(() => m2.getSnapshot('no-retry')?.status === 'failed')
  assert.equal(m2.getSnapshot('no-retry')?.capabilities.retry, false)
  assert.throws(() => m2.retry('no-retry'), /不支持重试/)
  m2.dispose()
})

test('JobManager: 进度节流合并高频上报，状态变化立即发', async () => {
  const events: JobSnapshot[] = []
  const manager = new JobManager({
    pools: { demo: 1 },
    progressThrottleMs: 60,
    emit: (event) => events.push(event.snapshot)
  })
  const finish = deferred<string>()
  manager.submit({
    id: 'throttle',
    kind: 'download',
    title: '节流',
    pool: 'demo',
    createRunner: () => ({
      start: async (ctx) => {
        for (let i = 1; i <= 30; i += 1) {
          ctx.report({ progress: i, speed: i * 100, eta: 100 - i })
        }
        return finish.promise
      },
      outcome: (result) => successOutcome(result)
    })
  })
  // 前几次是 queued/running 状态变化 + 首帧；高频 report 应被合并
  await waitFor(() => events.some((s) => s.status === 'running'))
  const countDuringBurst = events.length
  assert.ok(countDuringBurst <= 4, `burst emitted ${countDuringBurst}`)
  await waitFor(() => events.some((s) => s.progress === 30), 300)
  finish.resolve('ok')
  await waitFor(() => events.some((s) => s.status === 'succeeded'))
  assert.equal(events.at(-1)?.speed, null)
  assert.equal(events.at(-1)?.eta, null)
  manager.dispose()
})

test('JobManager: cancelAll 取消排队与运行任务并等待终态', async () => {
  const manager = new JobManager({ pools: { demo: 1 }, progressThrottleMs: 0 })
  const gate = deferred<string>()
  let startedSecond = false
  const h1 = manager.submit({
    id: 'c1',
    kind: 'download',
    title: 'c1',
    pool: 'demo',
    createRunner: () => ({
      start: async (ctx) => {
        ctx.signal.addEventListener('abort', () => setTimeout(() => gate.resolve('x'), 5))
        return gate.promise
      },
      cancel: async () => {},
      outcome: () => ({ status: 'canceled', error: { code: 'canceled', message: '退出取消', detail: null, retryable: false } })
    })
  })
  const h2 = manager.submit({
    id: 'c2',
    kind: 'download',
    title: 'c2',
    pool: 'demo',
    createRunner: () => ({
      start: async () => {
        startedSecond = true
        return 'nope'
      },
      outcome: () => successOutcome()
    })
  })
  await waitFor(() => manager.getSnapshot('c1')?.status === 'running')
  await manager.cancelAll('应用退出', 500)
  const [r1, r2] = await Promise.all([h1.completion, h2.completion])
  assert.equal(r1.status, 'canceled')
  assert.equal(r2.status, 'canceled')
  assert.equal(startedSecond, false)
  assert.equal(manager.getSnapshot('c1')?.status, 'canceled')
  assert.equal(manager.getSnapshot('c2')?.status, 'canceled')
  manager.dispose()
})