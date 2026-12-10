// @version 4.22.5

/**
 * media-service 测试夹具（R5/P5a）。
 *
 * 只做两件事：
 * 1. 复用 subtitle harness 的模块级隔离（HARNESS_DATA_ROOT 临时数据根、
 *    VT_NO_SYNC / VT_NO_CALIB_SYNC / VT_SYNC_* / VT_TEST_* 钉死、sitecustomize
 *    写入路径重定向）——import 即生效，不做任何二次实现；
 * 2. 提供 media-service 的 stdin 信封调用（runMediaService / startMediaService）、
 *    入口解析（mediaEntry）、任务目录推导（mediaJobDir）与本地 127.0.0.1 mock
 *    （startMediaHttpMock 支持 32KB 分块节流，供跨进程取消留出时间窗；
 *    startHangingHttpMock 接受连接但不响应，供 timeoutMs 挂起场景）。
 *
 * 不修改生产 Python，不写死供应商地址；所有 mock 只监听 127.0.0.1。
 */
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  FFMPEG,
  FFPROBE,
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  HARNESS_SHIM_DIR,
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  makeShortMedia,
  probeMedia,
  startHttpMock,
  tempDir,
  uniqueRequestId,
  verifyPython
} from '../../subtitle/lib/harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export {
  FFMPEG,
  FFPROBE,
  HARNESS_DATA_ROOT,
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  makeShortMedia,
  probeMedia,
  startHttpMock,
  tempDir,
  uniqueRequestId,
  verifyPython
}

/** media-service 入口（薄注册壳 _media_cli.py）；VT_MEDIA_SERVICE_ENTRY 可覆盖。 */
export const MEDIA_ENTRY = (
  process.env.VT_MEDIA_SERVICE_ENTRY ||
  path.join(PYTHON_ROOT, 'src', 'features', '_media_cli.py')
).trim()

/** 暴露给测试的入口解析；每次调用都读最新 env，便于 diagnose。 */
export function mediaEntry() {
  return (
    process.env.VT_MEDIA_SERVICE_ENTRY ||
    path.join(PYTHON_ROOT, 'src', 'features', '_media_cli.py')
  ).trim()
}

export function verifyMedia() {
  for (const file of [PYTHON_EXE, mediaEntry(), FFMPEG, FFPROBE]) {
    if (!fs.existsSync(file)) throw new Error(`缺少 media 测试依赖：${file}`)
  }
}

/**
 * 跨进程取消的任务目录：<数据根>/data/media_jobs/<sha256(jobId)[:24]>/。
 * 目录名只取哈希前 24 位，绝不把 raw jobId 拼进路径（ADR §5.3）。
 */
export function mediaJobDir(dataRoot, jobId) {
  const digest = crypto.createHash('sha256').update(String(jobId), 'utf8').digest('hex')
  return path.join(dataRoot, 'data', 'media_jobs', digest.slice(0, 24))
}

export const MEDIA_REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

/**
 * 启动一次 media-service 子进程（不等待结束），供跨进程取消等需要中途干预的
 * 用例使用。返回 { promise, child }；promise resolve 的形态与 runMediaService 一致。
 *
 * 隔离口径与 subtitle harness runSubtitleService（L147-168）完全一致：
 * extraEnv 之后强制覆盖 VT_DATA_ROOT / VT_NO_SYNC / VT_NO_CALIB_SYNC /
 * VT_SYNC_* / VT_TEST_* / PYTHONPATH，任何调用方都不能把测试指回真实用户库。
 */
export function startMediaService(request, options = {}) {
  verifyPython()
  const {
    dataRoot = HARNESS_DATA_ROOT,
    timeoutMs = 240000,
    env = {},
    extraEnv = {},
    entry,
    exe = PYTHON_EXE,
    cwd = PYTHON_ROOT
  } = options
  const isolatedRoot = dataRoot || HARNESS_DATA_ROOT
  const childEnv = {
    ...process.env,
    VT_PYTHON_ROOT: PYTHON_ROOT,
    VT_MEDIA_SERVICE_ENTRY: MEDIA_ENTRY,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    ...env,
    ...extraEnv,
    // 最后钉死隔离口径（放在 extraEnv 之后，照 runSubtitleService L156-167）：
    // 测试期间禁止 kb-sync，数据根只能是临时目录。
    VT_DATA_ROOT: isolatedRoot,
    VT_NO_SYNC: '1',
    VT_NO_CALIB_SYNC: '1',
    VT_SYNC_DIR: HARNESS_SYNC_DIR,
    VT_SYNC_ROOT: HARNESS_SYNC_ROOT,
    VT_SYNC_KB: HARNESS_SYNC_KB,
    VT_TEST_KB_PATH: HARNESS_SYNC_KB,
    VT_TEST_DATA_ROOT: HARNESS_DATA_ROOT,
    VT_TEST_REAL_KB: REAL_KB,
    PYTHONPATH: HARNESS_PYTHONPATH
  }

  let timedOut = false
  const child = spawn(exe, [entry || mediaEntry()], {
    cwd,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: childEnv
  })
  const promise = new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let finished = false
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      timedOut = true
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } else {
        child.kill('SIGKILL')
      }
      reject(new Error(`media-service 超时（${timeoutMs}ms）`))
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      let envelope = null
      try {
        envelope = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
      } catch {
        /* stdout 不是单 JSON 时调用方自行断言 raw stdout */
      }
      const events = parseNdjsonEvents(stderr)
      resolve({ code, stdout, stderr, envelope, events, timedOut })
    })
    child.stdin.on('error', () => { /* 服务提前退出时 stdin EPIPE 不致命 */ })
    child.stdin.end(JSON.stringify(request))
  })
  return { promise, child }
}

