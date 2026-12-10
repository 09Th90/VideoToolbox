// @version 4.22.5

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
  env: NodeJS.ProcessEnv = {}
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
    now: () => (now += 1000)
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

test('并发 2 时最多两个同时运行', async () => {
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

  const running = queue.run({ paths: files })
  await waitFor(() => calls.length === 2)
  calls[0].resolve(okResult('p1.zh.srt'))
  calls[1].resolve(okResult('p2.zh.srt'))
  const result = await running

  assert.equal(maxActive, 2)
  assert.equal(result.batch?.succeeded, 2)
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
