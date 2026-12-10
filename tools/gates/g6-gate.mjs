#!/usr/bin/env node
// @version 4.22.5

/** G6（P6 校准作业）：作业服务/事件桥、IPC 契约、桌面构建、密钥扫描。 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'g6-results.json')
const SUITES = [
  ['typecheck:desktop', ['run', 'typecheck', '-w', '@vt/desktop']],
  ['build:desktop', ['run', 'build', '-w', '@vt/desktop']],
  ['test:ipc', ['run', 'test:ipc']],
  ['test:cockpit', ['run', 'test:cockpit']]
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
  gate: 'G6',
  generatedAt: new Date().toISOString(),
  node: process.version,
  package: '@vt/desktop/calib-agent',
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== G6 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)
