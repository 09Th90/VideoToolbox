// @version 4.22.5

'use strict'
/**
 * 隔离台 · Electron 入口包装（临时审计工具，非产品代码）。
 *
 * 用法：electron <此文件> <原入口.js> [...原参数]
 * 作用：
 *   1. 先装 Node 侧 fs/net 闸门（不依赖 NODE_OPTIONS 是否被 Electron 采纳）；
 *   2. 追加 Chromium 开关，把渲染层/网络进程的发往非回环地址的请求变成 ~NOTFOUND；
 *   3. 还原 argv 后 require 原入口，行为与直接 `electron <原入口>` 一致。
 */
const path = require('node:path')

const guardsDir = __dirname
try {
  require(path.join(guardsDir, 'netguard-node.cjs'))
} catch (e) {
  console.error('[isolation] netguard load failed:', e && e.message)
}
try {
  require(path.join(guardsDir, 'fsguard-node.cjs'))
} catch (e) {
  console.error('[isolation] fsguard load failed:', e && e.message)
}

const { app } = require('electron')
app.commandLine.appendSwitch('host-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
app.commandLine.appendSwitch('proxy-server', 'http=127.0.0.1:9;https=127.0.0.1:9')
app.commandLine.appendSwitch('disable-features', 'NetworkServiceSandbox')

const target = process.argv[2]
if (!target) {
  console.error('[isolation] usage: electron electron-entry.cjs <entry.js> [args...]')
  app.exit(64)
} else {
  const resolved = path.resolve(target)
  process.argv = [process.argv[0], resolved, ...process.argv.slice(3)]
  require(resolved)
}
