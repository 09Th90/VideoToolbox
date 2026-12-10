#!/usr/bin/env node
// @version 4.22.5

/** G2（P2 Agent Core）门禁：无 Electron，纯 Node。 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'g2-results.json')
const SUITES = ['test:agent-core']

function run(script) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn('npm.cmd', ['run', script], { cwd: ROOT, shell: true })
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
        script,
        ok: code === 0,
        exitCode: code,
        durationMs: Date.now() - started,
        tail: output.trimEnd().split(/\r?\n/).slice(-12).join('\n')
      })
    )
  })
}

const results = []
for (const suite of SUITES) {
  console.log(`\n=== ${suite} ===`)
  const result = await run(suite)
  console.log(result.ok ? `PASS ${suite}` : `FAIL ${suite} (exit ${result.exitCode})`)
  results.push(result)
}
const payload = {
  gate: 'G2',
  generatedAt: new Date().toISOString(),
  node: process.version,
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== G2 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)
