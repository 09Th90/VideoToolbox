#!/usr/bin/env node
/**
 * P8 安装版烟测：通过 CDP 调用 preload `window.vt.calibAgent`，验证
 * 安装包内 Electron + Python MCP 能真实 start→done，并截图。
 * 用法：node tools/p8/packaged-smoke.mjs <cdp-port> <source.srt> <outDir>
 */
import fs from 'node:fs'
import path from 'node:path'

const port = Number(process.argv[2] || 9333)
const source = process.argv[3]
const outDir = process.argv[4] || path.resolve('docs', 'gates', 'p8-evidence')
if (!source) throw new Error('缺少 source.srt 参数')
fs.mkdirSync(outDir, { recursive: true })

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = targets.find((target) => target.type === 'page')
if (!page) throw new Error('未找到 CDP 页面')
const socket = new WebSocket(page.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()

socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (typeof message.id !== 'number') return
  const entry = pending.get(message.id)
  if (!entry) return
  pending.delete(message.id)
  if (message.error) entry.reject(new Error(message.error.message))
  else entry.resolve(message.result)
})

await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})

function send(method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面脚本异常')
  return result.result?.value
}

await send('Runtime.enable')
await send('Page.enable')
await evaluate("localStorage.setItem('vt.cockpit.enabled', 'on'); location.reload(); true")
await new Promise((resolve) => setTimeout(resolve, 1500))
const api = await evaluate('typeof window.vt?.calibAgent')
if (api !== 'object') throw new Error(`preload calibAgent 不可用：${api}`)
const started = await evaluate(`window.vt.calibAgent.start(${JSON.stringify({ sourcePath: source, mode: 'pgr' })})`)
if (!started?.ok) throw new Error(`start 失败：${JSON.stringify(started)}`)
const jobId = started.job.jobId
let final
const deadline = Date.now() + 45000
while (Date.now() < deadline) {
  const status = await evaluate(`window.vt.calibAgent.status(${JSON.stringify(jobId)})`)
  final = status?.job
  if (final && ['done', 'failed', 'cancelled'].includes(final.state)) break
  await new Promise((resolve) => setTimeout(resolve, 500))
}
if (!final || final.state !== 'done') throw new Error(`作业未完成：${JSON.stringify(final)}`)

await evaluate(`(() => {
  const nav = [...document.querySelectorAll('[data-feature], nav button, nav a')]
    .find((node) => /驾驶舱|cockpit/i.test(node.textContent || ''))
  if (nav) nav.click()
  return Boolean(nav)
})()`)
await new Promise((resolve) => setTimeout(resolve, 1000))
const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
fs.writeFileSync(path.join(outDir, 'cockpit-installed.png'), Buffer.from(shot.data, 'base64'))
fs.writeFileSync(path.join(outDir, 'packaged-smoke.json'), `${JSON.stringify({
  generatedAt: new Date().toISOString(),
  appUrl: page.url,
  jobId,
  state: final.state,
  stage: final.stage,
  chunks: final.chunks,
  commits: final.commits,
  report: final.report,
  screenshot: 'cockpit-installed.png'
}, null, 2)}\n`, 'utf8')
console.log(`[p8] job=${jobId} state=${final.state} chunks=${final.chunks} commits=${final.commits}`)
socket.close()
