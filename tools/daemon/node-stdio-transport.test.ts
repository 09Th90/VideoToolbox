/**
 * 公共 daemon transport / 错误基类 / 旗标守卫纯 Node 单测。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DaemonError,
  EXIT_CODES,
  assertNoForbiddenFlags,
  createNodeStdioTransport,
  type StdioDaemonTransport
} from '../../apps/desktop/src/main/services/stdio-daemon-supervisor'

class TestDaemonError extends DaemonError<'spawn-failed' | 'timeout'> {}

function waitFor<T>(register: (resolve: (value: T) => void) => void, label: string, ms = 10000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待超时：${label}`)), ms)
    register((value) => {
      clearTimeout(timer)
      resolve(value)
    })
  })
}

function nodeTransport(script: string, env?: NodeJS.ProcessEnv): StdioDaemonTransport {
  return createNodeStdioTransport({
    executable: process.execPath,
    args: ['-e', script],
    cwd: process.cwd(),
    env,
    onSpawnError: (executable, error) => new TestDaemonError(
      'spawn-failed',
      `无法启动测试 daemon（${executable}）：${(error as Error).message}`
    )
  })
}

test('EXIT_CODES 与 DaemonError 保留约定值与子类类名', () => {
  assert.deepEqual(EXIT_CODES, { OK: 0, CRASH: 1, ALREADY_RUNNING: 2, REFUSE_PROD_STATE: 3 })
  assert.equal(Object.isFrozen(EXIT_CODES), true)
  const error = new TestDaemonError('timeout', '超时')
  assert.equal(error.name, 'TestDaemonError')
  assert.equal(error.code, 'timeout')
  assert.equal(error.message, '超时')
  assert.ok(error instanceof Error)
})

test('assertNoForbiddenFlags 精确匹配并按调用方构造错误', () => {
  const forbidden = ['--fake-stages', '--allow-prod-state'] as const
  assert.doesNotThrow(() => assertNoForbiddenFlags(['entry.py', '--data-root', '/tmp/x'], forbidden, (m) => new TestDaemonError('spawn-failed', m)))
  assert.doesNotThrow(() => assertNoForbiddenFlags(['entry.py', '--fake-stages=1'], forbidden, (m) => new TestDaemonError('spawn-failed', m)))
  assert.throws(
    () => assertNoForbiddenFlags(['entry.py', '--allow-prod-state', '--fake-stages'], forbidden, (m) => new TestDaemonError('spawn-failed', m)),
    (error: unknown) => {
      assert.ok(error instanceof TestDaemonError)
      assert.equal(error.code, 'spawn-failed')
      assert.match(error.message, /--allow-prod-state \/ --fake-stages/)
      return true
    }
  )
})

test('createNodeStdioTransport：UTF-8 环境、stdout 原样转发、stderr 行切分与 close', async () => {
  const transport = nodeTransport(
    [
      "process.stdout.write('ready\\n')",
      "process.stderr.write('第一段')",
      "setTimeout(() => process.stderr.write('中文\\r\\n\\n  \\nok\\n'), 25)",
      "process.stdin.on('data', (chunk) => process.stdout.write('echo:' + chunk))",
      "process.stdin.on('end', () => setTimeout(() => process.exit(7), 60))"
    ].join(';'),
    { PYTHONIOENCODING: 'gbk', PYTHONUTF8: '0' }
  )
  assert.equal(typeof transport.pid, 'number')

  const stderr: string[] = []
  transport.onStderr((line) => stderr.push(line))
  const chunks: string[] = []
  transport.onData((chunk) => chunks.push(chunk))
  const closed = waitFor<number | null>((resolve) => transport.onClose(resolve), 'close')
  assert.equal(transport.write('你好'), true)
  transport.end()
  assert.equal(await closed, 7)
  assert.match(chunks.join(''), /ready/)
  assert.match(chunks.join(''), /echo:你好/)
  assert.deepEqual(stderr, ['第一段中文', 'ok'])
  assert.equal(transport.write('已关闭'), false)
  transport.end()
})

test('createNodeStdioTransport：显式 UTF-8 覆盖 launch env', async () => {
  const transport = nodeTransport("process.stdout.write(String(process.env.PYTHONIOENCODING) + '|' + String(process.env.PYTHONUTF8))", {
    PYTHONIOENCODING: 'gbk',
    PYTHONUTF8: '0'
  })
  const chunks: string[] = []
  transport.onData((chunk) => chunks.push(chunk))
  await waitFor<number | null>((resolve) => transport.onClose(resolve), 'close')
  assert.equal(chunks.join(''), 'utf-8|1')
})

test('createNodeStdioTransport：stderr 无换行尾部只保留 256 KiB', async () => {
  const transport = nodeTransport(
    [
      "process.stderr.write('x'.repeat(300 * 1024))",
      "setTimeout(() => { process.stderr.write('尾\\n'); process.exit(0) }, 60)"
    ].join(';')
  )
  const lines: string[] = []
  transport.onStderr((line) => lines.push(line))
  await waitFor<number | null>((resolve) => transport.onClose(resolve), 'close')
  assert.equal(lines.length, 1)
  assert.equal(lines[0].length, 256 * 1024 + 1)
  assert.equal(lines[0].endsWith('尾'), true)
})

test('createNodeStdioTransport：同步 spawn 失败映射为调用方错误', () => {
  assert.throws(
    () => createNodeStdioTransport({
      executable: '',
      args: [],
      cwd: process.cwd(),
      onSpawnError: (executable, error) => new TestDaemonError('spawn-failed', `无法启动(${executable})：${(error as Error).message}`)
    }),
    (error: unknown) => {
      assert.ok(error instanceof TestDaemonError)
      assert.equal(error.code, 'spawn-failed')
      assert.match(error.message, /无法启动\(\)：/)
      return true
    }
  )
})

test('createNodeStdioTransport：异步 error 事件透传', async () => {
  const transport = createNodeStdioTransport({
    executable: process.execPath + '-definitely-missing',
    args: [],
    cwd: process.cwd(),
    onSpawnError: (executable, error) => new TestDaemonError('spawn-failed', `${executable}: ${(error as Error).message}`)
  })
  const error = await waitFor<Error>((resolve) => transport.onError(resolve), 'error')
  assert.match(error.message, /ENOENT/)
})