/** 解析 stderr NDJSON 行；非 JSON 行原样保留为 {type:'raw', line} 以便断言失败。 */
export function parseNdjsonEvents(stderr) {
  return String(stderr || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { type: 'raw', line }
      }
    })
}

/** 一次一请求的封装：startMediaService + await promise。 */
export async function runMediaService(request, options = {}) {
  const { promise } = startMediaService(request, options)
  return promise
}

/**
 * 本地文件 mock：routes 为 { [请求路径]: { file, contentType } }，未命中 404。
 * throttle>0 时每 32KB 睡 throttle 秒（给「取消下载」留出时间窗）。
 * 记录每次请求（method/url/headers），只监听 127.0.0.1。
 */
export async function startMediaHttpMock(routes, { throttle = 0 } = {}) {
  const requests = []
  const server = http.createServer((req, res) => {
    const record = { method: req.method || '', url: req.url || '', headers: req.headers }
    requests.push(record)
    // 客户端被 kill（取消下载）时 socket 会断，写响应的 error 不能炸掉服务。
    res.on('error', () => { /* 客户端已断开，忽略 */ })
    req.on('error', () => { /* 同上 */ })
    const pathname = (req.url || '').split('?')[0]
    const route = req.method === 'GET' ? routes[pathname] : undefined
    if (!route || !fs.existsSync(route.file)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    let data
    try {
      data = fs.readFileSync(route.file)
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(String(error?.stack || error))
      return
    }
    res.writeHead(200, {
      'content-type': route.contentType || 'application/octet-stream',
      'content-length': String(data.length)
    })
    if (throttle > 0) {
      // 异步分块发送：每 32KB 停 throttle 秒，不阻塞事件循环，
      // 同一 server 上的其他连接（探测/信息提取）照常服务。
      const step = 32 * 1024
      let offset = 0
      const pump = () => {
        if (res.destroyed || res.writableEnded) return
        if (offset >= data.length) {
          res.end()
          return
        }
        res.write(data.subarray(offset, offset + step))
        offset += step
        setTimeout(pump, throttle * 1000)
      }
      pump()
    } else {
      res.end(data)
    }
  })
  server.on('clientError', (err, socket) => {
    try { socket.destroy() } catch { /* 已断开 */ }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

/** 挂起 mock：接受 TCP 连接但永不响应（供 timeoutMs 小值 + 挂起场景）。 */
export async function startHangingHttpMock() {
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    // 不写任何响应字节，保持挂起；连接挂到 sockets 上，close 时统一销毁。
    req.resume()
    sockets.add(res.socket)
    res.socket?.on('close', () => sockets.delete(res.socket))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy()
      server.close(() => resolve())
    })
  }
}

/**
 * 本地正向代理 mock（测试专用）：配合生产开关 VT_YTDLP_PROXY=<本地址> 使用，
 * 让 download 链路完全可测——
 *  · 跳过系统代理探测（真实出网校验 gstatic 204，测试禁止）与内置 mihomo 引导；
 *  · 只允许转发 127.0.0.1 目标，非本机 host / CONNECT 一律 403（硬性不出网）；
 *  · throttle>0 时每 32KB 停 throttle 秒（给「取消下载」留出时间窗）。
 */
export async function startLocalForwardProxyMock({ throttle = 0 } = {}) {
  const requests = []
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method || '', url: req.url || '' })
    res.on('error', () => { /* 客户端被 kill（取消下载）时忽略 */ })
    req.on('error', () => { /* 同上 */ })
    const fail = (code, message) => {
      try {
        res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(message)
      } catch { /* 已断开 */ }
    }
    if ((req.method || '').toUpperCase() === 'CONNECT') {
      fail(403, 'CONNECT is not allowed in media tests')
      return
    }
    const match = /^https?:\/\/([^/?#]+)(?:\/[^#]*)?/.exec(req.url || '')
    if (!match) {
      fail(400, 'forward proxy requires absolute-form request target')
      return
    }
    const host = match[1].split(':')[0].toLowerCase()
    if (host !== '127.0.0.1' && host !== 'localhost') {
      fail(403, `non-local host is forbidden in media tests: ${host}`)
      return
    }
    const headers = { ...req.headers, host: match[1] }
    delete headers['proxy-connection']
    const upstream = http.get(req.url, { headers }, (up) => {
      const chunks = []
      up.on('data', (chunk) => chunks.push(chunk))
      up.on('end', () => {
        const data = Buffer.concat(chunks)
        if (res.writableEnded || res.destroyed) return
        res.writeHead(up.statusCode || 502, {
          'content-type': up.headers['content-type'] || 'application/octet-stream',
          'content-length': String(data.length)
        })
        if (throttle > 0) {
          const step = 32 * 1024
          let offset = 0
          const pump = () => {
            if (res.destroyed || res.writableEnded) return
            if (offset >= data.length) {
              res.end()
              return
            }
            res.write(data.subarray(offset, offset + step))
            offset += step
            setTimeout(pump, throttle * 1000)
          }
          pump()
        } else {
          res.end(data)
        }
      })
      up.on('error', () => fail(502, 'upstream read error'))
    })
    upstream.on('error', () => fail(502, 'upstream connect error'))
  })
  server.on('clientError', (err, socket) => {
    try { socket.destroy() } catch { /* 已断开 */ }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}
