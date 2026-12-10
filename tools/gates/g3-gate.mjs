#!/usr/bin/env node
// @version 4.22.5

/** G3（P3 Python MCP 领域引擎）门禁：工具契约、Host 连通、黄金语料等价。 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'gates', 'g3-results.json')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const SUITES = ['test:calib:mcp', 'test:calib:schema', 'test:calib:host', 'test:calib:parity']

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

const fixtures = fs.readdirSync(path.join(ROOT, 'tools', 'fixtures')).filter((name) => name.endsWith('.srt')).sort()
const python = spawnSync('py', ['-3.12', '--version'], { encoding: 'utf8' })
const payload = {
  gate: 'G3',
  generatedAt: new Date().toISOString(),
  node: process.version,
  python: (python.stdout || python.stderr || '').trim(),
  server: {
    file: path.relative(ROOT, SERVER).replaceAll('\\', '/'),
    bytes: fs.statSync(SERVER).size,
    sha256: createHash('sha256').update(fs.readFileSync(SERVER)).digest('hex'),
    tools: 15
  },
  fixtures: { count: fixtures.length, names: fixtures },
  suites: results,
  passed: results.filter((item) => item.ok).length,
  failed: results.filter((item) => !item.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
console.log(`\n=== G3 ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
process.exit(payload.failed === 0 ? 0 : 1)
