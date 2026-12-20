
/**
 * Python media-service 下载适配层 + 下载队列测试（纯 Node / fake runner，不依赖真实 Python）。
 *
 * 覆盖：
 * 1. 信封校验负例：requestId / op 回显、ok 与 status / error / result 一致性、32 MiB 超限；
 * 2. 失败信封 result:null → jobId / error 提升顶层（DownloadRunResult / DownloadCancelResult），
 *    partial 信封对下载一律视为 failed；
 * 3. 超时 / 取消信封合成（idle 加固文案）；
 * 4. 队列：并发 / FIFO / 重复拒绝（duplicate-queue 不占槽）/ 排队取消（不 spawn）/
 *    调低并发不打断运行中（VT_DL_MAX_CONCURRENT）。
 *
 * 运行：node --import tsx --test tools/media/media-service.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MEDIA_IDLE_TIMEOUT_MS,
  MEDIA_MAX_STDOUT_BYTES,
  MEDIA_OP_TIMEOUT_MS,
  downloadCancel,
  downloadPause,
  downloadProbe,
  downloadResume,
  downloadRun,
  type MediaServiceCall
} from '../../apps/desktop/src/main/services/media-python'
import {
  DOWNLOAD_MAX_CONCURRENT_DEFAULT,
  DOWNLOAD_MAX_CONCURRENT_MAX,
  DOWNLOAD_MAX_CONCURRENT_MIN,
  DownloadQueueService,
  clampConcurrency,
  duplicateKeyOf,
  resolveInitialMaxConcurrent,
  resolveMaxConcurrent
} from '../../apps/desktop/src/main/services/download-queue'
import type {
  DownloadCancelResult,
  DownloadRunResult,
  DownloadStartOptions,
  LogLevel,
  LogScope
} from '../../apps/desktop/src/shared/types'
import type { PythonCliOutcome } from '../../apps/desktop/src/main/services/python-cli'

function outcome(partial: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial }
}

function envelopeOut(call: MediaServiceCall, body: Record<string, unknown>): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: true,
      status: 'ok',
      error: null,
      result: body
    })
  })
}

function partialOut(call: MediaServiceCall, body: Record<string, unknown>, message = '部分成功'): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: false,
      status: 'partial',
      error: { code: 'partial', message, detail: null, retryable: false, partialOutput: true },
      result: body
    })
  })
}

function failureOut(
  call: MediaServiceCall,
  status: 'failed' | 'timeout' | 'canceled',
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: false,
      status,
      error: { code, message, detail: null, retryable: false, ...extra },
      result: null
    })
  })
}

/** 录制 stdin 请求并回放给定的响应。 */
function fakeRunner(response: (call: MediaServiceCall) => PythonCliOutcome): {
  runner: (call: MediaServiceCall) => Promise<PythonCliOutcome>
  calls: MediaServiceCall[]
} {
  const calls: MediaServiceCall[] = []
  const runner = async (call: MediaServiceCall): Promise<PythonCliOutcome> => {
    calls.push(call)
    return response(call)
  }
  return { runner, calls }
}

interface LogLine {
  scope: LogScope
  text: string
  level: LogLevel
}

function logDeps(): {
  onLog: (scope: LogScope, text: string, level: LogLevel) => void
  logs: LogLine[]
} {
  const logs: LogLine[] = []
  return {
    onLog: (scope, text, level) => logs.push({ scope, text, level }),
    logs
  }
}

const PROBE_BODY = {
  title: 'Demo Clip',
  durationSec: 125.5,
  webpageUrl: 'https://example.com/watch?v=demo',
  formats: [
    {
      formatId: '137',
      height: 1080,
      fps: 30,
      filesize: 52428800,
      filesizeApprox: null,
      ext: 'mp4',
      vcodec: 'avc1.640028',
      acodec: 'none'
    },
    {
      formatId: '136',
      height: 720,
      fps: 60,
      filesize: null,
      filesizeApprox: 20971520,
      ext: 'mp4',
      vcodec: 'avc1.4d401f',
      acodec: 'none'
    }
  ],
  recommendedFormatId: '137'
}

