#!/usr/bin/env node

/**
 * 决策模式纯函数的差分门禁：Python oracle vs TS 实现。
 *
 *   node tools/parity/decision-parity.mjs [--py-root <Python 仓根>]
 *
 * Python 侧从 settings_page.py 按 AST 抽函数执行（不 import Qt）；
 * TS 侧用 npx tsx 跑 decision-actual.mts。
 * 两侧产物写到 docs/round11/parity/ 并交给 compare.mjs 判红绿。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const readArg = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const repo = path.resolve(import.meta.dirname, '..', '..')
const pyRoot = readArg('--py-root', 'D:\\Agent Work\\软件开发\\视频工具箱')
const outDir = path.join(repo, 'docs', 'round11', 'parity')
fs.mkdirSync(outDir, { recursive: true })

const run = (cmd, cmdArgs, opts = {}) => {
  const r = spawnSync(cmd, cmdArgs, { encoding: 'utf8', ...opts })
  if (r.status !== 0) {
    console.error(`${cmd} 失败（exit ${r.status}）`)
    console.error((r.stderr || '').slice(-1500))
    process.exit(2)
  }
  return r.stdout
}

const goldenPath = path.join(outDir, 'decision.golden.json')
const actualPath = path.join(outDir, 'decision.actual.json')

if (process.argv.includes('--record')) {
  const oracle = path.join(import.meta.dirname, 'oracles', 'decision_oracle.py')
  const golden = run('python', [oracle], { cwd: pyRoot })
  fs.writeFileSync(goldenPath, golden, 'utf8')
} else if (!fs.existsSync(goldenPath)) {
  console.error('[parity] 缺少冻结 golden：' + goldenPath)
  process.exit(1)
}

const actual = run(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, 'decision-actual.mts')], {
  cwd: repo
})
fs.writeFileSync(actualPath, actual, 'utf8')

const compare = path.join(import.meta.dirname, 'compare.mjs')
const result = spawnSync(
  process.execPath,
  [compare, '--golden', goldenPath, '--actual', actualPath],
  { encoding: 'utf8', cwd: repo }
)
process.stdout.write(result.stdout || '')
process.stderr.write(result.stderr || '')
process.exit(result.status ?? 1)
