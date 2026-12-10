// @version 4.22.5

// 临时布局核验：输出关键元素 rect 与计算样式，便于与原版 Qt 尺寸对照。
const { app, BrowserWindow } = require('electron')

require('../apps/desktop/out/main/index.js')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) {
    app.exit(2)
    return
  }
  win.setSize(1440, 900)
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1200)

  const data = await win.webContents.executeJavaScript(`(() => {
    const info = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return {
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        font: s.fontSize + '/' + s.lineHeight + ' ' + s.fontWeight,
        color: s.color,
        bg: s.backgroundColor,
        border: s.borderTopWidth + ' ' + s.borderTopColor,
        radius: s.borderRadius,
        padding: s.padding,
        gap: s.gap
      };
    };
    return {
      viewport: [innerWidth, innerHeight, devicePixelRatio],
      frame: info('.app-frame'),
      top: info('.shell-top'),
      topLeft: info('.top-left'),
      topbar: info('.shell-topbar'),
      crumb: info('.shell-crumb'),
      nav: info('.nav'),
      navItem: info('.nav-item'),
      navActive: info('.nav-item.active'),
      status: info('.statusbar'),
      pageHead: info('#page-home .page-head'),
      pageTitle: info('#page-home .page-title'),
      caption: info('#page-home .page-caption'),
      create: info('.home-create'),
      route: info('.home-route'),
      quick: info('.home-quick'),
      hero: info('.hc-hero'),
      input: info('.hc-input'),
      entry: info('.stg-entry')
    };
  })()`)
  console.log(JSON.stringify(data, null, 2))
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
