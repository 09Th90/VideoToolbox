// @version 4.22.5

'use strict'
/**
 * 隔离台 · Node / Electron 主进程网络闸门（临时审计工具，非产品代码）。
 *
 * 用法：NODE_OPTIONS=--require <此文件>，或在 electron 入口里 require。
 * 行为：包装 dns / net / tls / http / https / fetch 的外联出口；除回环地址外
 *       一律先写一行 JSON 到 VT_NETGUARD_LOG，再抛 ENETGUARD 错误。
 * 说明：只管 Node 侧；渲染层由 electron-entry.cjs 的 Chromium 开关负责。
 */
const fs = require('node:fs')
const net = require('node:net')
const tls = require('node:tls')
const dns = require('node:dns')
const http = require('node:http')
const https = require('node:https')

if (global.__VT_NETGUARD_INSTALLED__) {
  return
}
global.__VT_NETGUARD_INSTALLED__ = true

const LOG = process.env.VT_NETGUARD_LOG || ''
const ALLOW_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0'])

function record(kind, target, extra) {
  if (!LOG) return
  try {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      pid: process.pid,
      kind,
      target: String(target),
      ...(extra ? { extra } : {})
    })
    fs.appendFileSync(LOG, line + '\n', { encoding: 'utf8' })
  } catch {
    /* 日志失败不影响拦截 */
  }
}

function hostAllowed(host) {
  if (host === undefined || host === null || host === '') return true
  let s = String(host).trim().replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
  if (!s) return true
  if (s.startsWith('/') || s.startsWith('\\\\.\\pipe') || s.startsWith('\\\\?\\pipe') || s.includes('\\pipe\\')) return true // 本地 socket / 命名管道
  if (!s.includes('::')) {
    const idx = s.lastIndexOf(':')
    if (idx > 0 && /^\d+$/.test(s.slice(idx + 1))) s = s.slice(0, idx) // host:port
  }
  if (ALLOW_HOSTS.has(s)) return true
  if (s.endsWith('.localhost')) return true
  return false
}

function deny(kind, target) {
  record(kind, target)
  const err = new Error(`[netguard] blocked ${kind}: ${String(target)}`)
  err.code = 'ENETGUARD'
  throw err
}

// ---- net.Socket.connect ----------------------------------------------------
const origSocketConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function patchedConnect(...args) {
  let host = ''
  const a0 = args[0]
  if (a0 && typeof a0 === 'object') {
    host = a0.path || a0.host || a0.hostname || ''
  } else if (typeof a0 === 'string' && !/^\d+$/.test(a0)) {
    host = a0
  } else {
    host = args[1]
  }
  if (!hostAllowed(host)) return deny('net.Socket.connect', host)
  return origSocketConnect.apply(this, args)
}

// ---- net.connect / createConnection ---------------------------------------
for (const name of ['connect', 'createConnection']) {
  const orig = net[name]
  if (typeof orig !== 'function') continue
  net[name] = function patchedNetConnect(...args) {
    const a0 = args[0]
    const host =
      a0 && typeof a0 === 'object' ? a0.path || a0.host || a0.hostname || '' : typeof a0 === 'string' ? a0 : args[1]
    if (!hostAllowed(host)) return deny(`net.${name}`, host)
    return orig.apply(this, args)
  }
}

// ---- tls.connect -----------------------------------------------------------
const origTlsConnect = tls.connect
tls.connect = function patchedTlsConnect(...args) {
  const a0 = args[0]
  const host =
    a0 && typeof a0 === 'object' ? a0.servername || a0.host || a0.hostname || '' : typeof a0 === 'string' ? a0 : args[1]
  if (!hostAllowed(host)) return deny('tls.connect', host)
  return origTlsConnect.apply(this, args)
}

// ---- dns -------------------------------------------------------------------
for (const name of ['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny']) {
  const orig = dns[name]
  if (typeof orig !== 'function') continue
  dns[name] = function patchedDns(...args) {
    const host = args[0]
    if (!hostAllowed(host)) return deny(`dns.${name}`, host)
    return orig.apply(this, args)
  }
}
if (dns.promises) {
  for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
    const orig = dns.promises[name]
    if (typeof orig !== 'function') continue
    dns.promises[name] = function patchedDnsPromise(...args) {
      const host = args[0]
      if (!hostAllowed(host)) return Promise.reject(Object.assign(new Error(`[netguard] blocked dns.promises.${name}: ${host}`), { code: 'ENETGUARD' }))
      return orig.apply(this, args)
    }
  }
}

// ---- http / https ----------------------------------------------------------
function hostOf(input) {
  try {
    if (typeof input === 'string') return new URL(input).hostname
    if (input instanceof URL) return input.hostname
    if (input && typeof input === 'object') return input.hostname || input.host || ''
  } catch {
    /* 解析失败交给原函数 */
  }
  return ''
}
for (const [mod, label] of [
  [http, 'http'],
  [https, 'https']
]) {
  for (const name of ['request', 'get']) {
    const orig = mod[name]
    if (typeof orig !== 'function') continue
    mod[name] = function patchedRequest(...args) {
      const host = hostOf(args[0])
      if (!hostAllowed(host)) return deny(`${label}.${name}`, host)
      return orig.apply(this, args)
    }
  }
}

// ---- fetch -----------------------------------------------------------------
const origFetch = globalThis.fetch
if (typeof origFetch === 'function') {
  globalThis.fetch = function patchedFetch(input, init) {
    const host = hostOf(input)
    if (!hostAllowed(host)) {
      record('fetch', host)
      return Promise.reject(Object.assign(new Error(`[netguard] blocked fetch: ${host}`), { code: 'ENETGUARD' }))
    }
    return origFetch.call(this, input, init)
  }
}

if (process.env.VT_GUARD_PROBE === '1') {
  record('guard.loaded', 'netguard-node', { argv: process.argv.slice(0, 3) })
}
