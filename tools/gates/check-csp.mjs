#!/usr/bin/env node

/**
 * 生产 CSP 门禁：检查 `npm run build` 产出的 renderer HTML。
 *
 * 规则：
 *   - 必须存在 CSP meta；
 *   - script-src 只能是 'self'（可选追加 vt-plugin: 以加载运行期插件模块），
 *     禁止 'unsafe-inline' / 'unsafe-eval' / 其他远程源；
 *   - connect-src 不得出现 localhost / 127.0.0.1 / ws:（生产走 IPC 与 file://）；
 *   - default-src 必须 'self'，object-src 必须 'none'。
 *
 * 开发态 index.html 的宽松 CSP 不在本门禁范围内（React Refresh 需要内联 preamble）。
 *
 * 用法：node tools/gates/check-csp.mjs [--root <工程根>] [--self-test]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(HERE, '../..')
const TARGETS = ['index.html', 'overlay.html']

function extractCsp(html) {
  const match = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i)
  return match ? match[1] : null
}

function directivesOf(csp) {
  const map = new Map()
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) continue
    map.set(tokens[0].toLowerCase(), tokens.slice(1))
  }
  return map
}

export function checkCspText(csp) {
  const problems = []
  if (!csp) return ['缺少 Content-Security-Policy meta']
  const map = directivesOf(csp)
  const script = map.get('script-src') || []
  const allowedScriptSources = ["'self'", 'vt-plugin:']
  const scriptValid =
    script.length >= 1 &&
    script.length <= allowedScriptSources.length &&
    script[0] === "'self'" &&
    new Set(script).size === script.length &&
    script.every((token) => allowedScriptSources.includes(token))
  if (!scriptValid) {
    problems.push(
      `script-src 只允许 'self' 与可选的 vt-plugin:，实际：${script.join(' ') || '(空)'}`
    )
  }
  const connect = map.get('connect-src') || []
  if (connect.length !== 1 || connect[0] !== "'self'") {
    problems.push(`connect-src 只允许 'self'，实际：${connect.join(' ') || '(空)'}`)
  }
  const def = map.get('default-src') || []
  if (def.length !== 1 || def[0] !== "'self'") {
    problems.push(`default-src 只允许 'self'，实际：${def.join(' ') || '(空)'}`)
  }
  const object = map.get('object-src') || []
  if (object.length !== 1 || object[0] !== "'none'") {
    problems.push(`object-src 只允许 'none'，实际：${object.join(' ') || '(空)'}`)
  }
  return problems
}

function checkRoot(root) {
  const renderer = path.join(root, 'apps', 'desktop', 'out', 'renderer')
  const results = []
  let failed = false
  for (const name of TARGETS) {
    const file = path.join(renderer, name)
    if (!fs.existsSync(file)) {
      results.push({ file: name, ok: false, problems: ['产物不存在，先执行 npm run build'] })
      failed = true
      continue
    }
    const problems = checkCspText(extractCsp(fs.readFileSync(file, 'utf8')))
    if (problems.length > 0) failed = true
    results.push({ file: name, ok: problems.length === 0, problems })
  }
  for (const entry of results) {
    console.log(`[${entry.ok ? 'PASS' : 'FAIL'}] ${entry.file}`)
    for (const problem of entry.problems) console.log(`  - ${problem}`)
  }
  console.log(failed ? 'CSP GATE FAILED' : 'CSP GATE PASSED')
  process.exitCode = failed ? 1 : 0
}

const GOOD = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'"
const GOOD_PLUGIN = "default-src 'self'; script-src 'self' vt-plugin:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'"
const BAD_SCRIPT = "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'"
const BAD_EVAL = "default-src 'self'; script-src 'self' vt-plugin: 'unsafe-eval'; connect-src 'self'; object-src 'none'"
const BAD_REMOTE = "default-src 'self'; script-src 'self' vt-plugin: https://example.com; connect-src 'self'; object-src 'none'"
const BAD_CONNECT = "default-src 'self'; script-src 'self'; connect-src 'self' ws://localhost:*; object-src 'none'"

function selfTest() {
  const cases = [
    { name: 'good', csp: GOOD, expect: 0 },
    { name: 'good-plugin', csp: GOOD_PLUGIN, expect: 0 },
    { name: 'inline-script', csp: BAD_SCRIPT, expect: 1 },
    { name: 'unsafe-eval', csp: BAD_EVAL, expect: 1 },
    { name: 'remote-script', csp: BAD_REMOTE, expect: 1 },
    { name: 'localhost-connect', csp: BAD_CONNECT, expect: 1 },
    { name: 'missing-meta', csp: null, expect: 1 }
  ]
  let failed = false
  for (const testCase of cases) {
    const problems = checkCspText(testCase.csp)
    const pass = (problems.length > 0 ? 1 : 0) === testCase.expect
    if (!pass) failed = true
    console.log(`[${pass ? 'PASS' : 'FAIL'}] csp fixture ${testCase.name}: ${problems.join('; ') || 'ok'}`)
  }
  console.log(failed ? 'SELF-TEST FAILED' : 'SELF-TEST PASSED')
  process.exitCode = failed ? 1 : 0
}

const argv = process.argv.slice(2)
if (argv.includes('--self-test')) {
  selfTest()
} else {
  let root = DEFAULT_ROOT
  const rootIndex = argv.indexOf('--root')
  if (rootIndex >= 0) root = path.resolve(argv[rootIndex + 1] || DEFAULT_ROOT)
  checkRoot(root)
}
