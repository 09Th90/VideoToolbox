#!/usr/bin/env node
// @version 4.22.5

/** G7（P7 评测/学习/安全/性能）门禁：黄金评测、拒绝聚类、安全、1000 cue、黄金回归。 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'g7-results.json')
const SUITES = [
  ['eval:calib', ['run', 'eval:calib']],
  ['test:eval', ['run', 'test:eval']],
  ['test:security', ['run', 'test:security']],
  ['test:perf', ['run', 'test:perf']],
  ['test:calib', ['run', 'test:calib']],
  ['golden:check', ['run', 'golden:check']]
]

function run(label, args) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn('npm.cmd', args, { cwd: ROOT, shell: true })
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
        tail: output.trimEnd().split(/\r?\n/).slice(-18).join('\n')
      })
    )
  })
}

const results = []
for (const [label, args] of SUITES) {
  console.log(`\n=== ${label} ===`)
  const result = await run(label, args)
  console.log(result.ok ? `PASS ${label}` : `FAIL ${label} (exit ${result.exitCode})`)
  results.push(result)
}

const payload = {
  gate: 'G7',
  generatedAt: new Date().toISOString(),
  node: process.version,
  package: '@vt/eval/security/perf',
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== G7 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)
