/**
 * 共享契约结构门禁：
 * 1. 应用源码不得再导入兼容 barrel shared/types.ts；
 * 2. contracts/* 只允许纯类型、相对导入，不得引入 Node / Electron / DOM 或反向导入 barrel；
 * 3. 契约文件之间的依赖不得成环。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DESKTOP_SRC = path.join(ROOT, 'apps', 'desktop', 'src')
const SHARED_DIR = path.join(DESKTOP_SRC, 'shared')
const CONTRACTS_DIR = path.join(SHARED_DIR, 'contracts')
const BARREL = path.join(SHARED_DIR, 'types.ts')

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'out', 'dist'].includes(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|mts|cts)$/.test(entry.name)) out.push(full)
  }
  return out
}

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

function importSpecs(text) {
  const clean = stripComments(text)
  const specs = []
  const re = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
  for (const match of clean.matchAll(re)) specs.push(match[1])
  return specs
}

function resolvesToBarrel(file, spec) {
  if (!spec.startsWith('.')) return false
  const resolved = path.resolve(path.dirname(file), spec)
  return [resolved + '.ts', resolved + '.tsx', resolved + '.mts', path.join(resolved, 'index.ts')]
    .some((candidate) => path.resolve(candidate) === path.resolve(BARREL))
}

test('业务源码不再导入兼容 barrel shared/types.ts', () => {
  const violations = []
  for (const file of walk(DESKTOP_SRC)) {
    if (path.resolve(file) === path.resolve(BARREL)) continue
    const text = fs.readFileSync(file, 'utf8')
    for (const spec of importSpecs(text)) {
      if (resolvesToBarrel(file, spec)) violations.push(path.relative(ROOT, file))
    }
  }
  assert.deepEqual(violations, [], `仍从 shared/types 导入：\n${violations.join('\n')}`)
})

test('契约文件只含纯类型与安全导入，且不反向导入 barrel', () => {
  const files = fs.readdirSync(CONTRACTS_DIR).filter((name) => name.endsWith('.ts'))
  assert.ok(files.length >= 10, '领域契约文件数量异常')
  const allowedPrefixes = ['node:', 'fs', 'path', 'electron']
  for (const name of files) {
    const file = path.join(CONTRACTS_DIR, name)
    const text = fs.readFileSync(file, 'utf8')
    for (const spec of importSpecs(text)) {
      assert.equal(resolvesToBarrel(file, spec), false, `${name} 反向导入了 shared/types`)
      assert.equal(spec.startsWith('.'), true, `${name} 引入了非相对模块 ${spec}`)
      assert.equal(allowedPrefixes.some((prefix) => spec.startsWith(prefix)), false, `${name} 引入了平台模块 ${spec}`)
    }
    const clean = stripComments(text)
    assert.equal(/\b(?:const|let|var|function|class)\b\s+[A-Za-z_$]/.test(clean), false, `${name} 不应包含运行期声明`)
    assert.equal(/\b(?:window|document|Buffer|NodeJS)\b/.test(clean), false, `${name} 不应引用 DOM / Node 运行期对象`)
  }
})

test('契约文件之间的依赖无环', () => {
  const files = fs.readdirSync(CONTRACTS_DIR).filter((name) => name.endsWith('.ts'))
  const graph = new Map()
  for (const name of files) {
    const file = path.join(CONTRACTS_DIR, name)
    const targets = new Set()
    for (const spec of importSpecs(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('./')) continue
      const target = path.basename(spec) + '.ts'
      if (files.includes(target)) targets.add(target)
    }
    graph.set(name, [...targets])
  }
  const visiting = new Set()
  const visited = new Set()
  const stack = []
  const visit = (node) => {
    if (visited.has(node)) return
    if (visiting.has(node)) {
      const start = stack.indexOf(node)
      assert.fail(`契约依赖成环：${[...stack.slice(start), node].join(' -> ')}`)
    }
    visiting.add(node)
    stack.push(node)
    for (const next of graph.get(node) ?? []) visit(next)
    stack.pop()
    visiting.delete(node)
    visited.add(node)
  }
  for (const name of files) visit(name)
})

test('shared/types.ts 是纯 re-export barrel', () => {
  const clean = stripComments(fs.readFileSync(BARREL, 'utf8')).trim()
  assert.ok(clean.length > 0, 'barrel 不应为空')
  for (const statement of clean.split(/;\s*/)) {
    const trimmed = statement.trim()
    if (!trimmed) continue
    assert.match(trimmed, /^export\s+type\s+\{[\s\S]*\}\s+from\s+['"][^'"]+['"]$/, 'barrel 只能包含 export type 转出')
  }
})