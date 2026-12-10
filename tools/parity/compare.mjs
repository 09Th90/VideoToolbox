#!/usr/bin/env node
// @version 4.22.5

/**
 * 差分对比：Python golden vs TS 实际输出。
 *
 * 用法：
 *   node tools/parity/compare.mjs --golden a.json --actual b.json [--tol 1e-6] [--json]
 *
 * 规则：
 * - 对象按键名递归；键集合不一致也算差异（缺键 / 多键都要报）。
 * - 数组按顺序逐项比；需要忽略顺序时在用例里改用对象或加 `__sortBy` 约定。
 * - 数字允许相对容差（默认 1e-6）；字符串/布尔/null 必须严格相等。
 * - 只打印差异路径与前 30 条，避免把整份配置打到终端。
 */
import fs from 'node:fs'

const args = process.argv.slice(2)
const readArg = (name, fallback = '') => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const goldenPath = readArg('--golden')
const actualPath = readArg('--actual')
const tol = Number(readArg('--tol', '1e-6'))
const asJson = args.includes('--json')

if (!goldenPath || !actualPath) {
  console.error('用法：node tools/parity/compare.mjs --golden <json> --actual <json> [--tol 1e-6] [--json]')
  process.exit(2)
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    console.error(`读取失败：${file}（${error.message}）`)
    process.exit(2)
  }
}

const diffs = []

const typeOf = (value) => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const near = (a, b) => {
  if (Object.is(a, b)) return true
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  const scale = Math.max(1, Math.abs(a), Math.abs(b))
  return Math.abs(a - b) / scale <= tol
}

const walk = (golden, actual, path) => {
  const gt = typeOf(golden)
  const at = typeOf(actual)
  if (gt !== at) {
    diffs.push(`${path || '$'}：类型 ${gt} ≠ ${at}`)
    return
  }
  if (gt === 'object') {
    const gk = Object.keys(golden)
    const ak = Object.keys(actual)
    for (const key of gk) {
      if (!(key in actual)) diffs.push(`${path}.${key}：实际缺少该键`)
    }
    for (const key of ak) {
      if (!(key in golden)) diffs.push(`${path}.${key}：实际多出该键`)
    }
    for (const key of gk) {
      if (key in actual) walk(golden[key], actual[key], path ? `${path}.${key}` : key)
    }
    return
  }
  if (gt === 'array') {
    if (golden.length !== actual.length) {
      diffs.push(`${path}：数组长度 ${golden.length} ≠ ${actual.length}`)
      return
    }
    for (let i = 0; i < golden.length; i++) walk(golden[i], actual[i], `${path}[${i}]`)
    return
  }
  if (gt === 'number') {
    if (!near(golden, actual)) diffs.push(`${path}：${golden} ≠ ${actual}（容差 ${tol}）`)
    return
  }
  if (golden !== actual) diffs.push(`${path}：${JSON.stringify(golden)} ≠ ${JSON.stringify(actual)}`)
}

const golden = readJson(goldenPath)
const actual = readJson(actualPath)
walk(golden, actual, '')

if (asJson) {
  console.log(JSON.stringify({ ok: diffs.length === 0, count: diffs.length, diffs: diffs.slice(0, 30) }, null, 2))
} else if (diffs.length === 0) {
  console.log(`PARITY OK  ${goldenPath}  ≡  ${actualPath}`)
} else {
  console.log(`PARITY FAIL  ${diffs.length} 处差异`)
  for (const line of diffs.slice(0, 30)) console.log('  - ' + line)
}

process.exit(diffs.length === 0 ? 0 : 1)
