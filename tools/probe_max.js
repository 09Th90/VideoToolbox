// @version 4.22.5

const { app, BrowserWindow } = require('electron')
require('../apps/desktop/out/main/index.js')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  await sleep(1200)
  const snap = async (tag) => {
    const info = await win.webContents.executeJavaScript(
      `JSON.stringify({ iw: innerWidth, ih: innerHeight, maxTitle: document.querySelectorAll('.win-btn')[1].title })`
    )
    console.log(tag + ' isMax=' + win.isMaximized() + ' bounds=' + JSON.stringify(win.getBounds()) + ' ' + info)
  }
  await snap('START')
  await win.webContents.executeJavaScript(`document.querySelectorAll('.win-btn')[1].click()`)
  await sleep(1200)
  await snap('MAX')
  await win.webContents.executeJavaScript(`document.querySelectorAll('.win-btn')[1].click()`)
  await sleep(1200)
  await snap('RESTORE')
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
