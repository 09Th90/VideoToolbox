#!/usr/bin/env node
// @version 4.22.5

/**
 * 打开字幕校准页并截图（用于人工验收；不启动作业）。
 * 用法：node tools/p8/capture-calib.mjs <cdp-port> <out.png>
 */
import fs from 'node:fs'
import path from 'node:path'

const port = Number(process.argv[2] || 9555)
const out = process.argv[3] || path.resolve('docs', 'gates', 'p8-evidence-calib-merge', 'subtitle-calib-page.png')
fs.mkdirSync(path.dirname(out), { recursive: true })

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
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面脚本异常')
  return result.result?.value
}
await send('Runtime.enable')
await send('Page.enable')
const nav = await evaluate(`(() => {
  const button = [...document.querySelectorAll('nav button')].find((node) => /字幕处理/.test(node.textContent || ''))
  if (button) button.click()
  return Boolean(button)
})()`)
if (!nav) throw new Error('未找到字幕处理导航')
await new Promise((resolve) => setTimeout(resolve, 800))
const tab = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find((node) => (node.textContent || '').trim() === '字幕校准')
  if (button) button.click()
  return Boolean(button)
})()`)
if (!tab) throw new Error('未找到字幕校准分段')
await new Promise((resolve) => setTimeout(resolve, 500))
const state = await evaluate(`(() => ({
  hasCockpit: [...document.querySelectorAll('nav button')].some((node) => /驾驶舱|cockpit/i.test(node.textContent || '')),
  buttons: [...document.querySelectorAll('#calibStage')].flatMap((node) => [...(node.parentElement?.parentElement?.querySelectorAll('button') || [])]).map((node) => node.textContent.trim()),
  stage: document.getElementById('calibStage')?.textContent?.trim(),
  text: (document.getElementById('calibStage')?.parentElement?.parentElement?.innerText || '').slice(0, 1200)
}))()`)
const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
fs.writeFileSync(out, Buffer.from(shot.data, 'base64'))
console.log(JSON.stringify({ page: page.url, state, screenshot: out }, null, 2))
socket.close()
