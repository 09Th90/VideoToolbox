/**
 * 第二轮密钥安全测试：argv / stdin / stdout / stderr / 异常 / 日志。
 *
 * 用真实 settings 服务 + fake runner，不启动 Python、不发起 AI / ASR 请求：
 * - 密钥只能经 stdin 进入服务；argv 不得出现；
 * - Python 即使回传明文，get / patch 的返回值也只给 configured + 掩码；
 * - 非零退出码的 stderr、真实子进程异常、日志输出都不得出现明文。
 *
 * 运行：npm run test:settings
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  SECRET_MASK,
  getSettings,
  patchSettings
} from '../../apps/desktop/src/main/services/settings'
import {
  createPythonCliRunner,
  type PythonCliOutcome,
  type PythonCliRunner
} from '../../apps/desktop/src/main/services/python-cli'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')

type RunnerCall = { args: string[]; stdin?: string; timeoutMs?: number }
type RecordingRunner = { runner: PythonCliRunner; calls: RunnerCall[] }

function recordingRunner(
  handler: (call: RunnerCall) => PythonCliOutcome | Promise<PythonCliOutcome>
): RecordingRunner {
  const calls: RunnerCall[] = []
  const runner: PythonCliRunner = async (request) => {
    const call: RunnerCall = { args: [...request.args], stdin: request.stdin, timeoutMs: request.timeoutMs }
    calls.push(call)
    return handler(call)
  }
  return { runner, calls }
}

function outcome(partial: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial }
}

function snapshotPayload(secret: string) {
  return {
    ok: true,
    settings: {
      dirs: { download: 'D:/downloads', dataRoot: 'D:/data' },
      ai: {
        enabled: true,
        key: secret,
        baseUrl: 'https://example.test/v1',
        textModel: 'glm-4.7-flash',
        visionModel: 'glm-4.6v-flash'
      },
      asr: {
        mode: 'service',
        baseUrl: 'https://asr.test/v1',
        key: secret + '-asr',
        model: 'whisper-1',
        prompt: '',
        protocol: 'auto',
        language: 'auto',
        smartSplit: true,
        wordTimestamps: false,
        localModel: '',
        localModelDir: ''
      }
    }
  }
}

function jsonOutcome(payload: unknown): PythonCliOutcome {
  return outcome({ stdout: JSON.stringify(payload) })
}

function assertNoSecret(text: string | Buffer | null | undefined, secret: string, where: string): void {
  const payload = Buffer.isBuffer(text) ? text.toString('utf8') : String(text ?? '')
  assert.equal(payload.includes(secret), false, `${where} 出现密钥明文`)
}

async function withConsoleCapture<T>(
  fn: () => Promise<T>
): Promise<{ result: T; logs: string }> {
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const original = Object.fromEntries(methods.map((method) => [method, console[method]]))
  const collected: string[] = []
  for (const method of methods) {
    ;(console as any)[method] = (...args: unknown[]) => {
      collected.push(args.map((arg) => String(arg)).join(' '))
    }
  }
  try {
    const result = await fn()
    return { result, logs: collected.join('\n') }
  } finally {
    for (const method of methods) (console as any)[method] = original[method]
  }
}

test('密钥 argv + stdin：patch 时 argv 无明文，密钥按 Python 契约进入 secret', async () => {
  const secret = 'sk-argv-stdin-1111'
  const { runner, calls } = recordingRunner(() => jsonOutcome(snapshotPayload(secret)))
  const result = await patchSettings({ ai: { secret } }, { runner })

  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['settings', 'patch', '--stdin', '--json'])
  for (const arg of calls[0].args) assertNoSecret(arg, secret, 'argv')
  const stdin = JSON.parse(calls[0].stdin || '{}') as Record<string, any>
  assert.equal(stdin.ai?.secret, secret, '密钥必须按 Python 契约经 stdin 传入')
  assert.equal(Object.prototype.hasOwnProperty.call(stdin.ai, 'key'), false, 'stdin 不得保留界面字段名 key')
})

test('密钥 stdout / 返回值：Python 回传明文时，get 与 patch 只回掩码', async () => {
  const secret = 'sk-return-2222'
  const getRun = recordingRunner(() => jsonOutcome(snapshotPayload(secret)))
  const getResult = await getSettings({ runner: getRun.runner })
  assert.equal(getResult.ok, true)
  assert.equal(getResult.snapshot?.ai.key.configured, true)
  assert.equal(getResult.snapshot?.ai.key.masked, SECRET_MASK)
  assertNoSecret(JSON.stringify(getResult), secret, 'settings:get 返回值')

  const patchRun = recordingRunner(() => jsonOutcome(snapshotPayload(secret)))
  const patchResult = await patchSettings({ ai: { textModel: 'glm-x' } }, { runner: patchRun.runner })
  assert.equal(patchResult.ok, true)
  assert.equal(patchResult.snapshot?.ai.key.configured, true)
  assert.equal(patchResult.snapshot?.ai.key.masked, SECRET_MASK)
  assertNoSecret(JSON.stringify(patchResult), secret, 'settings:patch 返回值')
  assertNoSecret(JSON.stringify(patchRun.calls), secret, 'settings:patch 调用记录')
})

test('密钥 stderr：非零退出码的 stderr 明文必须脱敏', async () => {
  const secret = 'sk-stderr-3333'
  const { runner } = recordingRunner(() =>
    outcome({ code: 3, stdout: JSON.stringify(snapshotPayload(secret)), stderr: 'trace key=' + secret })
  )
  const result = await patchSettings({ ai: { secret } }, { runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-exit')
  assert.equal(result.snapshot, undefined)
  assertNoSecret(result.error, secret, 'settings:patch 异常文本')
  assertNoSecret(JSON.stringify(result), secret, 'settings:patch 失败返回值')
})

test('密钥异常：真实子进程异常路径的 stderr 也必须脱敏', async () => {
  const secret = 'sk-subprocess-4444'
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-exception-'))
  const entry = path.join(temp, 'fail.js')
  fs.writeFileSync(
    entry,
    "process.stderr.write('fatal key=' + (process.env.VT_TEST_SECRET || '') + '\\n'); process.exit(1)\n",
    'utf8'
  )

  try {
    const runner = createPythonCliRunner({
      root: temp,
      executable: process.execPath,
      entry,
      timeoutMs: 5000,
      env: { ...process.env, VT_TEST_SECRET: secret }
    })
    const result = await patchSettings({ ai: { secret } }, { runner })

    assert.equal(result.ok, false)
    assert.equal(result.code, 'python-exit')
    assert.equal(result.snapshot, undefined)
    assertNoSecret(result.error, secret, '真实子进程异常文本')
    assertNoSecret(JSON.stringify(result), secret, '真实子进程失败返回值')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('密钥日志：服务调用期间 console 输出不含明文', async () => {
  const secret = 'sk-log-5555'
  const { runner } = recordingRunner(() => jsonOutcome(snapshotPayload(secret)))
  const { result, logs } = await withConsoleCapture(() => patchSettings({ ai: { secret } }, { runner }))

  assert.equal(result.ok, true)
  assertNoSecret(logs, secret, '服务日志')
  assertNoSecret(JSON.stringify(result), secret, '日志场景返回值')
})

test('密钥检测器：任一通道构造泄漏都会抛出（负向对照）', () => {
  const secret = 'sk-detector-6666'
  const channels: Array<[string, string]> = [
    ['argv', `--token ${secret}`],
    ['stdin', `{"ai":{"key":"${secret}"}}`],
    ['stdout', `ok key=${secret}`],
    ['stderr', `trace key=${secret}`],
    ['exception', `Error: key=${secret}`],
    ['log', `2026-11-27 key=${secret}`]
  ]
  for (const [channel, payload] of channels) {
    assert.throws(() => assertNoSecret(payload, secret, channel), /出现密钥明文/, `${channel} 泄漏未被检测到`)
  }
})

test('短密钥 1–5 字符：异常信封 / stderr / 返回值都不回显', async () => {
  for (const secret of ['z', 'zz', 'zzz', 'zzzz', 'zzzzz']) {
    const envelopeRun = recordingRunner(() =>
      jsonOutcome({ ok: false, error: { code: 'io_error', message: `save failed key=${secret}` } })
    )
    const envelope = await patchSettings({ ai: { secret } }, { runner: envelopeRun.runner })
    assert.equal(envelope.ok, false)
    assertNoSecret(JSON.stringify(envelope), secret, `${secret.length} 字密钥异常信封返回值`)

    const stderrRun = recordingRunner(() => outcome({ code: 3, stderr: `trace key=${secret}` }))
    const stderr = await patchSettings({ ai: { secret } }, { runner: stderrRun.runner })
    assert.equal(stderr.ok, false)
    assertNoSecret(JSON.stringify(stderr), secret, `${secret.length} 字密钥 stderr 返回值`)
  }
})