test('downloadProbe：成功结果逐字段还原，事件 scope 固定 download', async () => {
  const { runner, calls } = fakeRunner((call) => envelopeOut(call, PROBE_BODY))
  const { onLog, logs } = logDeps()
  const result = await downloadProbe('https://example.com/watch?v=demo', { runner, onLog })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.title, 'Demo Clip')
  assert.equal(result.durationSec, 125.5)
  assert.equal(result.webpageUrl, 'https://example.com/watch?v=demo')
  assert.equal(result.recommendedFormatId, '137')
  assert.equal(result.formats.length, 2)
  assert.deepEqual(result.formats[0], {
    formatId: '137',
    height: 1080,
    fps: 30,
    filesize: 52428800,
    filesizeApprox: null,
    ext: 'mp4',
    vcodec: 'avc1.640028',
    acodec: 'none'
  })
  assert.equal(result.error, null)

  assert.equal(calls.length, 1)
  const params = calls[0].request.params as Record<string, unknown>
  assert.equal(params.url, 'https://example.com/watch?v=demo')
  assert.equal(params.timeoutMs, MEDIA_OP_TIMEOUT_MS.probe)
  assert.equal(calls[0].timeoutMs, MEDIA_OP_TIMEOUT_MS.probe, 'probe 必须有 120s 硬超时')
  assert.equal(calls[0].maxStdoutBytes, MEDIA_MAX_STDOUT_BYTES)
  assert.equal(calls[0].idleTimeoutMs, MEDIA_IDLE_TIMEOUT_MS)
  assert.ok(logs.every((line) => line.scope === 'download'), '所有事件 scope 必须是 download')
})

test('downloadProbe：失败信封 → ok=false + status=failed/timeout，不带 result', async () => {
  const { runner } = fakeRunner((call) =>
    failureOut(call, 'failed', 'no-quality', '该链接没有 >=720p 的可选画质。')
  )
  const noQuality = await downloadProbe('https://example.com/watch?v=demo', { runner })
  assert.deepEqual(noQuality, {
    ok: false,
    status: 'failed',
    error: {
      code: 'no-quality',
      message: '该链接没有 >=720p 的可选画质。',
      detail: null,
      retryable: false
    }
  })

  const timed = fakeRunner(() => outcome({ code: null, timedOut: true, timeoutKind: 'idle' }))
  const result = await downloadProbe('https://example.com/watch?v=demo', { runner: timed.runner })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.status, 'timeout')
    assert.match(result.error.message, /无任何输出/)
    assert.equal(result.error.code, 'timeout')
  }

  const local = await downloadProbe('not-a-url', { runner: async () => outcome() })
  assert.equal(local.ok, false)
  if (!local.ok) assert.equal(local.error.code, 'invalid-request')
})

test('信封校验负例：requestId / op 不回显、ok 与 status / error / result 不一致 → internal', async () => {
  const badPayloads: Array<Record<string, unknown>> = [
    { version: '1.0.0', requestId: 'other', op: 'download-probe', ok: true, status: 'ok', error: null, result: PROBE_BODY },
    { version: '1.0.0', requestId: 'x', op: 'merge-run', ok: true, status: 'ok', error: null, result: PROBE_BODY },
    { version: '2.0.0', requestId: 'x', op: 'download-probe', ok: true, status: 'ok', error: null, result: PROBE_BODY },
    { version: '1.0.0', requestId: 'x', op: 'download-probe', ok: true, status: 'partial', error: null, result: PROBE_BODY },
    { version: '1.0.0', requestId: 'x', op: 'download-probe', ok: true, status: 'ok', error: { code: 'x', message: 'y' }, result: PROBE_BODY },
    { version: '1.0.0', requestId: 'x', op: 'download-probe', ok: true, status: 'ok', error: null, result: null },
    { version: '1.0.0', requestId: 'x', op: 'download-probe', ok: false, status: 'ok', error: null, result: PROBE_BODY },
    { version: '1.0.0', requestId: 'x', op: 'download-probe', ok: false, status: 'failed', error: null, result: null },
    { version: '1.0.0', requestId: 'x', op: 'download-probe', ok: false, status: 'failed', error: { code: 'x' }, result: null }
  ]

  for (const [index, payload] of badPayloads.entries()) {
    const { runner } = fakeRunner(() => outcome({ stdout: JSON.stringify(payload) }))
    const result = await downloadProbe('https://example.com/watch?v=demo', { runner })
    assert.equal(result.ok, false, `负例 ${index} 应失败`)
    if (!result.ok) {
      assert.equal(result.error.code, 'internal', `负例 ${index} 应映射 internal`)
      assert.match(result.error.message, /不符合 1.0.0 契约/)
    }
  }

  const notJson = fakeRunner(() => outcome({ stdout: 'truncated-json {' }))
  const result = await downloadProbe('https://example.com/watch?v=demo', { runner: notJson.runner })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'internal')
})

test('32 MiB 超限：stdoutLimitHit → response-too-large，绝不解析截断 JSON', async () => {
  // 截断文本伪装成合法成功信封，也不得被解析。
  const envelope = JSON.stringify({
    version: '1.0.0',
    requestId: 'x',
    op: 'download-probe',
    ok: true,
    status: 'ok',
    error: null,
    result: PROBE_BODY
  })
  const { runner } = fakeRunner(() => outcome({ stdout: envelope, stdoutLimitHit: true }))
  const result = await downloadProbe('https://example.com/watch?v=demo', { runner })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error.code, 'response-too-large')
    assert.match(result.error.message, /32 MiB/)
  }
})

