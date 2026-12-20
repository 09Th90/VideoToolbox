#!/usr/bin/env node
/**
 * 统一测试/门禁执行器。
 *
 * 用法：
 *   node tools/test-runner.mjs <unit|ipc|parity|e2e|gate> [--filter <text>] [--list] [--dry-run]
 *
 * - unit：纯 Node / TSX 单测，不启动 Electron，不默认跑依赖 Python 的用例；
 * - ipc：通道、preload、设置与契约相关测试；
 * - parity：本地冻结夹具 parity；
 * - e2e：Electron / Python / 实机链路，显式运行；
 * - gate：仓库门禁；无 --filter 时只跑默认核心门禁，带 --filter 可选中任意门禁条目。
 *
 * --filter 支持旧脚本名、条目 id 或 `pipeline/daemon` 这类斜杠写法；未知 suite/filter
 * 或目标文件缺失都会直接以退出码 2 失败。
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TEST_ENTRIES, TEST_SUITES } from './test-suites.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * @typedef {Object} TestEntry
 * @property {string} id
 * @property {'unit'|'ipc'|'parity'|'e2e'|'gate'} suite
 * @property {string} domain
 * @property {'tsx-test'|'node-script'|'electron'|'python'} kind
 * @property {string} cwd
 * @property {number} timeoutMs
 * @property {string[]} [files]
 * @property {string} [script]
 * @property {string[]} [args]
 * @property {string[]} [pythonArgs]
 * @property {Record<string,string>} [env]
 * @property {string[]} [targetFiles]
 * @property {boolean} [requiresBuild]
 * @property {boolean} [requiresElectron]
 * @property {boolean} [requiresPython]
 * @property {boolean} [defaultGate]
 */

function normalizeFilter(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/\//g, ':').toLowerCase()
}

function targetsOf(entry) {
  if (entry.kind === 'tsx-test') return [...(entry.files ?? [])]
  if (entry.kind === 'node-script' || entry.kind === 'electron') return [entry.script ?? '']
  if (entry.kind === 'python') return [...(entry.targetFiles ?? [])]
  return []
}

function validateEntry(entry) {
  const cwd = path.join(ROOT, entry.cwd || '.')
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return `cwd 不存在：${entry.cwd}`
  }
  const targets = targetsOf(entry)
  if (targets.length === 0) return '缺少测试目标'
  for (const target of targets) {
    if (!target) return '缺少测试目标'
    if (!fs.existsSync(path.join(ROOT, target))) return `目标不存在：${target}`
  }
  if ((entry.kind === 'electron' || entry.requiresElectron) && !fs.existsSync(path.join(ROOT, 'node_modules', 'electron', 'cli.js'))) {
    return 'Electron 未安装：缺少 node_modules/electron/cli.js'
  }
  return null
}

function resolvePython() {
  if (process.env.VT_PYTHON_EXE) return process.env.VT_PYTHON_EXE
  const bundled = path.join(ROOT, 'engine', 'tools', 'python', 'python.exe')
  if (fs.existsSync(bundled)) return bundled
  return process.platform === 'win32' ? 'python' : 'python3'
}

function commandOf(entry) {
  if (entry.kind === 'tsx-test') {
    return {
      command: process.execPath,
      args: ['--import', 'tsx', '--test', ...(entry.files ?? [])]
    }
  }
  if (entry.kind === 'node-script') {
    return {
      command: process.execPath,
      args: [entry.script, ...(entry.args ?? [])]
    }
  }
  if (entry.kind === 'electron') {
    return {
      command: process.execPath,
      args: [
        path.join('node_modules', 'electron', 'cli.js'),
        entry.script,
        ...(entry.args ?? [])
      ]
    }
  }
  if (entry.kind === 'python') {
    return {
      command: resolvePython(),
      args: [...(entry.pythonArgs ?? [])]
    }
  }
  throw new Error(`未知 kind：${entry.kind}`)
}

function displayCommand(entry) {
  const { command, args } = commandOf(entry)
  const exe = path.basename(command).toLowerCase().includes('python') ? command : 'node'
  const parts = [exe, ...args].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))
  return parts.join(' ')
}

