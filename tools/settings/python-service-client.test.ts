/**
 * python-service-client 公共协议层单测（纯 fake runner，不启动真实服务）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { LogLevel, LogScope } from '../../apps/desktop/src/shared/types'
import {
  PythonCliError,
  configurePythonCli,
  resetPythonCliConfig,
  type PythonCliOutcome
} from '../../apps/desktop/src/main/services/python-cli'
import {
  createPythonServiceInvoker,
  redactSecrets,
  resolvePythonServiceConfig,
  type PythonServiceCall,
  type PythonServiceInvokerOptions,
  type PythonServiceStatus
} from '../../apps/desktop/src/main/services/python-service-client'

type Op = 'probe' | 'run'
type Code =
  | 'invalid-request'
  | 'engine-error'
  | 'timeout'
  | 'canceled'
  | 'internal'
  | 'response-too-large'

interface Meta {
  speed?: number | null
  eta?: number | null
  stage?: string | null
}

function cleanup(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}

function entryRootWith(relative: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-service-entry-'))
  if (relative) {
    const file = path.join(dir, ...relative.split('/'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '# fake entry', 'utf8')
  }
  return dir
}

function outcome(partial: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial }
}

function okOutcome(call: PythonServiceCall<Op>, body: Record<string, unknown>, extra: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: true,
      status: 'ok',
      error: null,
      result: body
    }),
    ...extra
  })
}

function failureOutcome(
  call: PythonServiceCall<Op>,
  status: 'failed' | 'timeout' | 'canceled' | 'partial',
  code: Code,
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

function makeInvoker(
  overrides: Partial<PythonServiceInvokerOptions<Op, PythonServiceStatus, Meta>> = {}
) {
  return createPythonServiceInvoker<Op, Code, PythonServiceStatus, Meta>({
    serviceName: '测试服务',
    opTimeouts: { probe: 1000, run: 0 },
    idleTimeoutMs: 180_000,
    maxStdoutBytes: 32 * 1024 * 1024,
    resolveConfig: () => {
      throw new Error('注入 runner 时不应解析入口')
    },
    scopeForOp: 'download',
    ...overrides
  })
}

// ============================================================
// 1. 入口解析
// ============================================================

const ENTRY_SPEC = {
  envKey: 'VT_DEMO_ENTRY',
  entryPattern: /(?:^|[\\/])(?:_demo_cli|_demo_service)\.py$/,
  defaultRel: ['src', 'features', '_demo_cli.py'],
  label: '演示服务'
} as const

test('入口解析：默认入口、env 覆盖、configure 匹配覆盖及不匹配守卫', () => {
  const root = entryRootWith('src/features/_demo_cli.py')
  try {
    const defaultPath = path.join(root, 'src', 'features', '_demo_cli.py')
    const envPath = path.join(root, 'src', 'features', '_demo_service.py')
    fs.writeFileSync(envPath, '# env', 'utf8')

    resetPythonCliConfig()
    const byDefault = resolvePythonServiceConfig({ ...ENTRY_SPEC, env: { VT_PYTHON_ROOT: root } })
    assert.equal(byDefault.entry, defaultPath)

    const byEnv = resolvePythonServiceConfig({
      ...ENTRY_SPEC,
      env: { VT_PYTHON_ROOT: root, VT_DEMO_ENTRY: envPath }
    })
    assert.equal(byEnv.entry, envPath)

    // configurePythonCli.entry 文件名不匹配时必须忽略，落到 env 候选。
    configurePythonCli({ root, executable: process.execPath, entry: path.join(root, 'agent_cli.py') })
    const guarded = resolvePythonServiceConfig({
      ...ENTRY_SPEC,
      env: { VT_PYTHON_ROOT: root, VT_DEMO_ENTRY: envPath }
    })
    assert.equal(guarded.entry, envPath, '不匹配 entryPattern 的显式入口不得抢占')

    // 匹配文件名时显式入口优先于 env。
    const overridePath = path.join(root, 'custom', '_demo_cli.py')
    fs.mkdirSync(path.dirname(overridePath), { recursive: true })
    fs.writeFileSync(overridePath, '# override', 'utf8')
    configurePythonCli({ root, executable: process.execPath, entry: overridePath })
    const byOverride = resolvePythonServiceConfig({
      ...ENTRY_SPEC,
      env: { VT_PYTHON_ROOT: root, VT_DEMO_ENTRY: envPath }
    })
    assert.equal(byOverride.entry, overridePath)
    assert.equal(byOverride.executable, process.execPath)
  } finally {
    resetPythonCliConfig()
    cleanup(root)
  }
})

test('入口解析：候选去重、missing-entry 列出候选、未配置/根不存在错误类型', () => {
  const root = entryRootWith(null)
  try {
    const missing = path.join(root, 'src', 'features', '_demo_cli.py')
    resetPythonCliConfig()
    configurePythonCli({ root, executable: process.execPath })
    assert.throws(
      () =>
        resolvePythonServiceConfig({
          ...ENTRY_SPEC,
          env: { VT_PYTHON_ROOT: root, VT_DEMO_ENTRY: missing }
        }),
      (error: unknown) => {
        assert.ok(error instanceof PythonCliError)
        assert.equal(error.kind, 'missing-entry')
        assert.match(error.message, /演示服务入口不存在/)
        assert.equal(error.message.split(missing).length - 1, 1, '相同路径候选必须去重')
        return true
      }
    )

    resetPythonCliConfig()
    assert.throws(
      () => resolvePythonServiceConfig({ ...ENTRY_SPEC, env: {} }),
      (error: unknown) => error instanceof PythonCliError && error.kind === 'not-configured'
    )
    assert.throws(
      () =>
        resolvePythonServiceConfig({
          ...ENTRY_SPEC,
          env: { VT_PYTHON_ROOT: path.join(root, 'not-there') }
        }),
      (error: unknown) => error instanceof PythonCliError && error.kind === 'missing-root'
    )
  } finally {
    resetPythonCliConfig()
    cleanup(root)
  }
})

// ============================================================
// 2. 信封、超时与异常
// ============================================================

test('请求信封：timeout 默认/覆盖、requestId 优先级、成功响应还原', async () => {
  const calls: PythonServiceCall<Op>[] = []
  const invoke = makeInvoker()
  const runner = async (call: PythonServiceCall<Op>) => {
    calls.push(call)
    return okOutcome(call, { value: 1 })
  }

  const first = await invoke('probe', { a: 1 }, { runner, requestId: () => 'from-deps' })
  assert.equal(first.envelope.ok, true)
  assert.equal(first.envelope.requestId, 'from-deps')
  assert.deepEqual(first.envelope.result, { value: 1 })
  assert.equal(calls[0].request.version, '1.0.0')
  assert.equal(calls[0].request.op, 'probe')
  assert.deepEqual(calls[0].request.params, { a: 1 })
  assert.equal(calls[0].timeoutMs, 1000)
  assert.equal(calls[0].idleTimeoutMs, 180_000)
  assert.equal(calls[0].maxStdoutBytes, 32 * 1024 * 1024)
  assert.deepEqual(calls[0].secrets, [])

  const second = await invoke(
    'run',
    {},
    { runner, requestId: () => 'from-deps' },
    { timeoutMs: 123.9, requestId: 'job-1', secrets: ['sk-x'] }
  )
  assert.equal(second.envelope.requestId, 'job-1')
  assert.equal(calls[1].timeoutMs, 123)
  assert.equal(calls[1].request.requestId, 'job-1')
  assert.deepEqual(calls[1].secrets, ['sk-x'])
})

test('信封校验负例：回显不一致 / 状态非法 / 结构矛盾 → internal；超限与空响应不解析', async () => {
  const invoke = makeInvoker()
  const base = {
    version: '1.0.0',
    op: 'probe',
    ok: true,
    status: 'ok',
    error: null,
    result: { value: 1 }
  }
  const badPayloads: Array<Record<string, unknown>> = [
    { ...base, requestId: 'other' },
    { ...base, requestId: 'x', op: 'run' },
    { ...base, requestId: 'x', version: '2.0.0' },
    { ...base, requestId: 'x', status: 'partial' },
    { ...base, requestId: 'x', error: { code: 'x', message: 'y' } },
    { ...base, requestId: 'x', result: null },
    { ...base, requestId: 'x', ok: false, status: 'ok', error: null, result: null },
    { ...base, requestId: 'x', ok: false, status: 'failed', error: null, result: null },
    { ...base, requestId: 'x', ok: false, status: 'failed', error: { code: 'x' }, result: null }
  ]
  for (const [index, payload] of badPayloads.entries()) {
    const { envelope } = await invoke(
      'probe',
      {},
      { runner: async () => outcome({ stdout: JSON.stringify(payload) }) }
    )
    assert.equal(envelope.ok, false, `负例 ${index}`)
    assert.equal(envelope.error?.code, 'internal', `负例 ${index}`)
    assert.match(envelope.error?.message || '', /不符合 1\.0\.0 契约/)
  }

  const malformed = await invoke(
    'probe',
    {},
    { runner: async () => outcome({ stdout: '{broken' }) }
  )
  assert.equal(malformed.envelope.error?.code, 'internal')

  const empty = await invoke(
    'probe',
    {},
    { runner: async () => outcome({ code: 7, stdout: '  ' }) }
  )
  assert.match(empty.envelope.error?.message || '', /未返回响应（退出码 7）/)

  // 截断文本即使伪装成合法成功信封，也绝不解析。
  let call: PythonServiceCall<Op> | null = null
  const truncated = await invoke(
    'probe',
    {},
    {
      runner: async (c) => {
        call = c
        return okOutcome(c, { value: 1 }, { stdoutLimitHit: true })
      }
    }
  )
  assert.ok(call)
  assert.equal(truncated.envelope.status, 'failed')
  assert.equal(truncated.envelope.error?.code, 'response-too-large')
  assert.match(truncated.envelope.error?.message || '', /32 MiB/)
})

test('超时 / 取消 / 半成品：策略差异由 invoker 配置控制', async () => {
  const idle = makeInvoker()
  const idleResult = await idle(
    'probe',
    {},
    { runner: async () => outcome({ code: null, timedOut: true, timeoutKind: 'idle' }) },
    { hasPartialOutput: () => true }
  )
  assert.equal(idleResult.envelope.status, 'timeout')
  assert.equal(idleResult.envelope.error?.retryable, false)
  assert.equal(idleResult.envelope.error?.partialOutput, true)
  assert.match(idleResult.envelope.error?.message || '', /180s 无任何输出/)

  const hard = await idle(
    'probe',
    {},
    { runner: async () => outcome({ code: null, timedOut: true, timeoutKind: 'hard' }) }
  )
  assert.match(hard.envelope.error?.message || '', /测试服务超时，已终止进程树/)

  const canceled = await idle(
    'probe',
    {},
    { runner: async () => outcome({ code: null, canceled: true }) },
    { hasPartialOutput: () => true }
  )
  assert.equal(canceled.envelope.status, 'canceled')
  assert.equal(canceled.envelope.error?.code, 'canceled')
  assert.equal(canceled.envelope.error?.partialOutput, true)

  const editorLike = createPythonServiceInvoker<Op, Code, 'ok' | 'failed' | 'timeout'>({
    serviceName: '编辑服务',
    opTimeouts: { probe: 1000, run: 0 },
    idleTimeoutMs: 180_000,
    maxStdoutBytes: 32 * 1024 * 1024,
    resolveConfig: () => {
      throw new Error('unused')
    },
    scopeForOp: 'edit',
    statuses: ['ok', 'failed', 'timeout'],
    allowPartialOutput: false,
    canceledAs: 'internal',
    timeoutRetryable: true
  })
  const canceledAsInternal = await editorLike(
    'probe',
    {},
    { runner: async () => outcome({ code: null, canceled: true }) }
  )
  assert.equal(canceledAsInternal.envelope.status, 'failed')
  assert.equal(canceledAsInternal.envelope.error?.code, 'internal')
  assert.equal((canceledAsInternal.envelope.error as { partialOutput?: boolean }).partialOutput, undefined)

  const mediaLike = makeInvoker({ timeoutRetryable: true })
  const retryable = await mediaLike(
    'probe',
    {},
    { runner: async () => outcome({ code: null, timedOut: true, timeoutKind: 'hard' }) }
  )
  assert.equal(retryable.envelope.error?.retryable, true)
})

test('响应失败信息与 runner 异常统一脱敏；已有 partialOutput 不被覆盖', async () => {
  const invoke = makeInvoker()
  const secret = 'sk-secret-9999'
  const fromEnvelope = await invoke(
    'probe',
    {},
    {
      runner: async (call) =>
        failureOutcome(call, 'partial', 'engine-error', `bad ${secret}`, {
          detail: `detail ${secret}`,
          retryable: true,
          partialOutput: true
        })
    },
    { secrets: [secret], hasPartialOutput: () => false }
  )
  assert.equal(fromEnvelope.envelope.error?.code, 'engine-error')
  assert.equal(fromEnvelope.envelope.error?.message, 'bad ***')
  assert.equal(fromEnvelope.envelope.error?.detail, 'detail ***')
  assert.equal(fromEnvelope.envelope.error?.partialOutput, true)

  const marked = await invoke(
    'probe',
    {},
    {
      runner: async (call) =>
        failureOutcome(call, 'failed', 'engine-error', 'failed', { detail: 'd' })
    },
    { hasPartialOutput: () => true }
  )
  assert.equal(marked.envelope.error?.partialOutput, true)

  const noPartial = await invoke(
    'probe',
    {},
    {
      runner: async (call) =>
        failureOutcome(call, 'failed', 'engine-error', 'failed', { detail: 'd' })
    },
    { hasPartialOutput: () => false }
  )
  assert.equal(noPartial.envelope.error?.partialOutput, false)

  const noHook = await invoke('probe', {}, {
    runner: async (call) =>
      failureOutcome(call, 'failed', 'engine-error', 'failed', { detail: 'd' })
  })
  assert.equal(Object.hasOwn(noHook.envelope.error || {}, 'partialOutput'), false)

  const thrown = await invoke(
    'probe',
    {},
    {
      runner: async () => {
        throw new PythonCliError('engine-error', `boom ${secret}`)
      }
    },
    { secrets: [secret] }
  )
  assert.equal(thrown.envelope.error?.code, 'internal')
  assert.equal(thrown.envelope.error?.message, 'boom ***')
})

// ============================================================
// 3. stderr NDJSON 与脱敏
// ============================================================

test('stderr NDJSON：requestId/seq 过滤、log/progress 分发、think 级别、fallback 与全路径脱敏', async () => {
  const secret = 'sk-stderr-secret-8899'
  const logs: Array<{ scope: LogScope; text: string; level: string }> = []
  const progress: Array<{ scope: LogScope; label: string; pct: number; meta?: Meta }> = []
  const invoke = makeInvoker({
    scopeForOp: (op) => (op === 'run' ? 'translate' : 'download'),
    logLevels: ['dim', 'info', 'ok', 'warn', 'err', 'think'],
    progressMeta: (event) => {
      const speed = typeof event.speed === 'number' && event.speed >= 0 ? event.speed : undefined
      const eta = typeof event.eta === 'number' && event.eta >= 0 ? Math.round(event.eta) : undefined
      const stage = typeof event.stage === 'string' && event.stage.trim() ? event.stage.trim() : undefined
      return speed !== undefined || eta !== undefined || stage !== undefined
        ? { speed: speed ?? null, eta: eta ?? null, stage: stage ?? null }
        : undefined
    }
  })

  const result = await invoke(
    'run',
    {},
    {
      runner: async (call) => {
        const requestId = call.request.requestId
        const emit = (payload: unknown) => call.onStderrLine?.(JSON.stringify(payload))
        emit({ type: 'log', requestId, seq: 1, level: 'info', message: `开始 ${secret}` })
        emit({ type: 'progress', requestId, seq: 2, label: `进度 ${secret}`, pct: 50.4, speed: 12, eta: 3.2, stage: 'dl' })
        emit({ type: 'log', requestId: 'other', seq: 3, level: 'err', message: '伪造' })
        emit({ type: 'log', requestId, seq: 2, level: 'ok', message: '重复' })
        emit({ type: 'log', requestId, seq: 3, level: 'think', message: '思考' })
        call.onStderrLine?.(`plain line with ${secret}`)
        call.onStderrLine?.('   ')
        return okOutcome(call, { done: true })
      },
      onLog: (scope, text, level) => logs.push({ scope, text, level: level as string }),
      onProgress: (scope, label, pct, meta) => progress.push({ scope, label, pct, meta })
    },
    { secrets: [secret] }
  )

  assert.equal(result.envelope.ok, true)
  assert.deepEqual(progress, [
    { scope: 'translate', label: '进度 ***', pct: 50, meta: { speed: 12, eta: 3, stage: 'dl' } }
  ])
  assert.equal(logs.some((line) => line.text.includes(secret)), false, '所有日志出口都必须脱敏')
  assert.equal(logs.some((line) => line.text === '伪造'), false, 'requestId 不匹配必须丢弃')
  assert.equal(logs.some((line) => line.text === '重复'), false, '重复 seq 必须丢弃')
  assert.ok(logs.some((line) => line.text === '开始 ***' && line.level === 'info'))
  assert.ok(logs.some((line) => line.text === '思考' && line.level === 'think'))
  assert.ok(logs.some((line) => line.text === 'plain line with ***' && line.level === 'dim'))
  assert.ok(logs.every((line) => line.scope === 'translate'))
})

test('redactSecrets：最长优先，避免短串破坏长串', () => {
  assert.equal(redactSecrets('key=abcdef / short=abc', ['abc', 'abcdef']), 'key=*** / short=***')
  assert.equal(redactSecrets('plain', []), 'plain')
})