test('downloadRun：成功 → jobId/title/dir/video/nFiles 逐字段还原', async () => {
  const { runner, calls } = fakeRunner((call) =>
    envelopeOut(call, {
      jobId: call.request.params.jobId,
      title: 'Demo',
      durationSec: 125.5,
      dir: 'D:\\downloads\\Demo',
      video: 'D:\\downloads\\Demo\\Demo.mp4',
      nFiles: 3
    })
  )
  const options: DownloadStartOptions = {
    jobId: 'dl-001',
    url: 'https://example.com/watch?v=demo',
    formatId: '137',
    withSubs: true
  }
  const result = await downloadRun(options, { runner })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.status, 'ok')
  assert.equal(result.jobId, 'dl-001')
  assert.equal(result.title, 'Demo')
  assert.equal(result.dir, 'D:\\downloads\\Demo')
  assert.equal(result.video, 'D:\\downloads\\Demo\\Demo.mp4')
  assert.equal(result.nFiles, 3)
  assert.equal(result.error, null)

  const params = calls[0].request.params as Record<string, unknown>
  assert.equal(params.jobId, 'dl-001')
  assert.equal(params.formatId, '137')
  assert.equal(params.height, null)
  assert.equal(params.dir, null)
  assert.equal(params.withSubs, true)
  assert.equal(params.timeoutMs, 0, 'run 默认不设硬截止')
  assert.equal(calls[0].request.requestId, 'dl-001', 'download-run 的 requestId 建议等于 jobId')
  assert.equal(calls[0].timeoutMs, 0)

  // 显式 height:null 必须原样下发 null（不得收敛为 0 而被服务端 360 下限拒绝，
  // P5b 集成修复锁定：nullableNumber 对 null 保持 null）。
  const explicitNull = fakeRunner((call) => envelopeOut(call, {
    jobId: 'dl-001b', title: 'Demo', durationSec: null,
    dir: 'D:\\downloads\\Demo', video: 'D:\\downloads\\Demo\\Demo.mp4', nFiles: 1
  }))
  await downloadRun(
    { jobId: 'dl-001b', url: 'https://example.com/watch?v=demo', formatId: null, height: null, dir: null },
    { runner: explicitNull.runner }
  )
  const nullParams = explicitNull.calls[0].request.params as Record<string, unknown>
  assert.equal(nullParams.height, null, 'height:null 不得被 Number(null) 收敛成 0')
  assert.equal(nullParams.formatId, null)
  assert.equal(nullParams.dir, null)
})

test('downloadRun：失败信封 result:null → jobId / error 提升顶层；partial 视为 failed', async () => {
  const canceled = fakeRunner((call) => failureOut(call, 'canceled', 'canceled', '用户已取消下载，未完成文件已清理。'))
  const result = await downloadRun(
    { jobId: 'dl-002', url: 'https://example.com/watch?v=demo' },
    { runner: canceled.runner }
  )
  assert.deepEqual(result, {
    ok: false,
    status: 'canceled',
    jobId: 'dl-002',
    error: {
      code: 'canceled',
      message: '用户已取消下载，未完成文件已清理。',
      detail: null,
      retryable: false
    }
  })

  const partialOutput = fakeRunner((call) =>
    failureOut(call, 'failed', 'download-failed', '视频下载失败。', { retryable: true, partialOutput: true })
  )
  const failed = await downloadRun(
    { jobId: 'dl-003', url: 'https://example.com/watch?v=demo' },
    { runner: partialOutput.runner }
  )
  assert.equal(failed.ok, false)
  if (!failed.ok) {
    assert.equal(failed.status, 'failed')
    assert.equal(failed.error.code, 'download-failed')
    assert.equal(failed.error.partialOutput, true, '残留标记必须保留')
    assert.equal(failed.error.retryable, true)
  }

  // 服务违约把 partial 当下载结果：不得当作成功。
  const brokenPartial = fakeRunner((call) =>
    partialOut(call, { jobId: 'dl-004', title: 'x' }, '不应出现')
  )
  const partial = await downloadRun(
    { jobId: 'dl-004', url: 'https://example.com/watch?v=demo' },
    { runner: brokenPartial.runner }
  )
  assert.equal(partial.ok, false)
  if (!partial.ok) {
    assert.equal(partial.status, 'failed', 'download-run 的 partial 必须映射为 failed')
    assert.equal(partial.jobId, 'dl-004')
  }
})

