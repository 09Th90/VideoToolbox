import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BUILD_ORDER, DOMAIN_TESTS, PREBUILD_ORDER } from '../dev-chain.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'tools', 'dev-chain.mjs')

test('BUILD_ORDER 覆盖 10 个依赖包并把 desktop 放在最后', () => {
  assert.equal(BUILD_ORDER.length, 11)
  assert.equal(new Set(BUILD_ORDER).size, BUILD_ORDER.length)
  assert.equal(BUILD_ORDER.at(-1), '@vt/desktop')
  assert.deepEqual([...PREBUILD_ORDER], BUILD_ORDER.slice(0, -1))
  assert.equal(PREBUILD_ORDER.includes('@vt/desktop'), false)
})

test('领域测试注册表指向存在的文件', () => {
  for (const [name, entry] of Object.entries(DOMAIN_TESTS)) {
    const targets = entry.kind === 'tsx-test' ? entry.files : [entry.script]
    assert.ok(targets.length > 0, `${name} 缺少测试目标`)
    for (const target of targets) {
      assert.ok(fs.existsSync(path.join(ROOT, target)), `${name} 目标不存在：${target}`)
    }
  }
})

test('package.json 的构建与领域测试脚本委托给 dev-chain', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts.predev, 'node tools/dev-chain.mjs predev')
  assert.equal(pkg.scripts.build, 'node tools/dev-chain.mjs build')
  assert.equal(pkg.scripts.typecheck, 'node tools/dev-chain.mjs typecheck')
  assert.equal(pkg.scripts['test:domain'], 'node tools/dev-chain.mjs test-domain')

  const legacy = {
    'test:asr:agent': 'asr:agent',
    'test:voiceprint:refilter': 'voiceprint:refilter',
    'test:calib:workflow': 'calib:workflow',
    'test:calib:optimization': 'calib:optimization',
    'test:ipc': 'ipc',
    'test:security': 'security',
    'test:csp': 'csp',
  }
  for (const [script, domain] of Object.entries(legacy)) {
    assert.equal(pkg.scripts[script], `node tools/dev-chain.mjs test-domain ${domain}`)
  }
})

test('test-domain 未知名称退出 2 并列出可用项', () => {
  const result = spawnSync(process.execPath, [SCRIPT, 'test-domain', 'not-a-domain'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /未知领域测试：not-a-domain/)
  assert.match(result.stderr, /asr:agent/)
})

test('--list 输出全部领域测试', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--list'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0)
  for (const name of Object.keys(DOMAIN_TESTS)) {
    assert.match(result.stdout, new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\t`, 'm'))
  }
})