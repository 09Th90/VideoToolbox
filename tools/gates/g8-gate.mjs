#!/usr/bin/env node
// @version 4.22.5

/** G8（P8 打包/切换/删旧）门禁：安装目录、运行时、迁移、Cockpit、20 片源。 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'g8-results.json')
const SUITES = [
  ['verify:install', ['run', 'verify:install']],
  ['test:runtime', ['run', 'test:runtime']],
  ['test:settings', ['run', 'test:settings']],
  ['test:cockpit', ['run', 'test:cockpit']],
  ['test:real', ['run', 'test:real']]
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
        tail: output.trimEnd().split(/\r?\n/).slice(-16).join('\n')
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
  gate: 'G8',
  generatedAt: new Date().toISOString(),
  node: process.version,
  package: '@vt/desktop/release',
  installer: 'dist/installer/视频工具箱TS_Setup_v1.15.6.exe',
  installDir: 'D:\\VT-Clean',
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== G8 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)