test('downloadCancel：成功 → jobId/accepted/state；失败 → jobId/error 顶层', async () => {
  const okRunner = fakeRunner((call) => envelopeOut(call, { jobId: 'dl-001', accepted: true, state: 'cancelled' }))
  const ok = await downloadCancel({ jobId: 'dl-001' }, { runner: okRunner.runner })
  assert.deepEqual(ok, { ok: true, jobId: 'dl-001', accepted: true, state: 'cancelled', error: null })
  const params = okRunner.calls[0].request.params as Record<string, unknown>
  assert.equal(params.jobId, 'dl-001')
  assert.equal(params.waitMs, 5000, 'waitMs 缺省 5000')
  assert.equal(params.timeoutMs, 30000, 'cancel 硬超时缺省 30s')

  const notRunning = fakeRunner((call) => envelopeOut(call, { jobId: 'dl-x', accepted: false, state: 'not-running' }))
  const idempotent = await downloadCancel({ jobId: 'dl-x' }, { runner: notRunning.runner })
  assert.equal(idempotent.ok, true)
  if (idempotent.ok) assert.equal(idempotent.state, 'not-running')

  const timed = fakeRunner((call) =>
    failureOut(call, 'timeout', 'timeout', '取消操作超过 30000ms 未完成。', { retryable: true })
  )
  const failed = await downloadCancel({ jobId: 'dl-001' }, { runner: timed.runner })
  assert.equal(failed.ok, false)
  if (!failed.ok) {
    assert.equal(failed.status, 'timeout')
    assert.equal(failed.jobId, 'dl-001', '失败时 jobId 提升顶层')
    assert.equal(failed.error.code, 'timeout')
  }

  const badState = fakeRunner((call) => envelopeOut(call, { jobId: 'dl-001', accepted: true, state: 'unknown' }))
  const invalid = await downloadCancel({ jobId: 'dl-001' }, { runner: badState.runner })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.error.code, 'internal')
})

test('downloadPause / downloadResume：参数默认值、状态映射与失败提升', async () => {
  const paused = fakeRunner((call) => envelopeOut(call, { jobId: 'dl-p', accepted: true, state: 'paused' }))
  const pauseResult = await downloadPause({ jobId: 'dl-p' }, { runner: paused.runner })
  assert.deepEqual(pauseResult, { ok: true, jobId: 'dl-p', accepted: true, state: 'paused', error: null })
  assert.equal(paused.calls[0].request.op, 'download-pause')
  const pauseParams = paused.calls[0].request.params as Record<string, unknown>
  assert.equal(pauseParams.waitMs, 10000, 'pause waitMs 缺省 10s')
  assert.equal(pauseParams.timeoutMs, 30000, 'control 硬超时缺省 30s')

  const resumed = fakeRunner((call) => envelopeOut(call, { jobId: 'dl-p', accepted: true, state: 'running' }))
  const resumeResult = await downloadResume({ jobId: 'dl-p', waitMs: 3000 }, { runner: resumed.runner })
  assert.equal(resumeResult.ok, true)
  if (resumeResult.ok) assert.equal(resumeResult.state, 'running')
  assert.equal(resumed.calls[0].request.op, 'download-resume')
  assert.equal((resumed.calls[0].request.params as Record<string, unknown>).waitMs, 3000)

  const notRunning = fakeRunner((call) => envelopeOut(call, { jobId: 'dl-x', accepted: false, state: 'not-running' }))
  const idempotent = await downloadPause({ jobId: 'dl-x' }, { runner: notRunning.runner })
  assert.equal(idempotent.ok, true)
  if (idempotent.ok) assert.equal(idempotent.state, 'not-running')

  const failed = fakeRunner((call) => failureOut(call, 'internal', 'failed', '控制请求失败'))
  const failure = await downloadResume({ jobId: 'dl-p' }, { runner: failed.runner })
  assert.equal(failure.ok, false)
  if (!failure.ok) assert.equal(failure.jobId, 'dl-p')

  const badState = fakeRunner((call) => envelopeOut(call, { jobId: 'dl-p', accepted: true, state: 'weird' }))
  const invalid = await downloadResume({ jobId: 'dl-p' }, { runner: badState.runner })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.error.code, 'internal')
})

test('stderr progress 可选遥测：speed / eta / stage 透传，缺省不臆造', async () => {
  const seen: Array<{ label: string; pct: number; meta?: { speed?: number | null; eta?: number | null; stage?: string | null } }> = []
  const { runner } = fakeRunner((call) => {
    const base = { requestId: call.request.requestId, ts: '2026-12-20T00:00:00+08:00', scope: 'download' }
    call.onStderrLine?.(
      JSON.stringify({
        type: 'progress',
        ...base,
        seq: 1,
        label: '下载 45%',
        current: 45,
        total: 100,
        pct: 45,
        speed: 1048576,
        eta: 42,
        stage: 'download'
      })
    )
    call.onStderrLine?.(
      JSON.stringify({
        type: 'progress',
        ...base,
        seq: 2,
        label: '下载 46%',
        current: 46,
        total: 100,
        pct: 46,
        speed: -1,
        eta: 'bad'
      })
    )
    return envelopeOut(call, { jobId: 'dl-t', accepted: true, state: 'cancelled' })
  })
  await downloadCancel({ jobId: 'dl-t' }, {
    runner,
    onProgress: (_scope, label, pct, meta) => seen.push({ label, pct, meta })
  })
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[0], {
    label: '下载 45%',
    pct: 45,
    meta: { speed: 1048576, eta: 42, stage: 'download' }
  })
  assert.deepEqual(seen[1], {
    label: '下载 46%',
    pct: 46,
    meta: undefined
  })
})

