#!/usr/bin/env node
// @version 4.22.5

/**
 * 隔离台 · 全量冒烟执行器（临时审计工具，非产品代码）。
 *
 * 在沙箱副本 work/ 里串行执行 npm 脚本，逐项落日志，并统计该套件期间
 * 产生的外联尝试 / 越界写尝试。单项失败不中断。
 *
 * 用法：
 *   node run-isolation.mjs --run <runDir> --mode deny --python-root <path> [--only regex] [--skip regex] [--timeout 900]
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

function arg(name, fallback = '') {
  const i = process.argv.indexOf('--' + name)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const has = (name) => process.argv.includes('--' + name)

const RUN = path.resolve(arg('run', path.join(process.cwd())))
const WORK = path.join(RUN, 'work')
const GUARDS = path.join(RUN, 'guards')
const LOGS = path.join(RUN, 'logs')
const MODE = arg('mode', 'deny')
const PY_ROOT = arg('python-root', process.env.VT_PYTHON_ROOT || '')
const PY_EXE = arg('python-exe', '')
const TIMEOUT = Number(arg('timeout', '900')) * 1000
const ONLY = arg('only', '')
const SKIP = arg('skip', '')
const LABEL = arg('label', 'A')
const OUT = path.join(RUN, 'evidence', `suite-results-${LABEL}.json`)
const NODE_DIR = arg('node-dir', '')

fs.mkdirSync(LOGS, { recursive: true })
fs.mkdirSync(path.join(RUN, 'evidence'), { recursive: true })

const NET_LOG = path.join(LOGS, `net-${LABEL}.jsonl`)
const FS_LOG = path.join(LOGS, `fs-${LABEL}.jsonl`)

// ---------- 沙箱内改写 electron 入口（只改 work/package.json 副本） ----------
const pkgPath = path.join(WORK, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
const entry = path.join(GUARDS, 'electron-entry.cjs')
if (!has('no-rewrite')) {
  let changed = 0
  for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
    if (typeof cmd !== 'string') continue
    if (cmd.includes('electron-entry.cjs')) continue
    const next = cmd.replace(/(^|&&\s*|;\s*)electron (?!-)/g, (m, pre) => `${pre}electron "${entry}" `)
    if (next !== cmd) {
      pkg.scripts[name] = next
      changed += 1
    }
  }
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  console.log(`[isolation] electron 入口已改写：${changed} 个脚本`)
}

// ---------- 选套件 ----------
const ALL = Object.keys(pkg.scripts || {})
const isSuite = (name) =>
  name === 'build' ||
  name === 'typecheck' ||
  name === 'typecheck:ts7' ||
  /^(test|gate|golden|verify)(:|$)/.test(name)

let suites = ALL.filter(isSuite)
if (ONLY) suites = suites.filter((s) => new RegExp(ONLY).test(s))
if (SKIP) suites = suites.filter((s) => !new RegExp(SKIP).test(s))

const order = ['typecheck', 'typecheck:ts7', 'build']
suites.sort((a, b) => {
  const ia = order.indexOf(a)
  const ib = order.indexOf(b)
  if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  return a.localeCompare(b)
})

// ---------- env ----------
const ORIG_PATH = process.env.PATH || process.env.Path || ''
const baseEnv = {
  ...process.env,
  VT_DATA_ROOT: path.join(RUN, 'data', 'program'),
  TEMP: path.join(RUN, 'data', 'tmp'),
  TMP: path.join(RUN, 'data', 'tmp'),
  TMPDIR: path.join(RUN, 'data', 'tmp'),
  APPDATA: path.join(RUN, 'data', 'appdata'),
  LOCALAPPDATA: path.join(RUN, 'data', 'localappdata'),
  npm_config_cache: path.join(RUN, 'data', 'npm-cache'),
  NPM_CONFIG_CACHE: path.join(RUN, 'data', 'npm-cache'),
  npm_config_logs_dir: path.join(RUN, 'data', 'npm-logs'),
  NPM_CONFIG_LOGS_DIR: path.join(RUN, 'data', 'npm-logs'),
  ELECTRON_CACHE: path.join(RUN, 'data', 'electron-cache'),
  VT_NETGUARD_LOG: NET_LOG,
  VT_FSGUARD_LOG: FS_LOG,
  VT_FSGUARD_MODE: MODE,
  VT_GUARD_ALLOW: RUN,
  VT_GUARD_WATCH: PY_ROOT,
  VT_GUARD_PYROOT: PY_ROOT,
  VT_PYGUARD: '1',
  PYTHONPATH: `${path.join(GUARDS, 'pysite')};${process.env.PYTHONPATH || ''}`,
  PYTHONPYCACHEPREFIX: path.join(RUN, 'data', 'pycache'),
  PYTHONDONTWRITEBYTECODE: '',
  NODE_OPTIONS: `--require "${path.join(GUARDS, 'netguard-node.cjs').split(path.sep).join('/')}" --require "${path.join(GUARDS, 'fsguard-node.cjs').split(path.sep).join('/')}"`,
  ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
  CI: '1'
}
if (NODE_DIR) baseEnv.Path = `${NODE_DIR};${ORIG_PATH}`
if (PY_ROOT) baseEnv.VT_PYTHON_ROOT = PY_ROOT
if (PY_EXE) baseEnv.VT_PYTHON_EXE = PY_EXE

// Windows 环境变量大小写不敏感：先按小写归一，避免 PATH/Path 这类重复键把值截断
const ENV = {}
for (const [k, v] of Object.entries(baseEnv)) ENV[k.toLowerCase()] = v

function sizeOf(file) {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}
function linesSince(file, offset) {
  try {
    const buf = fs.readFileSync(file)
    if (buf.length <= offset) return []
    return buf.subarray(offset).toString('utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
}

function runOne(script) {
  return new Promise((resolve) => {
    const logFile = path.join(LOGS, `${LABEL}-${script.replace(/[:\\/]+/g, '_')}.log`)
    const fd = fs.openSync(logFile, 'w')
    const netOffset = sizeOf(NET_LOG)
    const fsOffset = sizeOf(FS_LOG)
    const started = Date.now()
    const child = spawn('npm.cmd', ['run', script], {
      cwd: WORK,
      shell: true,
      env: ENV,
      windowsHide: true
    })
    let timedOut = false
    let killed = false
    const timer = setTimeout(() => {
      timedOut = true
      killed = true
      try {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      } catch {
        /* ignore */
      }
    }, TIMEOUT)

    const pipe = (stream, target) => {
      stream.on('data', (chunk) => {
        fs.writeSync(fd, chunk)
        target.write(chunk)
      })
    }
    pipe(child.stdout, process.stdout)
    pipe(child.stderr, process.stderr)

    child.on('close', (code) => {
      clearTimeout(timer)
      fs.closeSync(fd)
      const netLines = linesSince(NET_LOG, netOffset).filter((l) => !/pipe/i.test(l))
      const fsLines = linesSince(FS_LOG, fsOffset)
      const WRITE_KIND =
        /"kind":"(fs\.(writeFileSync|appendFileSync|mkdirSync|renameSync|copyFileSync|rmSync|rmdirSync|unlinkSync|truncateSync|createWriteStream|open|openSync|promises\.\w+)|py\.(open\.write|os\.\w+))"/
      const READ_KIND = /"kind":"(fs\.(existsSync|statSync|readFileSync|readdirSync)|py\.open\.read)"/
      const logText = fs.readFileSync(logFile, 'utf8')
      const tail = logText.trimEnd().split(/\r?\n/).slice(-14).join('\n')
      resolve({
        script,
        label: LABEL,
        exitCode: code,
        ok: code === 0 && !timedOut,
        timedOut,
        killed,
        durationMs: Date.now() - started,
        netAttempts: netLines.length,
        fsOutsideWrites: fsLines.filter((l) => WRITE_KIND.test(l)).length,
        fsExternalReads: fsLines.filter((l) => READ_KIND.test(l)).length,
        guardDenied: fsLines.filter((l) => /EFSGUARD|PermissionError/.test(l)).length,
        log: path.relative(RUN, logFile),
        tail
      })
    })
  })
}

const results = []
for (const script of suites) {
  console.log(`\n=== [${LABEL}] ${script} ===`)
  const r = await runOne(script)
  console.log(
    `${r.ok ? 'PASS' : 'FAIL'} ${script} (${r.durationMs} ms, exit ${r.exitCode}${r.timedOut ? ', TIMEOUT' : ''})` +
      (r.netAttempts || r.fsOutsideWrites ? ` | net=${r.netAttempts} outsideWrite=${r.fsOutsideWrites}` : '')
  )
  results.push(r)
  fs.writeFileSync(
    OUT,
    JSON.stringify(
      {
        label: LABEL,
        mode: MODE,
        pythonRoot: PY_ROOT,
        pythonExe: PY_EXE,
        generatedAt: new Date().toISOString(),
        passed: results.filter((x) => x.ok).length,
        failed: results.filter((x) => !x.ok).length,
        suites: results
      },
      null,
      2
    ) + '\n',
    'utf8'
  )
}

const passed = results.filter((x) => x.ok).length
console.log(`\n=== [${LABEL}] ${passed}/${results.length} pass, ${results.length - passed} fail ===`)
process.exit(results.length - passed === 0 ? 0 : 1)
