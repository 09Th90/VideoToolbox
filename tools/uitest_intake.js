// @version 4.22.5

// 首页带入核验：URL → 视频处理输入框；设置详情返回。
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
    const setValue = (el, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const input = document.querySelector('.hc-field');
    setValue(input, 'https://www.bilibili.com/video/BV1xx411c7mD');
    await sleep(120);
    document.querySelector('.hc-go').click();
    await sleep(600);
    const active = document.querySelector('.page.active')?.id;
    const urlValue = document.querySelector('#page-download .input')?.value;
    return { active, urlValue };
  })()`)
  console.log('INTAKE ' + JSON.stringify(result))
  app.exit(0)
})
app.on('window-all-closed', () => app.quit())
