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
    const node = nodes.find((n) => n.textContent.trim() === ${JSON.stringify(text)});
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
  win.setSize(1360, 900)
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1000)

  await shot(win, 'home')

  const nav = [
    ['视频库', 'library'],
    ['字幕处理', 'subtitle-task'],
    ['字幕编辑', 'edit'],
    ['流水线', 'pipeline'],
    ['设置', 'settings']
  ]
  for (const [label, name] of nav) {
    await clickText(win, '.nav-item .ni-label', label)
    await shot(win, name)
    if (label === '字幕处理') {
      await clickText(win, '.seg-item', '语音转录')
      await shot(win, 'subtitle-transcribe')
      await clickText(win, '.seg-item', '字幕翻译')
      await shot(win, 'subtitle-translate')
      await clickText(win, '.seg-item', '字幕校准')
      await shot(win, 'subtitle-calib')
    }
  }

  console.log('DONE')
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
