// @version 4.22.5

// 逐页布局体检：滚动溢出、关键区块 rect、设置入口网格。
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

  const result = await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const nav = (label) => {
      const item = Array.from(document.querySelectorAll('.nav-item')).find(
        (n) => n.querySelector('.ni-label')?.textContent.trim() === label
      );
      item?.click();
    };
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    };
    const overflow = () => Array.from(document.querySelectorAll('.page.active *'))
      .filter((el) => el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX === 'visible')
      .slice(0, 8)
      .map((el) => el.className + ' ' + el.scrollWidth + '>' + el.clientWidth);
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      return { rect: rect(el), font: s.fontSize + '/' + s.fontWeight, bg: s.backgroundColor, radius: s.borderRadius };
    };
    const out = {};
    for (const [label, key] of [['首页','home'],['视频处理','download'],['视频库','library'],['实时字幕','live'],['字幕处理','subtitle'],['字幕编辑','edit'],['流水线','pipeline'],['设置','settings']]) {
      nav(label);
      await sleep(450);
      out[key] = {
        page: pick('.page.active'),
        head: pick('#page-' + key + ' .page-head, #page-' + key + ' .stg-detail-head, #page-' + key + ' .home-head'),
        stack: pick('#page-' + key + ' .page-stack, #page-' + key + ' .tab-stack, #page-' + key + ' .pp-stack, #page-' + key + ' .lv-stack, #page-' + key + ' .lb-stack, #page-' + key + ' .home-stack'),
        cards: Array.from(document.querySelectorAll('#page-' + key + ' .card')).slice(0, 4).map((el) => ({ cls: el.className, rect: rect(el) })),
        overflow: overflow()
      };
      if (key === 'settings') {
        const grid = document.querySelector('.stg-entry-grid');
        out[key].entries = grid ? Array.from(grid.children).map((el) => ({ text: el.querySelector('.stg-entry-title')?.textContent, rect: rect(el) })) : [];
        out[key].grid = grid ? rect(grid) : null;
      }
      if (key === 'download' || key === 'subtitle') {
        out[key].seg = pick('#page-' + key + ' .segmented');
        out[key].segItems = Array.from(document.querySelectorAll('#page-' + key + ' .seg-item')).map((el) => ({ text: el.textContent.trim(), rect: rect(el) }));
      }
      if (key === 'home') {
        out[key].create = pick('.home-create');
        out[key].route = pick('.home-route');
        out[key].quick = pick('.home-quick');
      }
    }
    return out;
  })()`)
  console.log('INSPECT ' + JSON.stringify(result))
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
