#!/usr/bin/env node
// @version 4.22.5

/** G5（P5 记忆/隔离/评审）门禁：身份键、L0–L4、prev_changes、A/B 隔离、reviewer/arbiter。 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'g5-results.json')
const SUITES = [
  ['typecheck:calib-memory', ['run', 'typecheck', '-w', '@vt/calib-memory']],
  ['test:calib:memory', ['run', 'test:calib:memory']],
  ['test:calib:workflow:memory', ['run', 'test:calib:workflow:memory']],
  ['test:calib:workflow', ['run', 'test:calib:workflow']]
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
        tail: output.trimEnd().split(/\r?\n/).slice(-14).join('\n')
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
  gate: 'G5',
  generatedAt: new Date().toISOString(),
  node: process.version,
  package: '@vt/calib-memory',
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== G5 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)
