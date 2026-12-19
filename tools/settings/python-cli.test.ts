// @version 4.26.0

/**
 * python-cli stdout/stderr 缓冲单测（纯 Node，跨平台）。
 *
 * 覆盖：
 * - 多字节中文被拆成 1 字节 chunk 时，缓冲与 onStdout 均不乱码；
 * - 超上限截断落在多字节字符中间时不产生 U+FFFD，且字节数不超上限；
 * - 大量小 chunk 在上限内完整返回（O(n) 缓冲）；
 * - stderr 行回调、CRLF 与未换行尾部处理正常。
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { createPythonCliRunner } from '../../apps/desktop/src/main/services/python-cli'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const ENTRY = path.join(ROOT, 'tools', 'settings', 'fixtures', 'python-cli-emitter.mjs')

function runnerFor(timeoutMs = 15000) {
  return createPythonCliRunner({
    root: ROOT,
    executable: process.execPath,
    entry: ENTRY,
    timeoutMs
  })
}

test('stdout 多字节字符跨 chunk 拆分：结果与 onStdout 均无乱码', async () => {
  const seen: string[] = []
  const outcome = await runnerFor()({
    args: ['utf8'],
    maxStdoutBytes: 1024 * 1024,
    onStdout: (chunk) => seen.push(chunk)
  })
  assert.equal(outcome.timedOut, false)
  assert.equal(outcome.code, 0)
  const expected = '你好，世界！字幕校准测试 ABC 123'
  assert.equal(outcome.stdout, expected)
  assert.equal(seen.join(''), expected)
  assert.equal(outcome.stdout.includes('\uFFFD'), false)
})

test('stdout 超上限截断保留完整 UTF-8 边界且字节数不超限', async () => {
  const limit = 10
  const outcome = await runnerFor()({
    args: ['overlimit'],
    maxStdoutBytes: limit
  })
  assert.equal(outcome.timedOut, false)
  assert.equal(outcome.stdoutLimitHit, true)
  assert.ok(Buffer.byteLength(outcome.stdout, 'utf8') <= limit)
  assert.equal(outcome.stdout.includes('\uFFFD'), false)
  assert.ok('中文边界测试🙂'.repeat(100).startsWith(outcome.stdout))
})

test('大量小 chunk 在上限内完整返回', async () => {
  const count = 1200
  const expected = '中文大响应🙂'.repeat(128).repeat(count)
  const outcome = await runnerFor(30000)({
    args: ['large', String(count)],
    maxStdoutBytes: Buffer.byteLength(expected, 'utf8') + 1024
  })
  assert.equal(outcome.timedOut, false)
  assert.equal(outcome.stdoutLimitHit, undefined)
  assert.equal(outcome.stdout.length, expected.length)
  assert.equal(outcome.stdout, expected)
})

test('stderr 按行回调与 CRLF/残余尾部处理正常', async () => {
  const lines: string[] = []
  const outcome = await runnerFor()({
    args: ['stderr'],
    maxStdoutBytes: 1024,
    onStderrLine: (line) => lines.push(line)
  })
  assert.equal(outcome.timedOut, false)
  assert.equal(outcome.stdout, '{"ok":true}')
  assert.deepEqual(lines, ['第一行中文', 'second line', 'tail without newline'])
  assert.match(outcome.stderr, /第一行中文/)
  assert.match(outcome.stderr, /tail without newline/)
})