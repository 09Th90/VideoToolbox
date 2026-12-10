#!/usr/bin/env node
// @version 4.22.5

/**
 * 本机假投稿服务（W5-E 真跑演练用）。
 *
 * 只接收演练 JSON 并回显一张本地收据：
 * - GET  /health      → { ok: true }
 * - POST /api/submit  → 校验 videoPath / title / tags 必填，成功返回
 *                       { ok: true, receivedAt, id: 'fake-<n>', received }
 *
 * 仅监听 127.0.0.1，**永不请求 B 站**，不写任何用户生产数据。
 *
 * 启动：node tools/fake-bili/server.mjs
 * 端口：默认 8791，可用环境变量 PORT 覆盖（如 PORT=8792）。
 */
import http from 'node:http'

const PORT = Number(process.env.PORT ?? 8791)
const HOST = '127.0.0.1'
const MAX_BODY_BYTES = 1024 * 1024

let counter = 0

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body)
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体超过 1 MiB 上限'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`)

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { ok: true })
  }

  if (req.method === 'POST' && url.pathname === '/api/submit') {
    let body
    try {
      const text = await readBody(req)
      body = text ? JSON.parse(text) : {}
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: 'invalid JSON: ' + error.message })
    }

    const videoPath = String(body.videoPath ?? '').trim()
    const title = String(body.title ?? '').trim()
    const tags = Array.isArray(body.tags)
      ? body.tags.map((tag) => String(tag).trim()).filter(Boolean)
      : []

    const missing = []
    if (!videoPath) missing.push('videoPath')
    if (!title) missing.push('title')
    if (tags.length === 0) missing.push('tags')
    if (missing.length > 0) {
      return sendJson(res, 400, { ok: false, error: `缺少必填字段: ${missing.join(', ')}` })
    }

    counter += 1
    return sendJson(res, 200, {
      ok: true,
      receivedAt: new Date().toISOString(),
      id: `fake-${counter}`,
      received: { videoPath, title, tags }
    })
  }

  return sendJson(res, 404, { ok: false, error: 'not found' })
})

server.listen(PORT, HOST, () => {
  console.log(`[fake-bili] 演练投稿服务已启动: http://${HOST}:${PORT}（仅本机演练，不会发往 B 站）`)
})

function shutdown() {
  server.close(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