function filterEntries(entries, filter) {
  if (!filter) return entries
  const needles = filter
    .split(',')
    .map(normalizeFilter)
    .filter(Boolean)
  if (needles.length === 0) return []
  return entries.filter((entry) => {
    const haystack = [entry.id, entry.domain, `${entry.suite}/${entry.domain}`]
      .join(' ')
      .toLowerCase()
    return needles.some((needle) => haystack.includes(needle))
  })
}

function runEntry(entry) {
  const { command, args } = commandOf(entry)
  console.log(`\n[test-runner] ${entry.id} (${entry.kind})`)
  console.log(`$ ${displayCommand(entry)}`)
  const result = spawnSync(command, args, {
    cwd: path.join(ROOT, entry.cwd || '.'),
    stdio: 'inherit',
    env: { ...process.env, ...(entry.env ?? {}) },
    timeout: entry.timeoutMs ?? 120000
  })
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      console.error(`[test-runner] 超时：${entry.id}（${entry.timeoutMs}ms）`)
      return 1
    }
    console.error(`[test-runner] 启动失败：${entry.id}：${result.error.message}`)
    return 1
  }
  if (result.signal) {
    console.error(`[test-runner] 被信号中断：${entry.id}（${result.signal}）`)
    return 1
  }
  return result.status ?? 1
}

function printUsage() {
  console.error(
    '用法：node tools/test-runner.mjs <unit|ipc|parity|e2e|gate> [--filter <text>] [--list] [--dry-run]'
  )
}

function main(argv) {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printUsage()
    return argv.length === 0 ? 2 : 0
  }
  const suite = argv[0]
  if (!TEST_SUITES.includes(suite)) {
    console.error(`[test-runner] 未知 suite：${suite}`)
    printUsage()
    return 2
  }

  let filter = ''
  let list = false
  let dryRun = false
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--list') {
      list = true
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--filter' || arg.startsWith('--filter=')) {
      if (arg === '--filter') {
        filter = argv[i + 1] ?? ''
        i += 1
      } else {
        filter = arg.slice('--filter='.length)
      }
      if (!filter) {
        console.error('[test-runner] --filter 需要非空值')
        return 2
      }
    } else {
      console.error(`[test-runner] 未知参数：${arg}`)
      printUsage()
      return 2
    }
  }

  let entries = TEST_ENTRIES.filter((entry) => entry.suite === suite)
  if (suite === 'gate' && !filter) entries = entries.filter((entry) => entry.defaultGate !== false)
  if (filter) {
    entries = filterEntries(entries, filter)
    if (entries.length === 0) {
      console.error(`[test-runner] 未知 filter：${filter}（suite=${suite}）`)
      return 2
    }
  }
  if (entries.length === 0) {
    console.error(`[test-runner] suite 没有条目：${suite}`)
    return 2
  }

  for (const entry of entries) {
    const problem = validateEntry(entry)
    if (problem) {
      console.error(`[test-runner] 条目无效 ${entry.id}：${problem}`)
      return 2
    }
  }

  if (list) {
    for (const entry of entries) {
      console.log(`${entry.id}\t${entry.domain}\t${entry.kind}\t${targetsOf(entry).join(', ')}`)
    }
    return 0
  }
  if (dryRun) {
    for (const entry of entries) {
      console.log(`${entry.id}\t${displayCommand(entry)}`)
    }
    return 0
  }

  let built = false
  for (const entry of entries) {
    if (entry.requiresBuild && !built) {
      console.log('\n[test-runner] 构建产物前置：node tools/dev-chain.mjs build')
      const build = spawnSync(process.execPath, ['tools/dev-chain.mjs', 'build'], {
        cwd: ROOT,
        stdio: 'inherit',
        env: process.env,
        timeout: 600000
      })
      if (build.error || build.status !== 0) {
        console.error('[test-runner] 构建失败，中止后续条目')
        return build.status ?? 1
      }
      built = true
    }
    const code = runEntry(entry)
    if (code !== 0) {
      console.error(`[test-runner] FAIL ${entry.id}（退出码 ${code}）`)
      return code
    }
  }
  console.log(`\n[test-runner] PASS ${suite}：${entries.length} 个条目`)
  return 0
}

process.exitCode = main(process.argv.slice(2))