#!/usr/bin/env node
// @version 4.22.5

/**
 * golden 录制：把 Python 版（oracle）的真实输出固化成 JSON，供 TS 实现做差分。
 *
 * 用例文件：tools/parity/fixtures/<feature>/<case>.case.json
 *   {
 *     "title": "字幕校准：短样例",
 *     "verdict": "parity",              // parity = 必须一致；informational = 只记录不判失败
 *     "argv": ["agent_cli.py", "calibrate", "--json", "in.srt"],
 *     "cwd": "src",                      // 相对 Python 仓根
 *     "stdin": null,
 *     "timeoutMs": 120000,
 *     "normalize": ["trimPaths"]         // 可选的清洗：绝对路径换成 <PATH>
 *   }
 *
 * 用法：
 *   node tools/parity/record.mjs --py-root "D:\Agent Work\软件开发\视频工具箱" --all
 *   node tools/parity/record.mjs --py-root ... --case tools/parity/fixtures/calib/short.case.json
 *
 * 产物：同目录 `<case>.golden.json`，内容 { case, argv, exitCode, stdoutJson, stderrTail, durationMs }
 * 说明：只读 Python 仓，不写它的任何文件；stdout 不是 JSON 时按文本保存并标记 raw。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const readArg = (name, fallback = '') => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const pyRoot = readArg('--py-root')
const caseArg = readArg('--case')
const all = args.includes('--all')
if (!pyRoot || (!caseArg && !all)) {
  console.error('用法：node tools/parity/record.mjs --py-root <Python 仓根> (--all | --case <case.json>)')
  process.exit(2)
}

const FIXTURES = path.join(import.meta.dirname, 'fixtures')

const walkCases = (dir) => {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkCases(full))
    else if (entry.name.endsWith('.case.json')) out.push(full)
  }
  return out
}

const cleanText = (text, extras = []) => {
  let out = String(text || '')
  for (const [from, to] of [
    [pyRoot, '<PY_ROOT>'],
    [pyRoot.replaceAll('\\', '/'), '<PY_ROOT>'],
    ...extras
  ]) {
    out = out.split(from).join(to)
  }
  return out
}

const record = (caseFile) => {
  const spec = JSON.parse(fs.readFileSync(caseFile, 'utf8'))
  const cwd = spec.cwd ? path.join(pyRoot, spec.cwd) : pyRoot
  const started = Date.now()
  const result = spawnSync('python', spec.argv || [], {
    cwd,
    input: spec.stdin ?? undefined,
    encoding: 'utf8',
    timeout: Number(spec.timeoutMs ?? 120000),
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', VT_NO_SYNC: '1' }
  })
  const stdout = cleanText(result.stdout || '')
  let stdoutJson = null
  try {
    stdoutJson = JSON.parse(stdout)
  } catch {
    stdoutJson = null
  }
  const golden = {
    case: path.relative(path.join(import.meta.dirname), caseFile).replaceAll('\\', '/'),
    title: spec.title || '',
    verdict: spec.verdict || 'parity',
    argv: spec.argv,
    recordedAt: new Date().toISOString(),
    exitCode: result.status,
    durationMs: Date.now() - started,
    stdoutJson,
    rawStdout: stdoutJson ? undefined : stdout.slice(0, 200000),
    stderrTail: cleanText((result.stderr || '').slice(-4000))
  }
  const outFile = caseFile.replace(/\.case\.json$/, '.golden.json')
  fs.writeFileSync(outFile, JSON.stringify(golden, null, 2), 'utf8')
  console.log(`recorded ${path.relative(process.cwd(), outFile)}  exit=${golden.exitCode}  ${golden.durationMs}ms`)
}

const cases = caseArg ? [path.resolve(caseArg)] : walkCases(FIXTURES)
if (cases.length === 0) {
  console.log('没有找到 .case.json（先建一条用例再录）')
  process.exit(0)
}
for (const file of cases) record(file)
