#!/usr/bin/env node
// @version 4.22.5

/**
 * G1（P1 Host 接入）门禁：路径解析 / 完整性 / headless RPC / IPC 契约 / Electron 生命周期。
 * 用法：node tools/gates/g1-gate.mjs
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'g1-results.json')
const SUITES = ['test:host:paths', 'test:ipc', 'test:host:stdio', 'test:host:electron']

function tail(text, lines = 10) {
  return text.trimEnd().split(/\r?\n/).slice(-lines).join('\n')
}

function run(script) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn('npm.cmd', ['run', script], {
      cwd: ROOT,
      shell: true,
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
    })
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
      resolve({ script, ok: code === 0, exitCode: code, durationMs: Date.now() - started, tail: tail(output) })
    )
  })
}

const results = []
for (const suite of SUITES) {
  console.log(`\n=== ${suite} ===`)
  const result = await run(suite)
  console.log(result.ok ? `PASS ${suite} (${result.durationMs} ms)` : `FAIL ${suite} (exit ${result.exitCode})`)
  results.push(result)
}

const payload = {
  gate: 'G1',
  generatedAt: new Date().toISOString(),
  node: process.version,
  electron: '45.5.0',
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== G1 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)
