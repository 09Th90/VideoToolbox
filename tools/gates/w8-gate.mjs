#!/usr/bin/env node
// @version 4.22.5

/**
 * W8 退出门禁（plan v2 §8.5）：学习闭环 / 评测扩展 / 安全混沌性能 / Electron 四形态（含回滚演练）。
 * 串行跑（并发回归 + Electron 会 CPU 争抢致假超时），结果归档 docs/gates/w8-results.json。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'w8-results.json')
const SUITES = [
  'test:calib:learning',
  'test:calib:promote',
  'test:host:kb',
  'test:eval:v3',
  'test:security:v3',
  'test:host:chaos',
  'test:perf:v3',
  'test:host:calib:electron'
]

function run(label) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn('npm.cmd', ['run', label], { cwd: ROOT, shell: true })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
      process.stdout.write(chunk)
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
      process.stderr.write(chunk)
    })
    child.on('close', (code) =>
      resolve({
        script: label,
        ok: code === 0,
        exitCode: code,
        durationMs: Date.now() - started,
        tail: output.trimEnd().split(/\r?\n/).slice(-16).join('\n')
      })
    )
  })
}

const results = []
for (const label of SUITES) {
  console.log(`\n=== ${label} ===`)
  const result = await run(label)
  console.log(result.ok ? `PASS ${label}` : `FAIL ${label} (exit ${result.exitCode})`)
  results.push(result)
}

const payload = {
  gate: 'W8',
  generatedAt: new Date().toISOString(),
  node: process.version,
  plan: 'VT-CalibAgent v3 plan v2 §8.5',
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== W8 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)