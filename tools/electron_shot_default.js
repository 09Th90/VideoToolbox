// @version 4.22.5

const { app, BrowserWindow } = require('electron')
require('../apps/desktop/out/main/index.js')
const fs = require('node:fs')
const path = require('node:path')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1000)
  const labels = ['字幕处理', '设置', '流水线', '视频处理', '视频库']
  const names = ['subtitle', 'settings', 'pipeline', 'download', 'library']
  for (let i = 0; i < labels.length; i++) {
    await win.webContents.executeJavaScript(`(() => {
      const item = Array.from(document.querySelectorAll('.nav-item')).find((n) => n.querySelector('.ni-label')?.textContent.trim() === ${JSON.stringify(labels[i])});
      item?.click();
    })()`)
    await sleep(700)
    const img = await win.webContents.capturePage()
    fs.writeFileSync(path.join(__dirname, 'shots', 'default-' + names[i] + '.png'), img.toPNG())
    console.log('shot default-' + names[i], img.getSize().width + 'x' + img.getSize().height)
  }
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
