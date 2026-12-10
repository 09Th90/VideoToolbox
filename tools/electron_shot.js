// @version 4.22.5

// 渲染截图：启动构建产物，逐页切换并 capturePage 存 PNG 供目检。
// 运行：npm run build && npx electron tools/electron_shot.js
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

require('../apps/desktop/out/main/index.js')

const ROOT = path.join(__dirname, '..')
const SHOT = path.join(ROOT, 'tools', 'shots')
if (!fs.existsSync(SHOT)) fs.mkdirSync(SHOT, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function shot(win, name) {
  await sleep(400)
  const image = await win.webContents.capturePage()
  const file = path.join(SHOT, name + '.png')
  fs.writeFileSync(file, image.toPNG())
  console.log('shot', file, image.getSize().width + 'x' + image.getSize().height)
}

async function clickText(win, selector, text) {
  const ok = await win.webContents.executeJavaScript(`(() => {
    const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const node = nodes.find((n) => n.textContent.includes(${JSON.stringify(text)}));
    if (!node) return false;
    node.click();
    return true;
  })()`)
  await sleep(400)
  return ok
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) {
    console.error('no window')
    app.exit(2)
    return
  }
  win.setSize(1440, 900)
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1200)

  await shot(win, '01-home')

  await clickText(win, '.nav-item .ni-label', '视频处理')
  await shot(win, '02-download')
  await clickText(win, '.seg-item', '音画合并')
  await shot(win, '02-download-merge')
  await clickText(win, '.seg-item', '视频切片')
  await shot(win, '02-download-split')

  await clickText(win, '.nav-item .ni-label', '视频库')
  await shot(win, '03-library')

  await clickText(win, '.nav-item .ni-label', '实时字幕')
  await shot(win, '04-live')

  await clickText(win, '.nav-item .ni-label', '字幕处理')
  await shot(win, '05-subtitle-transcribe')
  await clickText(win, '.seg-item', '字幕翻译')
  await shot(win, '05-subtitle-translate')
  await clickText(win, '.seg-item', '字幕校准')
  await shot(win, '05-subtitle-calib')

  await clickText(win, '.nav-item .ni-label', '字幕编辑')
  await shot(win, '06-edit')

  await clickText(win, '.nav-item .ni-label', '流水线')
  await shot(win, '07-pipeline')

  await clickText(win, '.nav-item .ni-label', 'AI托管')
  await shot(win, '09-harness')

  await clickText(win, '.nav-item .ni-label', '自动化')
  await shot(win, '10-automation')

  await clickText(win, '.nav-item .ni-label', '设置')
  await sleep(900)
  await shot(win, '08-settings')
  await clickText(win, '#page-settings .stg-entry', '接口 A')
  await shot(win, '08-settings-ai')

  console.log('DONE')
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
