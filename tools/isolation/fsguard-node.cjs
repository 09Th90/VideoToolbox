// @version 4.22.5

'use strict'
/**
 * 隔离台 · Node / Electron 主进程文件闸门（临时审计工具，非产品代码）。
 *
 * 白名单：VT_GUARD_ALLOW（分号分隔）
 * 监视根：VT_GUARD_WATCH（分号分隔，读取也记录，用于清点外部依赖）
 * 模式： VT_FSGUARD_MODE=audit(默认，只记) | deny(越界写直接 EACCES)
 * 日志： VT_FSGUARD_LOG（JSONL，一行一次）
 *
 * 覆盖：写类 fs API（同步/回调/promises）与 child_process 的 argv 审计。
 * 注意：junction/symlink 会按 realpath 归因，避免「沙箱内路径其实指向沙箱外」的漏判。
 */
const fs = require('node:fs')
const path = require('node:path')
const cp = require('node:child_process')

if (global.__VT_FSGUARD_INSTALLED__) {
  return
}
global.__VT_FSGUARD_INSTALLED__ = true

const LOG = process.env.VT_FSGUARD_LOG || ''
const MODE = (process.env.VT_FSGUARD_MODE || 'audit').toLowerCase() === 'deny' ? 'deny' : 'audit'
const ALLOW = (process.env.VT_GUARD_ALLOW || '')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => path.resolve(s))
const WATCH = (process.env.VT_GUARD_WATCH || '')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => path.resolve(s))

const realpathNative = fs.realpathSync.native || fs.realpathSync
function canon(p) {
  const s = typeof p === 'string' ? p : String(p)
  try {
    return realpathNative(s)
  } catch {
    return path.resolve(s)
  }
}
function under(child, root) {
  const b = path.resolve(root).toLowerCase().replace(/[\\/]+$/, '')
  const raw = path.resolve(String(child)).toLowerCase()
  if (raw === b || raw.startsWith(b + path.sep) || raw.startsWith(b + '/')) return true
  // junction / symlink 归因：只在路径确实存在时做 realpath，避免热路径上抛异常
  try {
    if (!fs.existsSync(child)) return false
    const a = realpathNative(child).toLowerCase()
    return a === b || a.startsWith(b + path.sep) || a.startsWith(b + '/')
  } catch {
    return false
  }
}
function allowed(p) {
  return ALLOW.some((root) => under(p, root))
}
function watched(p) {
  return WATCH.some((root) => under(p, root))
}
function record(kind, target, extra) {
  if (!LOG) return
  try {
    fs.appendFileSync(
      LOG,
      JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, kind, target: String(target), ...(extra || {}) }) + '\n',
      { encoding: 'utf8' }
    )
  } catch {
    /* ignore */
  }
}
function checkWrite(kind, p) {
  if (p === undefined || p === null || p === '') return
  if (typeof p !== 'string' && !Buffer.isBuffer(p)) return
  const target = Buffer.isBuffer(p) ? p.toString() : p
  if (target.startsWith('\\\\.\\') || target.startsWith('/dev/')) return
  if (allowed(target)) return
  record(kind, target, { mode: MODE })
  if (MODE === 'deny') {
    const err = new Error(`[fsguard] blocked write outside sandbox: ${target}`)
    err.code = 'EFSGUARD'
    throw err
  }
}
function checkRead(kind, p) {
  if (typeof p !== 'string' || !WATCH.length) return
  const raw = path.resolve(p).toLowerCase()
  for (const root of WATCH) {
    const b = root.toLowerCase().replace(/[\\/]+$/, '')
    if (raw === b || raw.startsWith(b + path.sep)) {
      record(kind, p)
      return
    }
  }
}

// ---------- 写类同步 API ----------
const syncWrites = [
  ['writeFileSync', 0],
  ['appendFileSync', 0],
  ['mkdirSync', 0],
  ['renameSync', 1],
  ['copyFileSync', 1],
  ['rmSync', 0],
  ['rmdirSync', 0],
  ['unlinkSync', 0],
  ['truncateSync', 0],
  ['createWriteStream', 0]
]
for (const [name, idx] of syncWrites) {
  const orig = fs[name]
  if (typeof orig !== 'function') continue
  fs[name] = function patched(...args) {
    checkWrite(`fs.${name}`, args[idx])
    if (name === 'renameSync' || name === 'copyFileSync') checkRead(`fs.${name}.src`, args[0])
    return orig.apply(this, args)
  }
}

// open / openSync 需要看 flags
const WRITE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND
function flagsAreWrite(flags) {
  if (typeof flags === 'string') return /[wa]/.test(flags) || flags.includes('+')
  if (typeof flags === 'number') return (flags & WRITE_FLAGS) !== 0
  return false
}
for (const name of ['openSync']) {
  const orig = fs[name]
  fs[name] = function patched(...args) {
    if (flagsAreWrite(args[1])) checkWrite(`fs.${name}`, args[0])
    else checkRead(`fs.${name}.read`, args[0])
    return orig.apply(this, args)
  }
}
const origOpen = fs.open
fs.open = function patched(...args) {
  if (flagsAreWrite(args[1])) checkWrite('fs.open', args[0])
  else checkRead('fs.open.read', args[0])
  return origOpen.apply(this, args)
}

// 读类（仅监视根需要留证）
for (const name of ['readFileSync', 'existsSync', 'statSync', 'readdirSync']) {
  const orig = fs[name]
  if (typeof orig !== 'function') continue
  fs[name] = function patched(...args) {
    checkRead(`fs.${name}`, args[0])
    return orig.apply(this, args)
  }
}

// ---------- fs.promises ----------
if (fs.promises) {
  const promiseWrites = [
    ['writeFile', 0],
    ['appendFile', 0],
    ['mkdir', 0],
    ['rename', 1],
    ['copyFile', 1],
    ['rm', 0],
    ['rmdir', 0],
    ['unlink', 0],
    ['truncate', 0]
  ]
  for (const [name, idx] of promiseWrites) {
    const orig = fs.promises[name]
    if (typeof orig !== 'function') continue
    fs.promises[name] = function patched(...args) {
      checkWrite(`fs.promises.${name}`, args[idx])
      return orig.apply(this, args)
    }
  }
  const origPromiseOpen = fs.promises.open
  if (typeof origPromiseOpen === 'function') {
    fs.promises.open = function patched(...args) {
      if (flagsAreWrite(args[1])) checkWrite('fs.promises.open', args[0])
      return origPromiseOpen.apply(this, args)
    }
  }
}

// ---------- child_process argv 审计（只记不拦） ----------
const ABS = /^[a-zA-Z]:[\\/]|^\\\\/
function auditArgv(kind, file, args) {
  const argv = [file, ...(Array.isArray(args) ? args : [])].filter((x) => typeof x === 'string')
  const external = argv.filter((a) => ABS.test(a) && !allowed(a))
  if (external.length) record(`cp.${kind}.external`, external.join(' | '), { file: String(file) })
  else record(`cp.${kind}`, String(file), { argc: argv.length })
}
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const orig = cp[name]
  if (typeof orig !== 'function') continue
  cp[name] = function patched(file, args, ...rest) {
    try {
      auditArgv(name, file, Array.isArray(args) ? args : [])
    } catch {
      /* ignore */
    }
    return orig.call(this, file, args, ...rest)
  }
}

if (process.env.VT_GUARD_PROBE === '1') {
  record('guard.loaded', 'fsguard-node', { allow: ALLOW.length, watch: WATCH.length, mode: MODE })
}
