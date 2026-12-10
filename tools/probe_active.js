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
  win.setSize(1440, 900)
  await sleep(1200)
  const out = await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const item = Array.from(document.querySelectorAll('.nav-item')).find((n) => n.querySelector('.ni-label')?.textContent.trim() === '字幕处理');
    item?.click();
    await sleep(500);
    const actives = Array.from(document.querySelectorAll('.page.active')).map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.id, cls: el.className, rect: [r.left, r.top, r.width, r.height] };
    });
    const el = document.querySelector('.page.active');
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 6, y = r.top + r.height / 6;
    const hit = document.elementFromPoint(x, y);
    return { actives, x, y, hit: hit ? hit.className : null, hitTag: hit ? hit.tagName : null };
  })()`)
  console.log('PROBE ' + JSON.stringify(out))
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
