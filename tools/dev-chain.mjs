#!/usr/bin/env node
/**
 * 仓库开发链路统一入口：串行构建、类型检查与领域契约测试。
 *
 * 用法：
 *   node tools/dev-chain.mjs predev
 *   node tools/dev-chain.mjs build
 *   node tools/dev-chain.mjs typecheck
 *   node tools/dev-chain.mjs test-domain <name...>
 *   node tools/dev-chain.mjs test-domain --all
 *   node tools/dev-chain.mjs test-domain --list
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 全量构建顺序：10 个共享包在前，桌面应用最后。 */
export const BUILD_ORDER = Object.freeze([
  '@vt/shared',
  '@vt/agent-core',
  '@vt/calib-memory',
  '@vt/calib-context',
  '@vt/calib-learning',
  '@vt/calib-registry',
  '@vt/calib-wiki',
  '@vt/calib-workflow',
  '@vt/calib-rounds',
  '@vt/agent-host',
  '@vt/desktop',
])

/** 预构建顺序：dev 启动前需要先构建的 10 个依赖包。 */
export const PREBUILD_ORDER = Object.freeze(BUILD_ORDER.slice(0, -1))

/** 领域契约测试注册表。 */
export const DOMAIN_TESTS = Object.freeze({
  'asr:agent': {
    kind: 'tsx-test',
    files: Object.freeze(['tools/subtitle/asr-agent.test.ts']),
  },
  'voiceprint:refilter': {
    kind: 'tsx-test',
    files: Object.freeze(['tools/voiceprint/refilter-jsonl.test.ts']),
  },
  'calib:workflow': {
    kind: 'tsx-test',
    files: Object.freeze([
      'tools/calib-workflow/workflow.test.ts',
      'tools/calib-workflow/llm-proposer.test.ts',
      'tools/calib-workflow/adjudication.test.ts',
      'tools/calib-workflow/propose-cache.test.ts',
    ]),
  },
  'calib:optimization': {
    kind: 'tsx-test',
    files: Object.freeze(['tools/calib-workflow/optimization.test.ts']),
  },
  ipc: {
    kind: 'tsx-test',
    files: Object.freeze(['tools/settings/ipc-contract.test.ts']),
  },
  security: {
    kind: 'tsx-test',
    files: Object.freeze(['tools/security/security.test.ts']),
  },
  csp: {
    kind: 'node-script',
    script: 'tools/gates/check-csp.mjs',
  },
})

const NPM_COMMAND = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function runCommand(command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  })
  if (result.error) {
    console.error(`[dev-chain] 启动失败：${command} ${args.join(' ')}：${result.error.message}`)
    return 1
  }
  if (result.signal) {
    console.error(`[dev-chain] 被信号中断：${result.signal}`)
    return 1
  }
  return result.status ?? 1
}

function resolveNpmInvocation(args) {
  const candidates = []
  if (process.env.npm_execpath && /^npm-cli\.(?:c?js|mjs)$/i.test(path.basename(process.env.npm_execpath))) {
    candidates.push(process.env.npm_execpath)
  }
  if (process.platform === 'win32') {
    // Windows 无法直接 spawn .cmd，优先用当前 Node 启动 npm 自带的 CLI 入口。
    candidates.push(path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  }
  for (const cli of candidates) {
    if (fs.existsSync(cli)) return { command: process.execPath, args: [cli, ...args] }
  }
  if (process.platform === 'win32') {
    return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', NPM_COMMAND, ...args] }
  }
  return { command: NPM_COMMAND, args }
}

function runNpm(args) {
  const invocation = resolveNpmInvocation(args)
  return runCommand(invocation.command, invocation.args)
}

function buildPackages(order) {
  for (const workspace of order) {
    console.log(`[dev-chain] build ${workspace}`)
    const code = runNpm(['run', 'build', '-w', workspace])
    if (code !== 0) return code
  }
  return 0
}

function printDomainList() {
  for (const [name, entry] of Object.entries(DOMAIN_TESTS)) {
    const targets = entry.kind === 'tsx-test' ? entry.files : [entry.script]
    console.log(`${name}\t${targets.join(', ')}`)
  }
}

function printUsage() {
  console.error(
    '用法：node tools/dev-chain.mjs predev | build | typecheck | test-domain <name...> | test-domain --all | test-domain --list'
  )
}

function runDomainTest(name) {
  const entry = DOMAIN_TESTS[name]
  console.log(`[dev-chain] test-domain ${name}`)
  if (entry.kind === 'tsx-test') {
    const missing = entry.files.filter((file) => !fs.existsSync(path.join(ROOT, file)))
    if (missing.length > 0) {
      console.error(`[dev-chain] 测试文件不存在：${missing.join(', ')}`)
      return 1
    }
    return runCommand(process.execPath, ['--import', 'tsx', '--test', ...entry.files])
  }

  const scriptPath = path.join(ROOT, entry.script)
  if (!fs.existsSync(scriptPath)) {
    console.error(`[dev-chain] 脚本不存在：${entry.script}`)
    return 1
  }
  return runCommand(process.execPath, [entry.script])
}

function runDomainCommand(args) {
  if (args.length === 0) {
    printUsage()
    return 2
  }
  if (args.includes('--list')) {
    if (args.length > 1) {
      console.error('[dev-chain] --list 不能与其他参数混用')
      return 2
    }
    printDomainList()
    return 0
  }

  let names
  if (args.includes('--all')) {
    if (args.length > 1) {
      console.error('[dev-chain] --all 不能与其他参数混用')
      return 2
    }
    names = Object.keys(DOMAIN_TESTS)
  } else {
    names = [...new Set(args)]
  }

  const unknown = names.filter((name) => !(name in DOMAIN_TESTS))
  if (unknown.length > 0) {
    console.error(`[dev-chain] 未知领域测试：${unknown.join(', ')}`)
    console.error(`可用项：${Object.keys(DOMAIN_TESTS).join(', ')}`)
    return 2
  }

  for (const name of names) {
    const code = runDomainTest(name)
    if (code !== 0) return code
  }
  return 0
}

function main(argv) {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') {
    printUsage()
    return command ? 0 : 2
  }
  if (command === '--list') {
    if (rest.length > 0) {
      console.error('[dev-chain] --list 不接受额外参数')
      return 2
    }
    printDomainList()
    return 0
  }
  if (command === 'predev') {
    return rest.length === 0 ? buildPackages(PREBUILD_ORDER) : 2
  }
  if (command === 'build') {
    return rest.length === 0 ? buildPackages(BUILD_ORDER) : 2
  }
  if (command === 'typecheck') {
    if (rest.length > 0) return 2
    const buildCode = buildPackages(PREBUILD_ORDER)
    if (buildCode !== 0) return buildCode
    return runNpm(['run', 'typecheck', '--workspaces', '--if-present'])
  }
  if (command === 'test-domain') {
    return runDomainCommand(rest)
  }

  console.error(`[dev-chain] 未知子命令：${command}`)
  printUsage()
  return 2
}

const entryPath = process.argv[1] ? fs.realpathSync(path.resolve(process.argv[1])) : ''
const selfPath = fs.realpathSync(fileURLToPath(import.meta.url))
if (entryPath === selfPath) {
  process.exitCode = main(process.argv.slice(2))
}