#!/usr/bin/env node
// @version 4.22.5

/**
 * TS7 前瞻类型检查：用 `.tools/ts7` 里独立安装的 TypeScript 7 逐工程 --noEmit。
 *
 * 不替换仓库默认 TypeScript 5.9：TS7 为原生 Go 实现，当前仅作兼容性预检。
 * 前置：`npm i --prefix .tools/ts7 typescript@7`（隔离目录，不进工作区依赖）。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const TSC = path.join(ROOT, '.tools', 'ts7', 'node_modules', 'typescript', 'bin', 'tsc')
const CONFIGS = [
  'apps/desktop/tsconfig.node.json',
  'apps/desktop/tsconfig.web.json',
  'apps/agent-host/tsconfig.json',
  'packages/shared/tsconfig.json'
]

if (!fs.existsSync(TSC)) {
  console.error(`[SKIP] TS7 未安装：${path.relative(ROOT, TSC)} 不存在`)
  console.error('安装：npm i --prefix .tools/ts7 typescript@7')
  process.exit(2)
}

const version = spawnSync(process.execPath, [TSC, '--version'], { encoding: 'utf8' })
console.log((version.stdout || version.stderr).trim())

let failed = 0
for (const config of CONFIGS) {
  const started = Date.now()
  const result = spawnSync(process.execPath, [TSC, '-p', config, '--noEmit'], {
    cwd: ROOT,
    stdio: 'inherit'
  })
  const ok = result.status === 0
  if (!ok) failed += 1
  console.log(`[${ok ? 'PASS' : 'FAIL'}] TS7 ${config} (${Date.now() - started} ms)`)
}

console.log(failed === 0 ? `TS7 TYPECHECK PASSED (${CONFIGS.length}/${CONFIGS.length})` : `TS7 TYPECHECK FAILED (${failed})`)
process.exit(failed === 0 ? 0 : 1)
