// @version 4.22.5

// Round10 审计：按 1360×900 / DPR1 逐页截图 + 采关键几何，输出 docs/round10/{shots,geometry.json}
// 运行：npx electron tools/round10/audit.js
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

app.commandLine.appendSwitch('force-device-scale-factor', '1')
require('../../apps/desktop/out/main/index.js')

const ROOT = path.join(__dirname, '..', '..')
const OUT = path.join(ROOT, 'docs', 'round10')
const SHOTS = path.join(OUT, 'shots')
fs.mkdirSync(SHOTS, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const PAGES = [
  ['home', '首页'],
  ['download', '视频处理'],
  ['library', '视频库'],
  ['live', '实时字幕'],
  ['subtitle-transcribe', '字幕处理'],
  ['edit', '字幕编辑'],
  ['pipeline', '流水线'],
  ['harness', 'AI托管'],
  ['automation', '自动化'],
  ['settings', '设置']
]

const SETTINGS_ENTRIES = ['ai', 'asr', 'subtitle', 'storage', 'appearance', 'about']

const GEO_JS = `(() => {
  const pick = (sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return {
      x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1),
      fontSize: s.fontSize, fontWeight: s.fontWeight, radius: s.borderRadius,
      color: s.color, background: s.backgroundColor
    }
  }
  const root = getComputedStyle(document.documentElement)
  return {
    dpr: window.devicePixelRatio,
    viewport: [window.innerWidth, window.innerHeight],
    tokens: {
      navW: root.getPropertyValue('--nav-w').trim(),
      titlebarH: root.getPropertyValue('--titlebar-h').trim(),
      statusbarH: root.getPropertyValue('--statusbar-h').trim(),
      ctlH: root.getPropertyValue('--ctl-h').trim(),
      accent: root.getPropertyValue('--accent').trim()
    },
    frame: pick('.app-frame'),
    top: pick('.shell-top'),
    nav: pick('.nav'),
    navItem: pick('.nav-item'),
    content: pick('.content-host'),
    page: pick('section.page.active'),
    statusbar: pick('.statusbar'),
    card: pick('.card'),
    button: pick('.btn')
  }
})()`

const clickText = async (win, selector, text) => {
  const ok = await win.webContents.executeJavaScript(`(() => {
    const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const node = nodes.find((n) => n.textContent.includes(${JSON.stringify(text)}));
    if (!node) return false;
    node.click();
    return true;
  })()`)
  await sleep(450)
  return ok
}

const shot = async (win, name) => {
  await sleep(350)
  const img = await win.webContents.capturePage()
  const file = path.join(SHOTS, name + '.png')
  fs.writeFileSync(file, img.toPNG())
  return { name, size: img.getSize() }
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 80 && !win; i++) {
    win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html')) || null
    if (!win) await sleep(100)
  }
  if (!win) {
    console.error('no window')
    app.exit(2)
    return
  }
  win.setSize(1360, 900)
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((r) => win.webContents.once('did-finish-load', r))
  }
  await sleep(1500)

  const result = { capturedAt: new Date().toISOString(), pages: {} }

  for (const [slug, label] of PAGES) {
    if (slug !== 'home') await clickText(win, '.nav-item .ni-label', label)
    if (slug === 'settings') await sleep(600)
    const image = await shot(win, slug)
    const geo = await win.webContents.executeJavaScript(GEO_JS)
    result.pages[slug] = { image: image.size, geo }
    console.log('page', slug, image.size.width + 'x' + image.size.height)
  }

  for (const entry of SETTINGS_ENTRIES) {
    const ok = await win.webContents.executeJavaScript(`(() => {
      const node = document.querySelector('#page-settings .stg-entry[data-entry="${entry}"]');
      if (!node) return false;
      node.click();
      return true;
    })()`)
    if (!ok) {
      result.pages['settings-' + entry] = { error: 'entry-not-found' }
      continue
    }
    await sleep(700)
    const image = await shot(win, 'settings-' + entry)
    const geo = await win.webContents.executeJavaScript(GEO_JS)
    result.pages['settings-' + entry] = { image: image.size, geo }
    console.log('page settings-' + entry, image.size.width + 'x' + image.size.height)
    await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('#page-settings .stg-back'); if (b) b.click(); })()`)
    await sleep(400)
  }

  fs.writeFileSync(path.join(OUT, 'geometry.json'), JSON.stringify(result, null, 2), 'utf8')
  console.log('DONE')
  app.exit(0)
})

app.on('window-all-closed', () => app.quit())
