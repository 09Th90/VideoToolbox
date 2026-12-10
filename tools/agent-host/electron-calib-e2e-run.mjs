#!/usr/bin/env node
// @version 4.22.5

/**
 * v3 W3/W7 Electron 校准双链路 E2E 外层：三种 flag 形态各跑一次 Electron，透传退出码。
 *
 * mode=1（env flag 开）→ mode=settings（设置补丁开）→ mode=rollback（v3 跑完热关 flag 回滚 v2）→ mode=0（flag 关 legacy 逐字不变）。
 * 运行：npm run build && node tools/agent-host/electron-calib-e2e-run.mjs
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, 'electron-calib-e2e.js')
const ROOT = path.resolve(HERE, '..', '..')

const MODES = ['1', 'settings', 'rollback', '0']

function runOnce(mode) {
  return new Promise((resolve) => {
    const child = spawn(electronPath, [SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, VT_CALIB_E2E_MODE: mode },
      stdio: 'inherit'
    })
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

let failed = 0
for (const mode of MODES) {
  const code = await runOnce(mode)
  console.log(`\n=== CALIB ELECTRON E2E WRAPPER [mode=${mode}] ${code === 0 ? 'PASS' : 'FAIL'} === exit=${code}`)
  if (code !== 0) failed = code
}
process.exit(failed)