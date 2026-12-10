// @version 4.22.5

/**
 * B-3 全量回归执行器（Round8 B-3）。
 *
 * 按任务清单顺序逐项执行 npm 脚本，stdout/stderr 原样落
 * docs/round8/logs/b-3-regression-<suffix>.log；退出码如实记录，非零即红，
 * 不放宽断言、不改判据；单项失败不中断后续项。汇总写 b-3-regression-summary.json。
 *
 * 用法：node tools/pipeline/run-b3-regression.mjs
 */
'use strict'

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execSync } from 'node:child_process'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const LOG_DIR = path.join(ROOT, 'docs', 'round8', 'logs')
fs.mkdirSync(LOG_DIR, { recursive: true })

/** 回归清单：npm 脚本名；suffix 用于日志文件名。 */
const SCRIPTS = [
  { script: 'test:syntax', suffix: 'syntax' },
  { script: 'typecheck', suffix: 'typecheck' },
  { script: 'build', suffix: 'build' },
  { script: 'test:home', suffix: 'home' },
  { script: 'test:blocks:self', suffix: 'blocks-self' },
  { script: 'test:blocks:scan', suffix: 'blocks-scan' },
  { script: 'test:ipc', suffix: 'ipc' },
  { script: 'test:subtitle:contract', suffix: 'subtitle-contract' },
  { script: 'test:status-info', suffix: 'status-info' },
  { script: 'test:settings', suffix: 'settings' },
  { script: 'test:calib', suffix: 'calib' },
  { script: 'test:subtitle:python', suffix: 'subtitle-python' },
  { script: 'test:media:unit', suffix: 'media-unit' },
  { script: 'test:media:python', suffix: 'media-python' },
  { script: 'test:smoke', suffix: 'smoke' },
  { script: 'test:ui', suffix: 'ui' },
  { script: 'test:transparent', suffix: 'transparent' },
  { script: 'test:library:python', suffix: 'library-python' },
  { script: 'test:library:contract', suffix: 'library-contract' },
  { script: 'test:library:smoke', suffix: 'library-smoke' },
  { script: 'test:library:plug', suffix: 'library-plug' },
  { script: 'test:editor:unit', suffix: 'editor-unit' },
  { script: 'test:editor:python', suffix: 'editor-python' },
  { script: 'test:editor:electron', suffix: 'editor-electron' },
  { script: 'test:pipeline:daemon', suffix: 'pipeline-daemon' },
  { script: 'test:pipeline:python', suffix: 'pipeline-python' },
  { script: 'test:pipeline:e2e', suffix: 'pipeline-e2e', optional: true }
]

function loadPackageScripts() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  return pkg.scripts || {}
}

function residualProcesses() {
  const names = ['electron', 'python', 'pythonw', 'ffmpeg', 'mpv']
  const counts = {}
  for (const n of names) counts[n] = 0
  try {
    const out = execSync('tasklist /FO CSV /NH', { encoding: 'utf8', windowsHide: true })
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue
      const m = line.match(/^"([^"]+)"/)
      if (!m) continue
      const proc = m[1].toLowerCase()
      for (const n of names) {
        if (proc === n || proc.startsWith(n + '.')) counts[n] += 1
      }
    }
  } catch { /* tasklist 不可用时留 0 */ }
  return counts
}

function runOne(entry, scripts) {
  const logFile = path.join(LOG_DIR, `b-3-regression-${entry.suffix}.log`)
  const started = new Date().toISOString()
  const record = {
    script: entry.script,
    suffix: entry.suffix,
    log: path.relative(ROOT, logFile),
    startedAt: started,
    exitCode: null,
    durationMs: null,
    pass: false,
    pending: false,
    note: ''
  }

  if (entry.optional && !scripts[entry.script]) {
    record.pending = true
    record.note = '由 B-3 全链包提供，本项待其完成'
    fs.writeFileSync(logFile, `# ${entry.script}\n${record.note}\n`, 'utf8')
    console.log(`[PENDING] ${entry.script} — ${record.note}`)
    return record
  }
  if (!scripts[entry.script]) {
    record.note = 'package.json 未注册该脚本'
    fs.writeFileSync(logFile, `# ${entry.script}\n${record.note}\n`, 'utf8')
    console.log(`[MISSING] ${entry.script} — ${record.note}`)
    return record
  }

  const t0 = Date.now()
  const result = spawnSync('npm', ['run', entry.script], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
    shell: true,
    env: { ...process.env, CI: '1' }
  })
  record.durationMs = Date.now() - t0
  record.exitCode = result.status == null ? -1 : result.status
  record.pass = record.exitCode === 0
  const out = [
    `# ${entry.script}`,
    `startedAt: ${started}`,
    `durationMs: ${record.durationMs}`,
    `exitCode: ${record.exitCode}`,
    '',
    '--- stdout ---',
    result.stdout || '',
    '--- stderr ---',
    result.stderr || '',
    result.error ? `--- spawn error ---\n${String(result.error)}` : ''
  ].join('\n')
  fs.writeFileSync(logFile, out, 'utf8')
  console.log(`${record.pass ? '[PASS]' : '[RED] '} ${entry.script} exit=${record.exitCode} (${record.durationMs}ms)`)
  return record
}

function main() {
  const scripts = loadPackageScripts()
  const results = []
  for (const entry of SCRIPTS) results.push(runOne(entry, scripts))

  const summary = {
    startedAt: results[0]?.startedAt || new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    total: results.length,
    pass: results.filter((r) => r.pass).length,
    red: results.filter((r) => !r.pass && !r.pending).length,
    pending: results.filter((r) => r.pending).length,
    items: results,
    residualProcessesAfter: residualProcesses()
  }
  fs.writeFileSync(path.join(LOG_DIR, 'b-3-regression-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  console.log(`\n=== 回归汇总：${summary.pass}/${summary.total} pass，红 ${summary.red}，待补 ${summary.pending} ===`)
  console.log('残留进程：' + JSON.stringify(summary.residualProcessesAfter))
  if (summary.red > 0) process.exitCode = 1
}

main()
