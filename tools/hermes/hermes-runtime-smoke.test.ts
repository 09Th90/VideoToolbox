/**
 * 内置内核运行时冒烟：真实启动 <ROOT>/.runtime/hermes-venv 的 Python，
 * 校验 sys.prefix 指向程序根 .runtime，且 run_agent / agent.conversation_loop 均从 <ROOT>/vendor/hermes-agent 加载。
 * `.runtime` 以展开目录随程序本体入库；缺失时显式 skip 并说明原因（不静默假通过）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { probeHermes, resolveHermesPaths, resolveKernelPythonExe } from '../../apps/desktop/src/main/services/hermes-probe'
import type { HermesSettingsSnapshot } from '../../apps/desktop/src/main/services/hermes-types'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const VENDOR = path.join(ROOT, 'vendor', 'hermes-agent')
const VENV = path.join(ROOT, '.runtime', 'hermes-venv')
const PY = resolveKernelPythonExe(ROOT)

function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a)
  const rb = path.resolve(b)
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
}

const probeSettings: HermesSettingsSnapshot = {
  ai: { enabled: true, baseUrl: 'https://example.invalid/v1', key: 'sk-test-1234567890abcdef', textModel: 'm-test' },
  calib: {
    chunkCues: 100,
    maxChars: 20000,
    style: '',
    webEnabled: true,
    reasoningEffort: 'medium',
    modeKey: 'bi',
    mediaEnabled: false,
    clusterEnabled: false,
    clusterModels: [],
    fixEn: false,
    report: true,
    statsOnly: false
  },
  hermes: { enabled: true, backgroundReview: true }
}

test('pyvenv.cfg 的 home 指向程序根 .runtime/python（重定位后不指向外部盘符）', (t) => {
  const cfg = path.join(VENV, 'pyvenv.cfg')
  if (!fs.existsSync(cfg)) {
    t.skip(`未找到 ${cfg}（.runtime 随程序本体入库，程序根运行时目录不完整）`)
    return
  }
  const text = fs.readFileSync(cfg, 'utf8')
  const m = /^home\s*=\s*(.+)$/m.exec(text)
  assert.ok(m, 'pyvenv.cfg 缺少 home')
  const home = m![1].trim()
  const homeAbs = path.isAbsolute(home) ? path.resolve(home) : path.resolve(ROOT, home)
  const pythonRoot = path.join(ROOT, '.runtime', 'python')
  assert.ok(samePath(homeAbs, pythonRoot) || homeAbs.toLowerCase().startsWith(pythonRoot.toLowerCase()), `pyvenv.cfg home 不在程序根：${home}`)
})

test('内置 venv Python 启动：sys.prefix 在程序根，run_agent / conversation_loop 来自 vendor', (t) => {
  if (!fs.existsSync(PY)) {
    t.skip(`未找到内置内核 Python：${PY}（.runtime 随程序本体入库，程序根运行时目录不完整）`)
    return
  }
  assert.ok(fs.existsSync(path.join(VENDOR, 'run_agent.py')), '缺少 vendor/hermes-agent/run_agent.py')
  const script = [
    'import json, sys, os',
    'sys.dont_write_bytecode = True',
    'sys.path.insert(0, sys.argv[1])',
    'import run_agent, agent.conversation_loop',
    'print(json.dumps({"prefix": sys.prefix, "executable": sys.executable, "runAgent": run_agent.__file__, "conv": agent.conversation_loop.__file__, "version": sys.version.split()[0]}))'
  ].join('\n')
  const res = spawnSync(PY, ['-c', script, VENDOR], {
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  })
  assert.equal(res.status, 0, `内置 Python 启动失败：${res.error?.message || res.stderr || res.stdout}`)
  const out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop() || '{}') as { prefix?: string; executable?: string; runAgent?: string; conv?: string }
  assert.ok(out.prefix && samePath(out.prefix, VENV), `sys.prefix 未指向程序根 .runtime/hermes-venv：${out.prefix}`)
  assert.ok(out.executable && samePath(out.executable, PY), `sys.executable 非内置 venv Python：${out.executable}`)
  assert.ok(out.runAgent && samePath(path.dirname(out.runAgent), VENDOR), `run_agent 未从 vendor 加载：${out.runAgent}`)
  assert.ok(out.conv && samePath(path.dirname(out.conv), path.join(VENDOR, 'agent')), `agent.conversation_loop 未从 vendor 加载：${out.conv}`)
})

test('probeHermes(ROOT) 静态探测通过且指向程序根内置路径', async (t) => {
  if (!fs.existsSync(PY)) {
    t.skip(`未找到内置内核 Python：${PY}（.runtime 随程序本体入库，程序根运行时目录不完整）`)
    return
  }
  const paths = resolveHermesPaths(ROOT)
  assert.ok(samePath(paths.vendorDir, VENDOR))
  const r = await probeHermes(ROOT, probeSettings)
  assert.equal(r.ok, true, `内置探测失败：${r.reason || 'unknown'}`)
  assert.ok(samePath(String(r.vendorDir), VENDOR))
  assert.match(String(r.version), /^Hermes-Agent 03425d7634$/)
})
