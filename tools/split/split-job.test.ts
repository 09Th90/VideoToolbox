/**
 * 切片 Job 适配器单测：pool=split 串行、cancel 经 abortController → ctx.signal、
 * 取消优先（底层迟到成功仍映射 canceled 并保留产物引用）、队列阶段取消。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { JobManager } from '../../apps/desktop/src/main/services/jobs/job-manager'
import { runSplitJob } from '../../apps/desktop/src/main/services/job-adapters/split'
import type { SplitResultDto, SplitRunOptions, SplitRunResult } from '../../apps/desktop/src/shared/types'

function dto(segments = 1, planned = 2): SplitResultDto {
  return {
    source: 'C:\\v\\ep.mp4',
    outDir: 'C:\\out',
    plannedSegments: planned,
    segments,
    outputs: Array.from({ length: segments }, (_, i) => ({
      index: i + 1,
      path: `C:\\out\\part${i + 1}.mp4`,
      mode: 'copy' as const,
      seconds: 1,
      size: 1024,
      verified: true as const
    })),
    warnings: [],
    failed: []
  }
}

const okResult = (): SplitRunResult => ({ ok: true, status: 'ok', result: dto(2, 2), error: null })

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('成功路径：job pool=kind=split、快照 succeeded，返回原信封', async () => {
  const manager = new JobManager({ pools: { split: 1 } })
  const seen: Array<{ id: string; kind: string; pool?: string }> = []
  manager.setEmitter(({ snapshot }) => seen.push({ id: snapshot.id, kind: snapshot.kind, pool: 'split' }))
  const result = await runSplitJob(
    { file: 'C:\\v\\ep.mp4', points: '00:00:01', jobId: 'split-fixed-1' } as SplitRunOptions,
    {
      manager,
      runSplit: async (options, _deps, signal) => {
        assert.equal(options.jobId, 'split-fixed-1')
        assert.ok(signal, 'ctx.signal 必须传给 splitRun')
        return okResult()
      }
    }
  )
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.result.segments, 2)
  const snap = manager.getSnapshot('split-fixed-1')
  assert.equal(snap.kind, 'split')
  assert.equal(snap.status, 'succeeded')
  assert.match(snap.resultSummary || '', /2\/2 段/)
  assert.ok(seen.some((s) => s.id === 'split-fixed-1' && s.kind === 'split'))
  manager.dispose()
})

test('运行中取消：abort signal 传到 splitRun；返回 canceled 信封', async () => {
  const manager = new JobManager({ pools: { split: 1 } })
  let started!: () => void
  const startedPromise = new Promise<void>((resolve) => (started = resolve))
  const run = runSplitJob(
    { file: 'C:\\v\\ep.mp4', points: '00:00:01', jobId: 'split-cancel-1' },
    {
      manager,
      runSplit: async (_options, _deps, signal) => {
        started()
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve()
          else signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return {
          ok: false,
          status: 'canceled',
          result: null,
          error: { code: 'canceled', message: '切片已取消。', detail: null, retryable: false }
        }
      }
    }
  )
  await startedPromise
  const snap = await manager.cancel('split-cancel-1')
  assert.equal(snap.status, 'canceling')
  const result = await run
  assert.equal(result.ok, false)
  assert.equal(result.status, 'canceled')
  assert.equal(manager.getSnapshot('split-cancel-1').status, 'canceled')
  manager.dispose()
})

test('取消优先：底层忽略取消仍返回成功 → 信封 canceled 且保留已完成产物', async () => {
  const manager = new JobManager({ pools: { split: 1 } })
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let started!: () => void
  const startedPromise = new Promise<void>((resolve) => (started = resolve))
  const run = runSplitJob(
    { file: 'C:\\v\\ep.mp4', points: '00:00:01', jobId: 'split-race-1' },
    {
      manager,
      runSplit: async () => {
        started()
        await gate
        return okResult()
      }
    }
  )
  await startedPromise
  await manager.cancel('split-race-1')
  release()
  const result = await run
  assert.equal(result.ok, false)
  assert.equal(result.status, 'canceled')
  assert.ok(result.result, '底层迟到产物引用保留')
  assert.equal(result.result?.segments, 2)
  assert.equal(manager.getSnapshot('split-race-1').status, 'canceled')
  manager.dispose()
})

test('排队阶段取消：不调用 runSplit，返回 canceled result=null', async () => {
  const manager = new JobManager({ pools: { split: 1 } })
  let releaseFirst!: () => void
  const gate = new Promise<void>((resolve) => (releaseFirst = resolve))
  let firstStarted!: () => void
  const firstStartedPromise = new Promise<void>((resolve) => (firstStarted = resolve))
  const secondCalls: string[] = []

  const first = runSplitJob(
    { file: 'C:\\v\\a.mp4', points: '00:00:01', jobId: 'split-q-1' },
    {
      manager,
      runSplit: async () => {
        firstStarted()
        await gate
        return okResult()
      }
    }
  )
  const second = runSplitJob(
    { file: 'C:\\v\\b.mp4', points: '00:00:01', jobId: 'split-q-2' },
    {
      manager,
      runSplit: async (options) => {
        secondCalls.push(options.jobId || '')
        return okResult()
      }
    }
  )
  await firstStartedPromise
  await wait(10)
  assert.equal(manager.getSnapshot('split-q-2').status, 'queued', '切片池默认并发 1，第二任务排队')
  assert.deepEqual(secondCalls, [])
  await manager.cancel('split-q-2')
  const secondResult = await second
  assert.equal(secondResult.status, 'canceled')
  assert.equal(secondResult.result, null)
  assert.deepEqual(secondCalls, [], '排队取消不得启动执行器')
  releaseFirst()
  const firstResult = await first
  assert.equal(firstResult.ok, true)
  manager.dispose()
})

test('部分成功映射为 failed（保留 result 与 partialOutput 标记），不当作成功', async () => {
  const manager = new JobManager({ pools: { split: 1 } })
  const partial: SplitRunResult = {
    ok: false,
    status: 'partial',
    result: { ...dto(1, 2), failed: [{ index: 2, start: 1, end: 2, error: '校验不过' }] },
    error: { code: 'partial', message: '1/2 段未能产出可播放文件。', detail: null, retryable: false, partialOutput: true }
  }
  const result = await runSplitJob(
    { file: 'C:\\v\\ep.mp4', points: '00:00:01', jobId: 'split-part-1' },
    { manager, runSplit: async () => partial }
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'partial')
  const snap = manager.getSnapshot('split-part-1')
  assert.equal(snap.status, 'failed')
  assert.match(snap.resultSummary || '', /部分成功 1\/2 段/)
  manager.dispose()
})

test('重复 jobId：拒绝提交并返回 failed 错误信封', async () => {
  const manager = new JobManager({ pools: { split: 1 } })
  await runSplitJob(
    { file: 'C:\\v\\ep.mp4', points: '00:00:01', jobId: 'split-dup' },
    { manager, runSplit: async () => okResult() }
  )
  const again = await runSplitJob(
    { file: 'C:\\v\\ep.mp4', points: '00:00:01', jobId: 'split-dup' },
    { manager, runSplit: async () => okResult() }
  )
  assert.equal(again.ok, false)
  assert.equal(again.status, 'failed')
  if (!again.ok && again.status === 'failed') assert.equal(again.error.code, 'duplicate-job')
  manager.dispose()
})