test('stderr NDJSON：seq 递增才进入日志/进度，scope 固定 download；非 JSON 行只作诊断日志', async () => {
  const seen: LogLine[] = []
  const progressLabels: string[] = []
  const runner = async (c: MediaServiceCall): Promise<PythonCliOutcome> => {
    const lines = [
      JSON.stringify({ type: 'log', requestId: c.request.requestId, seq: 1, ts: '2026-11-28T02:15:04.120Z', level: 'info', scope: 'download', message: '开始探测' }),
      JSON.stringify({ type: 'log', requestId: c.request.requestId, seq: 1, ts: '2026-11-28T02:15:04.130Z', level: 'info', scope: 'download', message: 'seq 重复必须丢弃' }),
      JSON.stringify({ type: 'progress', requestId: c.request.requestId, seq: 2, ts: '2026-11-28T02:15:05.000Z', scope: 'download', label: '下载 45.0%', current: 45, total: 100, pct: 45 }),
      JSON.stringify({ type: 'log', requestId: 'wrong', seq: 3, ts: '2026-11-28T02:15:05.100Z', level: 'info', scope: 'download', message: 'requestId 不匹配' }),
      'not-json-line',
      JSON.stringify({ type: 'log', requestId: c.request.requestId, seq: 3, ts: '2026-11-28T02:15:06.000Z', level: 'warn', scope: 'download', message: '心跳' })
    ]
    // fake runner 需要自己模拟 stderr 按行回调（生产由 python-cli 负责）。
    for (const line of lines) c.onStderrLine?.(line)
    return envelopeOut(c, PROBE_BODY)
  }
  const result = await downloadProbe('https://example.com/watch?v=demo', {
    runner,
    onLog: (scope, text, level) => seen.push({ scope, text, level }),
    onProgress: (scope, label) => {
      assert.equal(scope, 'download')
      progressLabels.push(label)
    }
  })
  assert.equal(result.ok, true)
  assert.deepEqual(progressLabels, ['下载 45.0%'])
  const texts = seen.map((line) => line.text)
  assert.ok(texts.includes('开始探测'), '合法日志应透传')
  assert.equal(texts.includes('seq 重复必须丢弃'), false, 'seq 不递增必须丢弃')
  assert.equal(texts.includes('requestId 不匹配'), false, 'requestId 不匹配必须丢弃')
  assert.ok(texts.includes('心跳'), '后续递增日志应透传')
  assert.ok(texts.includes('not-json-line'), '非 JSON 行只作诊断日志')
  assert.ok(seen.every((line) => line.scope === 'download'), 'scope 固定 download')
})

test('常量冻结：32 MiB / 180s idle / 下载 op 超时表', () => {
  assert.equal(MEDIA_MAX_STDOUT_BYTES, 32 * 1024 * 1024)
  assert.equal(MEDIA_IDLE_TIMEOUT_MS, 180_000)
  assert.deepEqual(Object.keys(MEDIA_OP_TIMEOUT_MS), ['probe', 'run', 'cancel', 'control'])
  assert.equal(MEDIA_OP_TIMEOUT_MS.probe, 120_000)
  assert.equal(MEDIA_OP_TIMEOUT_MS.run, 0)
  assert.equal(MEDIA_OP_TIMEOUT_MS.cancel, 30_000)
  assert.equal(MEDIA_OP_TIMEOUT_MS.control, 30_000)
})

/* ------------------------------------------------------------------ *
 * 下载队列（fake runner）
 * ------------------------------------------------------------------ */

interface QueueFixture {
  queue: DownloadQueueService
  started: string[]
  canceledJobs: string[]
  logs: LogLine[]
  progress: Array<{ scope: LogScope; label: string; pct: number }>
  release(jobId: string): void
}

