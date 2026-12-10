#!/usr/bin/env node
// @version 4.22.5

/**
 * compare.mjs 自测：先证明「未实现时一定失败」，再证明容差与键集合规则符合预期。
 * 用法：node tools/parity/selftest.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const here = import.meta.dirname
const compare = path.join(here, 'compare.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-'))

const write = (name, value) => {
  const file = path.join(tmp, name)
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
  return file
}

const run = (a, b, extra = []) => {
  const r = spawnSync(process.execPath, [compare, '--golden', a, '--actual', b, '--json', ...extra], {
    encoding: 'utf8'
  })
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' }
}

const cases = []

const expect = (name, golden, actual, expectedCode, extra = []) => {
  const a = write(`g-${name}.json`, golden)
  const b = write(`a-${name}.json`, actual)
  const r = run(a, b, extra)
  const ok = r.code === expectedCode
  cases.push({ name, ok, code: r.code, expectedCode, detail: ok ? '' : (r.out + r.err).slice(0, 400) })
}

expect('identical', { a: 1, b: ['x', 2] }, { a: 1, b: ['x', 2] }, 0)
expect('ts-missing-key', { a: 1, b: 2 }, { a: 1 }, 1)
expect('ts-extra-key', { a: 1 }, { a: 1, b: 2 }, 1)
expect('string-diff', { s: '中文' }, { s: '中文 ' }, 1)
expect('number-tol-ok', { n: 1.0 }, { n: 1.0000004 }, 0)
expect('number-tol-fail', { n: 1.0 }, { n: 1.001 }, 1)
expect('array-order', { list: [1, 2] }, { list: [2, 1] }, 1)
expect('type-mismatch', { v: '1' }, { v: 1 }, 1)
expect('empty-vs-full', {}, { a: 1 }, 1)

fs.rmSync(tmp, { recursive: true, force: true })

let failed = 0
for (const c of cases) {
  const mark = c.ok ? 'ok  ' : 'FAIL'
  console.log(`${mark} ${c.name}（exit ${c.code}，期望 ${c.expectedCode}）`)
  if (!c.ok) {
    failed++
    if (c.detail) console.log('     ' + c.detail.replace(/\n/g, '\n     '))
  }
}
console.log(failed === 0 ? `\n${cases.length}/${cases.length} 通过：差异一定会被抓到` : `\n${failed} 项不符合预期`)
process.exit(failed === 0 ? 0 : 1)
