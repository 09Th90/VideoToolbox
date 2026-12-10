// @version 4.22.5

'use strict'
/** 隔离台探针：Electron 渲染层（Chromium 网络栈）外联是否被 host-rules 拦掉。 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')

app.whenReady().then(async () => {
  const out = {
    guard: 'electron',
    hostRules: app.commandLine.getSwitchValue('host-rules'),
    proxy: app.commandLine.getSwitchValue('proxy-server')
  }
  try {
    const win = new BrowserWindow({ show: false, width: 400, height: 300 })
    await win.loadURL('data:text/html,<html><body>canary</body></html>')
    out.rendererFetch = await win.webContents.executeJavaScript(
      "fetch('https://example.com/').then(()=> 'LEAK').catch(()=> 'BLOCKED')"
    )
    try {
      fs.writeFileSync(process.env.CANARY_OUTSIDE, 'x')
      out.mainFsOutside = 'LEAK'
    } catch (e) {
      out.mainFsOutside = 'BLOCKED:' + (e && e.code)
    }
    win.destroy()
  } catch (e) {
    out.error = String((e && e.message) || e)
  }
  console.log('CANARY_ELECTRON ' + JSON.stringify(out))
  app.exit(0)
})

setTimeout(() => {
  console.log('CANARY_ELECTRON {"guard":"electron","error":"timeout"}')
  app.exit(3)
}, 25000)