function queueFixture(maxConcurrent: number): QueueFixture {
  const started: string[] = []
  const canceledJobs: string[] = []
  const logs: LogLine[] = []
  const progress: Array<{ scope: LogScope; label: string; pct: number }> = []
  const gates = new Map<string, () => void>()

  const runner = async (options: DownloadStartOptions): Promise<DownloadRunResult> => {
    started.push(options.jobId)
    await new Promise<void>((resolve) => gates.set(options.jobId, resolve))
    return {
      ok: true,
      status: 'ok',
      jobId: options.jobId,
      title: 'Demo',
      durationSec: 1,
      dir: 'D:\\downloads\\Demo',
      video: 'D:\\downloads\\Demo\\Demo.mp4',
      nFiles: 1,
      error: null
    }
  }

  const canceler = async (options: { jobId: string }): Promise<DownloadCancelResult> => {
    canceledJobs.push(options.jobId)
    // 仿真真实链路：download-cancel 杀掉 Python 进程后，运行中的 download-run 随之收口。
    if (gates.has(options.jobId)) {
      gates.get(options.jobId)?.()
      gates.delete(options.jobId)
      return { ok: true, jobId: options.jobId, accepted: true, state: 'cancelled', error: null }
    }
    return { ok: true, jobId: options.jobId, accepted: false, state: 'not-running', error: null }
  }

  const queue = new DownloadQueueService({
    runner,
    canceler,
    onLog: (scope, text, level) => logs.push({ scope, text, level }),
    onProgress: (scope, label, pct) => progress.push({ scope, label, pct }),
    env: { VT_DL_MAX_CONCURRENT: String(maxConcurrent) }
  })

  return {
    queue,
    started,
    canceledJobs,
    logs,
    progress,
    release: (jobId: string) => {
      gates.get(jobId)?.()
      gates.delete(jobId)
    }
  }
}

const tick = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0))

test('队列常量：默认 2、硬范围 1–6、VT_DL_MAX_CONCURRENT 越界钳制、重复键口径', () => {
  assert.equal(DOWNLOAD_MAX_CONCURRENT_DEFAULT, 2)
  assert.equal(DOWNLOAD_MAX_CONCURRENT_MIN, 1)
  assert.equal(DOWNLOAD_MAX_CONCURRENT_MAX, 6)
  assert.equal(resolveMaxConcurrent({}), 2)
  assert.equal(resolveMaxConcurrent({ VT_DL_MAX_CONCURRENT: '4' }), 4)
  assert.equal(resolveMaxConcurrent({ VT_DL_MAX_CONCURRENT: '0' }), 1)
  assert.equal(resolveMaxConcurrent({ VT_DL_MAX_CONCURRENT: '99' }), 6)
  assert.equal(resolveMaxConcurrent({ VT_DL_MAX_CONCURRENT: 'abc' }), 2)
  assert.equal(clampConcurrency(3), 3)
  assert.equal(clampConcurrency(Number.NaN), 2)
  assert.equal(
    duplicateKeyOf({ url: 'https://a', formatId: '137', height: null }),
    'https://a\u0000137\u00000'
  )
  assert.equal(
    duplicateKeyOf({ url: 'https://a', formatId: null, height: 720 }),
    'https://a\u0000\u0000720'
  )
})

test('队列并发来源：config 的 maxConcurrent 生效，VT_DL_MAX_CONCURRENT 优先', () => {
  // 设置页改并发后必须真的影响队列，而不只是界面数字（本轮回归锁定）。
  assert.equal(resolveInitialMaxConcurrent({}, 4), 4)
  assert.equal(resolveInitialMaxConcurrent({}, 99), 6)
  assert.equal(resolveInitialMaxConcurrent({}, 0), 1)
  assert.equal(resolveInitialMaxConcurrent({}, Number.NaN), 2)
  assert.equal(resolveInitialMaxConcurrent({ VT_DL_MAX_CONCURRENT: '3' }, 5), 3)
  assert.equal(resolveInitialMaxConcurrent({}, undefined), 2)

  const queue = new DownloadQueueService({ configuredConcurrency: 4 })
  assert.equal(queue.concurrency, 4)
})

