#!/usr/bin/env node
// @version 4.22.5

/**
 * Electron Host E2E 外层：启动 Electron，等待自然退出，再断言 utilityProcess 无残留。
 *
 * 运行：npm run build && node tools/agent-host/electron-host-e2e-run.mjs
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, 'electron-host-e2e.js')
const ROOT = path.resolve(HERE, '..', '..')
const pidFile = path.join(os.tmpdir(), `vt-host-e2e-${process.pid}.pid`)
try {
  fs.rmSync(pidFile, { force: true })
} catch {
  /* 忽略 */
}

const child = spawn(electronPath, [SCRIPT], {
  cwd: ROOT,
  env: { ...process.env, VT_HOST_E2E_PID_FILE: pidFile },
  stdio: 'inherit'
})

child.on('exit', (code) => {
  let failed = code !== 0 || !fs.existsSync(pidFile)
  let pid = null
  if (fs.existsSync(pidFile)) {
    pid = Number(fs.readFileSync(pidFile, 'utf8').trim())
    try {
      const output = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' })
      if (output.includes(String(pid))) failed = true
    } catch {
      /* tasklist 失败按未找到处理 */
    }
  }
  console.log(`\n=== HOST E2E WRAPPER ${failed ? 'FAIL' : 'PASS'} === exit=${code} pid=${pid ?? 'n/a'}`)
  try {
    fs.rmSync(pidFile, { force: true })
  } catch {
    /* 忽略 */
  }
  process.exit(failed ? 1 : 0)
})
