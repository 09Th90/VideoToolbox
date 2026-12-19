#!/usr/bin/env node
// @version 4.26.1

/**
 * P0 门禁总入口（G0）。
 *
 * 顺序执行 P0 范围内的单元/契约/静态门禁与 Electron 冒烟，逐项记时，
 * 结果写到 docs/baseline/p0-gate-results.json，作为可复现证据。
 *
 * 前置：Node 24 在 PATH（.tools/node-v24.22.3-win-x64），Electron 二进制已安装。
 * 用法：node tools/gates/p0-gate.mjs [--skip-electron]
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const OUT = path.join(ROOT, 'docs', 'baseline', 'p0-gate-results.json')
const skipElectron = process.argv.includes('--skip-electron')

const SUITES = [
  'test:settings',
  'test:ipc',
  'test:calib',
  // 字幕校准 wiki 查证链：纯函数/站点适配/port 回退 + SSRF 安全 + Python 对拍
  'test:wiki:unit',
  'test:wiki:security',
  'test:wiki:parity',
  'test:subtitle:contract',
  'test:subtitle:prefs',
  'test:subtitle:export',
  'test:subtitle:translate-layout',
  'test:compose',
  'test:voiceprint',
  // Round13：三条原生化链路 + 声纹筛选执行链（真实 ffmpeg / 真实 Python 对照）
  'test:merge:native',
  'test:split:native',
  'test:library:native',
  'test:voiceprint:filter',
  // 离线 ASR Agent（20 节点）：JSONL 0 重转写重算 + 主进程 strategy/导出接线
  'test:voiceprint:refilter',
  'test:asr:agent',
  'test:parity:merge',
  'test:parity:split',
  'test:parity:library',
  'test:subtitle:python',
  'test:parity:settings',
  'test:parity:transcribe',
  'test:parity:export',
  'test:parity:compose',
  'test:home',
  'test:library:contract',
  'test:live:contract',
  'test:media:unit',
  'test:editor:unit',
  'test:pipeline:daemon',
  'test:live:daemon',
  'test:pipeline:e2e',
  'test:status-info',
  'test:blocks:self',
  'test:blocks:scan',
  'test:blocks:positive',
  'test:csp:self',
  'test:syntax',
  // Round14 W5：新增后端动作 / 自动化命令 / Agent Host 控制 的单测，以及本机假投稿服务自测
  'test:settings:actions',
  // Round15：校准知识 / 声纹模板同步接线（桥往返 + 服务映射 + 门禁）
  'test:sync:service',
  'test:sync:calib',
  'test:sync:voiceprint',
  'test:automation:ops',
  'test:agent:host',
  'test:fake:bili',
  ...(skipElectron ? [] : ['test:smoke', 'test:csp', 'test:ui'])
]

function tail(text, lines = 12) {
  return text.trimEnd().split(/\r?\n/).slice(-lines).join('\n')
}

function run(script) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn('npm.cmd', ['run', script], {
      cwd: ROOT,
      shell: true,
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      process.stdout.write(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      process.stderr.write(chunk)
    })
    child.on('close', (code) => {
      resolve({
        script,
        ok: code === 0,
        exitCode: code,
        durationMs: Date.now() - started,
        tail: tail(`${stdout}\n${stderr}`)
      })
    })
  })
}

const results = []
for (const script of SUITES) {
  console.log(`\n=== ${script} ===`)
  const result = await run(script)
  console.log(result.ok ? `PASS ${script} (${result.durationMs} ms)` : `FAIL ${script} (exit ${result.exitCode})`)
  results.push(result)
}

const payload = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  skipElectron,
  suites: results,
  passed: results.filter((entry) => entry.ok).length,
  failed: results.filter((entry) => !entry.ok).length
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')

console.log(`\n=== P0 GATE ${payload.failed === 0 ? 'PASS' : 'FAIL'} === ${payload.passed}/${results.length}`)
console.log(`evidence: ${path.relative(ROOT, OUT)}`)
process.exit(payload.failed === 0 ? 0 : 1)