test('队列：并发按上限运行、FIFO 空槽补位', async () => {
  const fx = queueFixture(2)
  const p1 = fx.queue.start({ jobId: 'j1', url: 'https://a' })
  const p2 = fx.queue.start({ jobId: 'j2', url: 'https://b' })
  const p3 = fx.queue.start({ jobId: 'j3', url: 'https://c' })
  const p4 = fx.queue.start({ jobId: 'j4', url: 'https://d' })
  await tick()
  await tick()

  assert.deepEqual(fx.started, ['j1', 'j2'], '并发上限 2 时只启动前两个')
  assert.equal(fx.queue.queuedCount, 2)
  assert.equal(fx.queue.runningCount, 2)

  fx.release('j1')
  await tick()
  await tick()
  assert.deepEqual(fx.started, ['j1', 'j2', 'j3'], 'j1 完成后 FIFO 补位 j3')

  fx.release('j3')
  await tick()
  await tick()
  assert.deepEqual(fx.started, ['j1', 'j2', 'j3', 'j4'])

  fx.release('j2')
  fx.release('j4')
  const results = await Promise.all([p1, p2, p3, p4])
  assert.equal(results.length, 4)
  assert.ok(results.every((result) => result.ok))
  assert.equal(fx.queue.queuedCount, 0)
  assert.equal(fx.queue.runningCount, 0)
  assert.ok(fx.logs.every((line) => line.scope === 'download'), '队列事件 scope 固定 download')

  // R5 集成约定：单任务 log / progress 一律以 `[<jobId>] ` 前缀开头，渲染层据此归属任务行。
  assert.ok(
    fx.progress.some((item) => item.label === '[j1] 排队中' && item.pct === 0),
    '入队应发 jobId 前缀的排队进度'
  )
  assert.ok(
    fx.progress.some((item) => item.label === '[j1] 下载中' && item.pct === 0),
    '开始下载应发 jobId 前缀的初始进度'
  )
  assert.ok(fx.progress.every((item) => /^\[j\d\] /.test(item.label)), 'progress 标签必须以 jobId 前缀开头')
  assert.ok(
    fx.logs.some((line) => line.text.startsWith('[j1] 已完成')),
    '完成日志必须以 jobId 前缀开头'
  )
  assert.ok(
    fx.logs.every((line) => line.text.startsWith('[队列]') || /^\[j\d\] /.test(line.text)),
    '单任务日志带 jobId 前缀，全局队列日志用 [队列] 前缀'
  )
})

test('队列：重复键（url+formatId/height）在 queued/running 存在即拒 duplicate-queue，不占槽', async () => {
  const fx = queueFixture(2)
  void fx.queue.start({ jobId: 'j1', url: 'https://a', formatId: '137' })
  void fx.queue.start({ jobId: 'j2', url: 'https://b', formatId: '137' })
  await tick()
  await tick()

  const dup = await fx.queue.start({ jobId: 'j3', url: 'https://a', formatId: '137' })
  assert.equal(dup.ok, false)
  if (!dup.ok) {
    assert.equal(dup.status, 'failed')
    assert.equal(dup.error.code, 'duplicate-queue')
    assert.equal(dup.jobId, 'j3')
  }
  assert.equal(fx.queue.queuedCount + fx.queue.runningCount, 2, '重复任务不得占槽')

  // formatId 不同 → 不同键，可以入队。
  const queued = fx.queue.start({ jobId: 'j4', url: 'https://a', formatId: '136' })
  await tick()
  await tick()
  assert.equal(fx.queue.queuedCount + fx.queue.runningCount, 3)
  fx.release('j1')
  fx.release('j2')
  await tick()
  await tick()
  assert.ok(fx.started.includes('j4'), 'j1/j2 完成后 j4 应补位')
  fx.release('j4')
  await queued
})

test('队列：排队取消直接 resolve canceled，不 spawn；运行中取消走 cancel op', async () => {
  const fx = queueFixture(1)
  const p1 = fx.queue.start({ jobId: 'j1', url: 'https://a' })
  const p2 = fx.queue.start({ jobId: 'j2', url: 'https://b' })
  await tick()
  await tick()
  assert.deepEqual(fx.started, ['j1'])

  const cancelResult = await fx.queue.cancel({ jobId: 'j2' })
  assert.deepEqual(cancelResult, { ok: true, jobId: 'j2', accepted: true, state: 'cancelled', error: null })
  const queuedResult = await p2
  assert.equal(queuedResult.ok, false)
  if (!queuedResult.ok) {
    assert.equal(queuedResult.status, 'canceled')
    assert.equal(queuedResult.jobId, 'j2')
    assert.equal(queuedResult.error.code, 'canceled')
  }
  assert.deepEqual(fx.started, ['j1'], '排队取消不得 spawn')
  assert.deepEqual(fx.canceledJobs, [], '排队取消不调用 download-cancel op')

  const runningCancel = await fx.queue.cancel({ jobId: 'j1', waitMs: 100 })
  assert.equal(runningCancel.ok, true)
  if (runningCancel.ok) assert.equal(runningCancel.state, 'cancelled')
  assert.deepEqual(fx.canceledJobs, ['j1'], '运行中取消必须走 cancel op')

  fx.release('j1')
  await p1

  // 不在队列（未知任务）：直调适配层，not-running 幂等。
  const unknown = await fx.queue.cancel({ jobId: 'nope' })
  assert.equal(unknown.ok, true)
  if (unknown.ok) assert.equal(unknown.state, 'not-running')
  assert.deepEqual(fx.canceledJobs, ['j1', 'nope'])
})

