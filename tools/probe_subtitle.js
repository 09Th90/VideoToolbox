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
  const out = await win.webContents.executeJavaScript(`(() => {
    const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b=e.getBoundingClientRect(); return [Math.round(b.x),Math.round(b.y),Math.round(b.width),Math.round(b.height)]; };
    const cr = (s) => { const e = document.querySelector(s); if (!e) return null; const cs=getComputedStyle(e); return {rect:r(s), pad:cs.padding, margin:cs.margin, gap:cs.gap, display:cs.display}; };
    document.querySelectorAll('.nav-item').find(n=>n.querySelector('.ni-label')?.textContent.trim()==='字幕处理')?.click();
    return new Promise(res=>setTimeout(()=>res({
      page: cr('#page-subtitle'), segtop: cr('#page-subtitle .seg-top'), seg: cr('#page-subtitle .segmented'),
      scroll: cr('#page-subtitle .tab-scroll'), stack: cr('#page-subtitle .tab-stack'), vc: cr('.vc-page'), cmd: cr('.vc-cmdbar'),
      btn: cr('.vc-cmdbar .btn'), drop: cr('.vc-dropzone'), note: cr('.vc-note'), voice: cr('.vc-voice'), status: cr('.statusbar')
    }), 500));
  })()`)
  console.log(JSON.stringify(out))
  app.exit(0)
})
