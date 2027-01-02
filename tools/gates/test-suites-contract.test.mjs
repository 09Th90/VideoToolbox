import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DOMAIN_ALIASES,
  LEGACY_SCRIPT_MAP,
  RETIRED_SCRIPTS,
  TEST_ENTRIES,
  TEST_SUITES
} from '../test-suites.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const KINDS = new Set(['tsx-test', 'node-script', 'electron', 'python'])

function targetsOf(entry) {
  if (entry.kind === 'tsx-test') return entry.files ?? []
  if (entry.kind === 'node-script' || entry.kind === 'electron') return [entry.script]
  if (entry.kind === 'python') return entry.targetFiles ?? []
  return []
}

test('注册表条目结构完整、id 唯一、目标文件都存在', () => {
  const ids = new Set()
  for (const entry of TEST_ENTRIES) {
    assert.equal(typeof entry.id, 'string')
    assert.ok(entry.id.length > 0)
    assert.equal(ids.has(entry.id), false, `重复 id：${entry.id}`)
    ids.add(entry.id)
    assert.ok(TEST_SUITES.includes(entry.suite), `${entry.id} suite 非法`)
    assert.equal(typeof entry.domain, 'string')
    assert.ok(entry.domain.length > 0, `${entry.id} 缺 domain`)
    assert.ok(KINDS.has(entry.kind), `${entry.id} kind 非法：${entry.kind}`)
    assert.equal(typeof entry.timeoutMs, 'number')
    assert.ok(entry.timeoutMs > 0, `${entry.id} timeoutMs 非正数`)
    assert.ok(fs.existsSync(path.join(ROOT, entry.cwd || '.')), `${entry.id} cwd 不存在`)
    const targets = targetsOf(entry)
    assert.ok(targets.length > 0, `${entry.id} 缺少目标`)
    for (const target of targets) {
      assert.equal(typeof target, 'string', `${entry.id} 目标类型错误`)
      assert.ok(fs.existsSync(path.join(ROOT, target)), `${entry.id} 目标不存在：${target}`)
    }
  }
})

test('旧 test*/gate* 脚本全部有映射或明确的退役说明', () => {
  const fixture = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'tools', 'fixtures', 'legacy-scripts.json'), 'utf8')
  )
  const entriesById = new Map(TEST_ENTRIES.map((entry) => [entry.id, entry]))
  let mapped = 0
  let retired = 0
  for (const script of Object.keys(fixture.scripts)) {
    if (script === 'test') continue
    if (script in LEGACY_SCRIPT_MAP) {
      mapped += 1
      const ids = LEGACY_SCRIPT_MAP[script]
      assert.ok(Array.isArray(ids) && ids.length > 0, `${script} 映射为空`)
      for (const id of ids) {
        assert.ok(entriesById.has(id), `${script} 指向不存在的条目 ${id}`)
      }
    } else {
      assert.ok(script in RETIRED_SCRIPTS, `${script} 既未映射也未退役`)
      assert.ok(String(RETIRED_SCRIPTS[script]).length > 0, `${script} 退役说明为空`)
      retired += 1
    }
  }
  assert.ok(mapped > 100, `旧脚本映射数量异常：${mapped}`)
  assert.ok(retired >= 1)
  for (const [alias, id] of Object.entries(DOMAIN_ALIASES)) {
    assert.ok(entriesById.has(id), `领域别名 ${alias} 指向不存在的条目 ${id}`)
  }
})

test('旧脚本中的每个实际测试/脚本文件都被新注册条目覆盖', () => {
  const fixture = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'tools', 'fixtures', 'legacy-scripts.json'), 'utf8')
  )
  const entriesById = new Map(TEST_ENTRIES.map((entry) => [entry.id, entry]))
  const covered = new Set()
  for (const entry of TEST_ENTRIES) {
    for (const target of targetsOf(entry)) covered.add(target.replace(/\\/g, '/'))
  }
  const skip = new Set(['tools/dev-chain.mjs'])
  const missing = []
  for (const [script, command] of Object.entries(fixture.scripts)) {
    if (script === 'test' || script in RETIRED_SCRIPTS) continue
    const matches = String(command).match(/(?:tools|apps|packages|engine|contracts)[\\/][A-Za-z0-9_.\-/\\]+/g) ?? []
    for (const match of matches) {
      const rel = match.replace(/\\/g, '/')
      const absolute = path.join(ROOT, rel)
      if (skip.has(rel) || !fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) continue
      if (!covered.has(rel)) missing.push(`${script} -> ${rel}`)
    }
  }
  assert.deepEqual(missing, [], `以下旧脚本目标未被新注册表覆盖：\n${missing.join('\n')}`)
  for (const script of Object.keys(LEGACY_SCRIPT_MAP)) {
    for (const id of LEGACY_SCRIPT_MAP[script]) {
      assert.ok(entriesById.has(id), `映射缺失：${script} -> ${id}`)
    }
  }
})

test('根 package.json 只保留收敛后的测试入口与少量运维命令', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const scripts = pkg.scripts
  assert.equal(scripts.test, 'node tools/test-runner.mjs unit')
  assert.equal(scripts['test:unit'], 'node tools/test-runner.mjs unit')
  assert.equal(scripts['test:ipc'], 'node tools/test-runner.mjs ipc')
  assert.equal(scripts['test:parity'], 'node tools/test-runner.mjs parity')
  assert.equal(scripts['test:e2e'], 'node tools/test-runner.mjs e2e')
  assert.equal(scripts.gate, 'node tools/test-runner.mjs gate')

  const allowed = new Set([
    'predev',
    'dev',
    'start',
    'build',
    'typecheck',
    'test',
    'test:unit',
    'test:ipc',
    'test:parity',
    'test:e2e',
    'gate',
    'release:verify',
    'skills:sync',
    'skills:check',
    'clean:temp',
    'report:repo-size',
    'calib:monolith:check',
    'modes:sync',
    'modes:check',
    'verify:install'
  ])
  const extra = Object.keys(scripts).filter((name) => !allowed.has(name))
  assert.deepEqual(extra, [], `根 package.json 残留散装脚本：${extra.join(', ')}`)
})