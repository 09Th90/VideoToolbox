#!/usr/bin/env node
// @version 4.22.5

/**
 * blocks 假绿正向门禁：在 `apps/desktop/src` 布局下放一个已知违规，
 * 断言扫描器必须报出该规则并以非 0 退出；同时断言无效根必须抛错。
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CHECKER = path.join(HERE, 'check-blocks.mjs')
const FIXTURE = path.join(HERE, 'fixtures', 'positive-v2')

function run(args) {
  return spawnSync(process.execPath, [CHECKER, ...args], { encoding: 'utf8' })
}

let failed = false

const positive = run(['--root', FIXTURE, '--json'])
let parsed = null
try {
  parsed = JSON.parse(positive.stdout)
} catch {
  parsed = null
}
const bareIpc = parsed?.rules?.find((rule) => rule.id === 'bare-ipc')?.count ?? 0
const positivePass = positive.status === 1 && bareIpc > 0
if (!positivePass) failed = true
console.log(
  `[${positivePass ? 'PASS' : 'FAIL'}] apps/desktop 布局违规样本：exit=${positive.status}, bare-ipc=${bareIpc}（要求 exit=1 且 count>0）`
)

const invalid = run(['--root', path.join(HERE, 'fixtures', '__missing-root__')])
const invalidPass = invalid.status === 2
if (!invalidPass) failed = true
console.log(`[${invalidPass ? 'PASS' : 'FAIL'}] 无效扫描根：exit=${invalid.status}（要求 2，禁止静默 0 违规）`)

console.log(failed ? 'BLOCKS POSITIVE GATE FAILED' : 'BLOCKS POSITIVE GATE PASSED')
process.exit(failed ? 1 : 0)
