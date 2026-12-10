// @version 4.22.5

// 交互核对：设置六入口 → 详情 → 返回；首页快捷入口；导航顺序与尺寸。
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
    const navOrder = Array.from(document.querySelectorAll('.nav-item .ni-label')).map((n) => n.textContent.trim());
    const sepCount = document.querySelectorAll('.nav-sep').length;
    const homeShot = {};
    const q = (sel) => document.querySelector(sel);
    homeShot.hero = q('.hc-hero')?.textContent;
    homeShot.placeholder = q('.hc-field')?.getAttribute('placeholder');
    homeShot.badge = q('.home-badge')?.textContent;
    homeShot.caption = q('.page-caption')?.textContent;
    homeShot.quick = Array.from(document.querySelectorAll('.hq-btn')).map((n) => n.textContent.trim());

    nav('设置');
    await sleep(400);
    const entries = Array.from(document.querySelectorAll('.stg-entry')).map((n) => n.querySelector('.stg-entry-title')?.textContent);
    document.querySelector('.stg-entry[data-entry="appearance"]').click();
    await sleep(300);
    const detailTitle = q('.stg-detail-head .page-title')?.textContent;
    const backVisible = !!q('.stg-back');
    const themeRow = Array.from(document.querySelectorAll('.field-row')).find(
      (row) => row.querySelector('.field-label')?.textContent.trim() === '主题'
    );
    const themeRect = themeRow ? (() => { const r = themeRow.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })() : null;
    const labelW = themeRow ? Math.round(themeRow.querySelector('.field-label').getBoundingClientRect().width) : null;
    const ctlH = themeRow ? Math.round(themeRow.querySelector('.combo-trigger').getBoundingClientRect().height) : null;
    q('.stg-back')?.click();
    await sleep(250);
    const backToHome = !!q('.stg-entry-grid');

    nav('视频处理');
    await sleep(400);
    const tableRect = (() => { const r = q('.dl-task-table').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })();
    const taskTitleFont = getComputedStyle(q('#page-download .card-title')).fontSize;
    const btnH = Math.round(q('#page-download .btn').getBoundingClientRect().height);
    const inputH = Math.round(q('#page-download .input').getBoundingClientRect().height);

    return { navOrder, sepCount, homeShot, entries, detailTitle, backVisible, themeRect, labelW, ctlH, backToHome, tableRect, taskTitleFont, btnH, inputH };
  })()`)
  console.log('CHECK ' + JSON.stringify(result))
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
