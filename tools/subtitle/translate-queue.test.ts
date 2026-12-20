
/**
 * 翻译队列：串行/并发、去重、单文件优先、熔断、取消与结果聚合。
 * 直跑：node --import tsx --test tools/subtitle/translate-queue.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { TranslateQueueService } from '../../apps/desktop/src/main/services/translate-queue'
import type {
  AppConfig,
  CueDto,
  LogLevel,
  LogScope,
  TranslateRunOptions,
  TranslateRunResult
} from '../../apps/desktop/src/shared/types'
import type { SubtitleAdapterDeps } from '../../apps/desktop/src/main/services/subtitle-python'

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-translate-queue-'))

const APP_CONFIG = {
  translate: {
    service: 'bing',
    enabled: true,
    target: '简体中文',
    threads: 4,
    deeplxEndpoint: '',
    deeplKey: '',
    deeplPro: false
  },
  subtitle: { layout: '原文在上' }
} as unknown as AppConfig

const CUES: CueDto[] = [
  { no: 1, start: '00:00:01,000', end: '00:00:02,000', text: 'hello', translated: '你好' }
]

function makeSrt(name: string): string {
  const file = path.join(ROOT, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '1\n00:00:00,000 --> 00:00:01,000\nhello\n', 'utf8')
  return file
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function okResult(out: string, cues?: CueDto[]): TranslateRunResult {
  return { ok: true, out, total: 1, errors: 0, cues }
}

function failResult(error: string, errorCode: string): TranslateRunResult {
  return { ok: false, error, errorCode }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function makeQueue(
  runner: (options: TranslateRunOptions, deps: SubtitleAdapterDeps) => Promise<TranslateRunResult>,
  env: NodeJS.ProcessEnv = {},
  extra: { sleep?: (ms: number) => Promise<void>; random?: () => number } = {}
) {
  const logs: Array<{ scope: LogScope; text: string; level: LogLevel }> = []
  const progress: Array<{ label: string; pct: number }> = []
  let now = 0
  const queue = new TranslateQueueService({
    runner,
    getConfig: () => APP_CONFIG,
    env: {
      VT_TRANSLATE_BATCH_GAP_MS: '0',
      VT_TRANSLATE_BATCH_CONCURRENCY: '1',
      ...env
    } as NodeJS.ProcessEnv,
    onLog: (scope, text, level) => logs.push({ scope, text, level }),
    onProgress: (_scope, label, pct) => progress.push({ label, pct }),
    now: () => (now += 1000),
    ...(extra.sleep ? { sleep: extra.sleep } : {}),
    ...(extra.random ? { random: extra.random } : {})
  })
  return { queue, logs, progress }
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true })
})

test('单文件返回 cues，不返回 batch', async () => {
  const file = makeSrt('single.srt')
  const { queue } = makeQueue(async () => okResult('single.zh.srt', CUES))

  const result = await queue.run({ src: file })

  assert.equal(result.ok, true)
  assert.equal(result.cues?.length, 1)
  assert.equal(result.batch, undefined)
})

test('并发 1 时三个文件严格串行', async () => {
  const files = ['c1.srt', 'c2.srt', 'c3.srt'].map(makeSrt)
  let active = 0
  let maxActive = 0
  const calls: Array<{ src: string; resolve: (value: TranslateRunResult) => void }> = []
  const { queue } = makeQueue((options) => {
    active += 1
    maxActive = Math.max(maxActive, active)
    const pending = deferred<TranslateRunResult>()
    calls.push({ src: options.src, resolve: pending.resolve })
    return pending.promise.finally(() => {
      active -= 1
    })
  })

  const running = queue.run({ paths: files })
  await waitFor(() => calls.length === 1)
  assert.equal(calls.length, 1)
  calls[0].resolve(okResult('c1.zh.srt'))
  await waitFor(() => calls.length === 2)
  calls[1].resolve(okResult('c2.zh.srt'))
  await waitFor(() => calls.length === 3)
  calls[2].resolve(okResult('c3.zh.srt'))

  const result = await running
  assert.equal(maxActive, 1)
  assert.equal(result.ok, true)
  assert.equal(result.batch?.succeeded, 3)
  assert.deepEqual(result.batch?.items.map((item) => path.basename(item.src)), ['c1.srt', 'c2.srt', 'c3.srt'])
})

test('并发 2 时不同批次可并行', async () => {
  const files = ['p1.srt', 'p2.srt'].map(makeSrt)
  let active = 0
  let maxActive = 0
  const calls: Array<{ resolve: (value: TranslateRunResult) => void }> = []
  const { queue } = makeQueue(
    () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      const pending = deferred<TranslateRunResult>()
      calls.push({ resolve: pending.resolve })
      return pending.promise.finally(() => {
        active -= 1
      })
    },
    { VT_TRANSLATE_BATCH_CONCURRENCY: '2' }
  )

  const runningA = queue.run({ paths: [files[0]] })
  const runningB = queue.run({ paths: [files[1]] })
  await waitFor(() => calls.length === 2)
  calls[0].resolve(okResult('p1.zh.srt'))
  calls[1].resolve(okResult('p2.zh.srt'))
  const [resultA, resultB] = await Promise.all([runningA, runningB])

  assert.equal(maxActive, 2)
  assert.equal(resultA.batch?.succeeded, 1)
  assert.equal(resultB.batch?.succeeded, 1)
})

test('并发 2 时同一批次严格串行且保序', async () => {
  const files = ['same1.srt', 'same2.srt', 'same3.srt'].map(makeSrt)
  let active = 0
  let maxActive = 0
  const seen: string[] = []
  const calls: Array<{ src: string; resolve: (value: TranslateRunResult) => void }> = []
  const { queue } = makeQueue(
    (options) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      seen.push(path.basename(options.src || ''))
      const pending = deferred<TranslateRunResult>()
      calls.push({ src: options.src || '', resolve: pending.resolve })
      return pending.promise.finally(() => {
        active -= 1
      })
    },
    { VT_TRANSLATE_BATCH_CONCURRENCY: '2' }
  )

  const running = queue.run({ paths: files })
  await waitFor(() => calls.length === 1)
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(calls.length, 1, '同一批次即使有并发槽也只能先跑第一个文件')
  calls[0].resolve(okResult('same1.zh.srt'))
  await waitFor(() => calls.length === 2)
  calls[1].resolve(okResult('same2.zh.srt'))
  await waitFor(() => calls.length === 3)
  calls[2].resolve(okResult('same3.zh.srt'))
  const result = await running

  assert.equal(maxActive, 1)
  assert.deepEqual(seen, ['same1.srt', 'same2.srt', 'same3.srt'])
  assert.equal(result.batch?.succeeded, 3)
})

test('多批并行且各自批内保序，不同批次互不阻塞', async () => {
  const a1 = makeSrt('ma/a1.srt'), a2 = makeSrt('ma/a2.srt')
  const b1 = makeSrt('mb/b1.srt'), b2 = makeSrt('mb/b2.srt')
  const activeBatches = new Set<string>()
  const seen: string[] = []
  const calls: Array<{ src: string; resolve: (value: TranslateRunResult) => void }> = []
  const { queue } = makeQueue(
    (options) => {
      const batch = path.basename(path.dirname(options.src || ''))
      assert.equal(activeBatches.has(batch), false, `批次 ${batch} 出现并发`)
      activeBatches.add(batch)
      seen.push(path.basename(options.src || ''))
      const pending = deferred<TranslateRunResult>()
      calls.push({ src: options.src || '', resolve: pending.resolve })
      return pending.promise.finally(() => activeBatches.delete(batch))
    },
    { VT_TRANSLATE_BATCH_CONCURRENCY: '2' }
  )

  const runA = queue.run({ paths: [a1, a2] })
  const runB = queue.run({ paths: [b1, b2] })
  await waitFor(() => calls.length === 2)
  assert.deepEqual(new Set(seen), new Set(['a1.srt', 'b1.srt']))
  // 只完成 A 的第一个，应立刻派发 A 的第二个，而 B 的第一个仍占另一槽。
  calls.find((c) => c.src === a1)!.resolve(okResult('a1.zh.srt'))
  await waitFor(() => calls.length === 3)
  assert.ok(seen.includes('a2.srt'))
  calls.find((c) => c.src === b1)!.resolve(okResult('b1.zh.srt'))
  await waitFor(() => calls.length === 4)
  calls.find((c) => c.src === a2)!.resolve(okResult('a2.zh.srt'))
  calls.find((c) => c.src === b2)!.resolve(okResult('b2.zh.srt'))
  const [ra, rb] = await Promise.all([runA, runB])
  assert.equal(ra.batch?.succeeded, 2)
  assert.equal(rb.batch?.succeeded, 2)
})

test('队列按并发槽把全局 RPM 静态切分随请求下发', async () => {
  const file1 = makeSrt('rpm1.srt')
  const file2 = makeSrt('rpm2.srt')
  const budgets: Array<{ rpm?: number; retries?: number }> = []
  const { queue } = makeQueue(
    async (options, deps) => {
      budgets.push({ rpm: deps.translateRpm, retries: deps.translateMaxRetries })
      return okResult((options.src || '') + '.zh.srt')
    },
    { VT_TRANSLATE_RPM: '50', VT_TRANSLATE_BATCH_CONCURRENCY: '2', VT_TRANSLATE_MAX_RETRIES: '3' }
  )
  await Promise.all([queue.run({ src: file1 }), queue.run({ src: file2 })])
  assert.equal(budgets.length, 2)
  assert.deepEqual(budgets.map((b) => b.rpm), [25, 25])
  assert.deepEqual(budgets.map((b) => b.retries), [3, 3])

  const floorFile = makeSrt('rpm-floor.srt')
  let floorBudget: number | undefined
  const floor = makeQueue(
    async (_options, deps) => {
      floorBudget = deps.translateRpm
      return okResult('floor.zh.srt')
    },
    { VT_TRANSLATE_RPM: '3', VT_TRANSLATE_BATCH_CONCURRENCY: '4' }
  ).queue
  const result = await floor.run({ src: floorFile })
  assert.equal(result.ok, true)
  assert.equal(floorBudget, 1, 'floor(3/4)=0 时必须夹到 1 RPM')
})

test('批量暂停不打断运行中文件，恢复后才派发下一项', async () => {
  const files = ['pause1.srt', 'pause2.srt'].map(makeSrt)
  const calls: Array<{ resolve: (value: TranslateRunResult) => void }> = []
  const signals: AbortSignal[] = []
  const { queue } = makeQueue((_options, deps) => {
    if (deps.signal) signals.push(deps.signal)
    const pending = deferred<TranslateRunResult>()
    calls.push({ resolve: pending.resolve })
    return pending.promise
  })
  const running = queue.run({ paths: files })
  await waitFor(() => calls.length === 1)
  assert.equal(queue.pauseAllBatches(), 1)
  assert.equal(signals[0].aborted, false, '暂停不得中断运行中的文件')
  calls[0].resolve(okResult('pause1.zh.srt'))
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(calls.length, 1, '暂停期间不得派发批次下一项')
  assert.equal(queue.resumeAllBatches(), 1)
  await waitFor(() => calls.length === 2)
  calls[1].resolve(okResult('pause2.zh.srt'))
  const result = await running
  assert.equal(result.ok, true)
  assert.equal(result.batch?.succeeded, 2)
})

test('可重试失败按退避重排，等待期间保留去重', async () => {
  const file = makeSrt('retry.srt')
  const sleeps: Array<{ ms: number; resolve: () => void }> = []
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      sleeps.push({ ms, resolve })
    })
  let calls = 0
  const { queue, logs } = makeQueue(
    async () => {
      calls += 1
      if (calls === 1) return failResult('翻译服务超时', 'timeout')
      return okResult('retry.zh.srt')
    },
    { VT_TRANSLATE_MAX_RETRIES: '2' },
    { sleep, random: () => 1 }
  )

  const running = queue.run({ src: file })
  await waitFor(() => calls === 1 && sleeps.length === 1)
  assert.equal(sleeps[0].ms, 1000)
  assert.ok(logs.some((l) => l.text.includes('[重试]') && l.text.includes('第 1/2 次')))
  const duplicate = await queue.run({ src: file })
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error || '', /已在翻译队列/)
  sleeps[0].resolve()
  await waitFor(() => calls === 2)
  const result = await running
  assert.equal(result.ok, true)
  assert.equal(result.cues, undefined)
})

test('重试耗尽后停止，且记录每次退避与最终失败', async () => {
  const file = makeSrt('retry-fail.srt')
  const delays: number[] = []
  let calls = 0
  const { queue, logs } = makeQueue(
    async () => {
      calls += 1
      return failResult('HTTP 503', 'timeout')
    },
    { VT_TRANSLATE_MAX_RETRIES: '2' },
    {
      sleep: async (ms) => {
        delays.push(ms)
      },
      random: () => 1
    }
  )
  const result = await queue.run({ src: file })
  assert.equal(result.ok, false)
  assert.equal(calls, 3, '1 次首跑 + 2 次重试')
  assert.deepEqual(delays, [1000, 2000])
  assert.equal(logs.filter((l) => l.text.includes('[重试]')).length, 2)
  assert.equal(result.errorCode, 'timeout')
})

test('已有部分产物或不可重试错误不自动重试', async () => {
  const partialFile = makeSrt('partial.srt')
  const hardFile = makeSrt('hard.srt')
  let partialCalls = 0
  const partialQueue = makeQueue(
    async () => {
      partialCalls += 1
      return {
        ok: false,
        error: '半成品残留',
        errorCode: 'timeout',
        out: 'partial.zh.srt',
        partialOutput: true
      }
    },
    { VT_TRANSLATE_MAX_RETRIES: '2' },
    { sleep: async () => {}, random: () => 1 }
  ).queue
  const partial = await partialQueue.run({ src: partialFile })
  assert.equal(partial.ok, false)
  assert.equal(partialCalls, 1, '有半成品时不得自动重试')

  let hardCalls = 0
  const hardQueue = makeQueue(
    async () => {
      hardCalls += 1
      return failResult('字幕解析失败', 'engine-error')
    },
    { VT_TRANSLATE_MAX_RETRIES: '2' },
    { sleep: async () => {}, random: () => 1 }
  ).queue
  const hard = await hardQueue.run({ src: hardFile })
  assert.equal(hard.ok, false)
  assert.equal(hardCalls, 1)
})

test('排队期间重复单文件直接跳过', async () => {
  const file = makeSrt('dup.srt')
  const pending = deferred<TranslateRunResult>()
  let calls = 0
  const { queue } = makeQueue(() => {
    calls += 1
    return pending.promise
  })

  const first = queue.run({ src: file })
  await waitFor(() => calls === 1)
  const second = await queue.run({ src: file })

  assert.equal(second.ok, false)
  assert.match(second.error || '', /已在翻译队列/)
  const third = await queue.run({ src: file })
  assert.equal(third.ok, false)
  assert.match(third.error || '', /已在翻译队列/)
  pending.resolve(okResult('dup.zh.srt'))
  const firstResult = await first
  assert.equal(firstResult.ok, true)
})

test('单文件优先于批量的后续项', async () => {
  const batch = ['b1.srt', 'b2.srt'].map(makeSrt)
  const single = makeSrt('urgent.srt')
  const calls: Array<{ src: string; resolve: (value: TranslateRunResult) => void }> = []
  const { queue } = makeQueue((options) => {
    const pending = deferred<TranslateRunResult>()
    calls.push({ src: options.src, resolve: pending.resolve })
    return pending.promise
  })

  const runningBatch = queue.run({ paths: batch })
  await waitFor(() => calls.length === 1)
  const runningSingle = queue.run({ src: single })
  calls[0].resolve(okResult('b1.zh.srt'))
  await waitFor(() => calls.length === 2)
  assert.equal(path.basename(calls[1].src), 'urgent.srt')
  calls[1].resolve(okResult('urgent.zh.srt'))
  await waitFor(() => calls.length === 3)
  calls[2].resolve(okResult('b2.zh.srt'))

  await Promise.all([runningBatch, runningSingle])
})

test('连续 3 次引擎错误后熔断剩余项', async () => {
  const files = ['e1.srt', 'e2.srt', 'e3.srt', 'e4.srt'].map(makeSrt)
  const { queue } = makeQueue(async () => failResult('engine down', 'engine-error'))

  const result = await queue.run({ paths: files })

  assert.equal(result.ok, false)
  assert.equal(result.batch?.failed, 3)
  assert.equal(result.batch?.skipped, 1)
  assert.match(result.error || '', /连续失败 3 次/)
})

test('cancelAll 会清空排队并 abort 运行中', async () => {
  const files = ['x1.srt', 'x2.srt'].map(makeSrt)
  const signals: AbortSignal[] = []
  const { queue } = makeQueue((_options, deps) => {
    if (deps.signal) signals.push(deps.signal)
    return new Promise<TranslateRunResult>((resolve) => {
      deps.signal?.addEventListener('abort', () => resolve(failResult('已取消', 'canceled')), { once: true })
    })
  })

  const running = queue.run({ paths: files })
  await waitFor(() => signals.length === 1)
  await queue.cancelAll('测试取消')
  const result = await running

  assert.equal(signals[0].aborted, true)
  assert.equal(result.ok, false)
  assert.match(result.error || '', /取消/)
})

test('文件夹批量：递归扫描后逐个入队', async () => {
  const dir = path.join(ROOT, 'folder-batch')
  makeSrt('folder-batch/a.srt')
  makeSrt('folder-batch/sub/b.srt')
  const seen: string[] = []
  const { queue } = makeQueue(async (options) => {
    seen.push(options.src)
    return okResult(options.src.replace(/\.srt$/i, '.zh.srt'))
  })

  const result = await queue.run({ paths: [dir] })

  assert.equal(result.ok, true)
  assert.equal(result.batch?.totalFiles, 2)
  assert.equal(result.batch?.succeeded, 2)
  assert.deepEqual(
    seen.map((item) => path.relative(dir, item).replace(/\\/g, '/')),
    ['a.srt', 'sub/b.srt']
  )
})

test('目录里只有已有译文时整批跳过但不算失败', async () => {
  const dir = path.join(ROOT, 'done-dir')
  const file = makeSrt('done-dir/done.srt')
  fs.writeFileSync(path.join(dir, 'done.zh.srt'), 'existing', 'utf8')
  const { queue } = makeQueue(async () => okResult('unused.srt'))

  const result = await queue.run({ paths: [dir] })

  assert.equal(result.ok, true)
  assert.equal(result.batch?.totalFiles, 1)
  assert.equal(result.batch?.skipped, 1)
  assert.match(result.error || '', /全部已有译文/)
})