test('队列：调低并发不打断运行中，只影响下一次补位', async () => {
  const fx = queueFixture(3)
  const p1 = fx.queue.start({ jobId: 'j1', url: 'https://a' })
  const p2 = fx.queue.start({ jobId: 'j2', url: 'https://b' })
  const p3 = fx.queue.start({ jobId: 'j3', url: 'https://c' })
  const p4 = fx.queue.start({ jobId: 'j4', url: 'https://d' })
  await tick()
  await tick()
  assert.equal(fx.queue.runningCount, 3)
  assert.equal(fx.queue.queuedCount, 1)

  fx.queue.setMaxConcurrent(1)
  assert.equal(fx.queue.concurrency, 1)
  assert.equal(fx.queue.runningCount, 3, '运行中的任务不得被打断')
  assert.equal(fx.queue.queuedCount, 1, '排队任务保留')

  fx.release('j1')
  await tick()
  await tick()
  assert.deepEqual(fx.started, ['j1', 'j2', 'j3'], 'j1 完成后不补位（上限 1，仍有 2 个运行中）')
  assert.equal(fx.queue.queuedCount, 1)

  fx.release('j2')
  fx.release('j3')
  await tick()
  await tick()
  assert.deepEqual(fx.started, ['j1', 'j2', 'j3', 'j4'], '空出槽位后 j4 才补位')
  fx.release('j4')
  await Promise.all([p1, p2, p3, p4])
})

test('队列：cancelAll 先取消排队（直接 resolve），运行中发取消请求', async () => {
  const fx = queueFixture(1)
  const p1 = fx.queue.start({ jobId: 'j1', url: 'https://a' })
  const p2 = fx.queue.start({ jobId: 'j2', url: 'https://b' })
  await tick()
  await tick()

  await fx.queue.cancelAll('测试退出')
  const queuedResult = await p2
  assert.equal(queuedResult.ok, false)
  if (!queuedResult.ok) assert.equal(queuedResult.status, 'canceled')

  // 运行中的任务收到了取消请求；取消优先：即使底层迟到返回成功，终态也必须是 canceled。
  assert.deepEqual(fx.canceledJobs, ['j1'])
  fx.release('j1')
  const runningResult = await p1
  assert.equal(runningResult.ok, false)
  if (!runningResult.ok) assert.equal(runningResult.status, 'canceled')
})

test('队列：暂停释放槽位，继续先拿槽再恢复并复用同一 runner', async () => {
  const gates = new Map<string, (value: DownloadRunResult) => void>()
  const started: string[] = []
  let pauseCalls = 0
  let resumeCalls = 0
  const queue = new DownloadQueueService({
    env: { VT_DL_MAX_CONCURRENT: '1' } as NodeJS.ProcessEnv,
    runner: (options) => {
      started.push(options.jobId)
      return new Promise<DownloadRunResult>((resolve) => gates.set(options.jobId, resolve))
    },
    pauser: async (options) => {
      pauseCalls += 1
      return { ok: true, jobId: options.jobId, accepted: true, state: 'paused', error: null }
    },
    resumer: async (options) => {
      resumeCalls += 1
      return { ok: true, jobId: options.jobId, accepted: true, state: 'running', error: null }
    }
  })
  const okResult = (jobId: string): DownloadRunResult => ({
    ok: true,
    status: 'ok',
    jobId,
    title: jobId,
    durationSec: 1,
    dir: `C:\\out\\${jobId}`,
    video: `C:\\out\\${jobId}\\v.mp4`,
    nFiles: 1,
    error: null
  })

  const p1 = queue.start({ jobId: 'p1', url: 'https://a/p1', formatId: '137', height: 1080 })
  await tick()
  assert.equal(queue.runningCount, 1)
  const paused = await queue.pause('p1')
  assert.equal(paused.ok, true)
  if (paused.ok) assert.equal(paused.state, 'paused')
  assert.equal(pauseCalls, 1)
  assert.equal(queue.runningCount, 0)

  // 暂停释放的槽位立即让给排队任务
  const p2 = queue.start({ jobId: 'p2', url: 'https://a/p2', formatId: '137', height: 1080 })
  await tick()
  assert.deepEqual(started, ['p1', 'p2'])

  // 继续请求先排回队列（槽位被 p2 占用，状态 resuming），p2 结束后才调用 resumer
  const resuming = await queue.resume('p1')
  assert.equal(resuming.ok, true)
  if (resuming.ok) assert.equal(resuming.state, 'resuming')
  await tick()
  assert.equal(resumeCalls, 0)

  gates.get('p2')?.(okResult('p2'))
  const r2 = await p2
  assert.equal(r2.ok, true)
  await tick()
  await tick()
  assert.equal(resumeCalls, 1)
  assert.deepEqual(started, ['p1', 'p2'], '恢复不得重新创建 runner')
  assert.equal(queue.runningCount, 1)

  gates.get('p1')?.(okResult('p1'))
  const r1 = await p1
  assert.equal(r1.ok, true)
  if (r1.ok) assert.equal(r1.jobId, 'p1')
  queue.dispose()
})
