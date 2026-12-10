// @version 4.22.5

// 本机假投稿服务自测：只监听 127.0.0.1，永不请求真实 B 站。
// 断言：/health 200、/api/submit 合法体 200 且回执带 id、缺字段 400、GET /api/submit 405。
import { spawn } from 'node:child_process'
import process from 'node:process'

const PORT = process.env.PORT || '8798'
const BASE = `http://127.0.0.1:${PORT}`

function fail(msg) {
  console.error('FAKE-BILI SELFTEST FAIL:', msg)
  process.exitCode = 1
}

const server = spawn(process.execPath, ['tools/fake-bili/server.mjs'], {
  env: { ...process.env, PORT },
  stdio: ['ignore', 'pipe', 'pipe']
})

let booted = false
server.stdout.on('data', (chunk) => {
  if (String(chunk).includes('listening')) booted = true
})
server.stderr.on('data', (chunk) => process.stderr.write(chunk))

async function waitReady(tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(`${BASE}/health`)
      if (res.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

try {
  if (!(await waitReady())) {
    fail('服务 4s 内未就绪')
  } else {
    const health = await fetch(`${BASE}/health`)
    const healthBody = await health.json()
    console.log('health', health.status, JSON.stringify(healthBody))
    if (health.status !== 200 || healthBody.ok !== true) fail('health 断言失败')

    const good = await fetch(`${BASE}/api/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ videoPath: 'D:/videos/demo.mp4', title: '演练', tags: ['demo'] })
    })
    const goodBody = await good.json()
    console.log('submit', good.status, JSON.stringify(goodBody))
    if (good.status !== 200 || goodBody.ok !== true || !String(goodBody.id || '').startsWith('fake-')) {
      fail('合法投稿未返回 fake-* 回执')
    }

    const bad = await fetch(`${BASE}/api/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ videoPath: 'D:/videos/demo.mp4' })
    })
    const badBody = await bad.json()
    console.log('submit-missing', bad.status, JSON.stringify(badBody))
    if (bad.status !== 400 || badBody.ok !== false) fail('缺字段未返回 400')

    const wrongMethod = await fetch(`${BASE}/api/submit`)
    console.log('wrong-method', wrongMethod.status)
    if (wrongMethod.status < 400) fail('GET /api/submit 未被拒绝（应 4xx）')

    if (!booted) console.warn('（服务未打印 listening，但端口可用）')
  }
} finally {
  server.kill()
}

if (!process.exitCode) console.log('FAKE-BILI SELFTEST OK')
