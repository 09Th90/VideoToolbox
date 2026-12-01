// React UI 交互冒烟：真实点击导航 / 分段 / 开关 / 下拉，验证状态联动。
// 运行：npm run build && npx electron tools/electron_ui_smoke.js
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// 隔离真实用户配置：主题保存只落临时 userData，设置页只读临时数据根。
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ui-smoke-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
// Round9 KB 事故兜底：阻断 calib_core 自动同步/重放回写，同步目录与 KB 全部指临时根。
// kb-sync-isolation.patch 已落地：W4 GitHub 整文件合并改随 DATA_ROOT，并受
// VT_KB_READONLY/VT_NO_CALIB_SYNC/VT_NO_SYNC 同一门禁，本脚本 env 可完整隔离。
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

require('../apps/desktop/out/main/index.js')

const consoleErrors = []
let finished = false
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== UI SMOKE ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 临时目录清理失败不影响断言 */
  }
  app.exit(code || (consoleErrors.length ? 3 : 0))
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) {
    finish(2, '主进程未创建窗口')
    return
  }

  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3) consoleErrors.push(message)
  })
  win.webContents.on('preload-error', (_event, _path, error) => consoleErrors.push('preload: ' + error))
  win.webContents.on('render-process-gone', (_event, details) => consoleErrors.push('render-gone: ' + details.reason))

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1000)

  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const byText = (nodes, text) => Array.from(nodes).find((n) => n.textContent.trim() === text);
      const waitFor = async (selector, timeout = 3000) => {
        const started = Date.now();
        while (Date.now() - started < timeout) {
          const el = document.querySelector(selector);
          if (el) return el;
          await sleep(50);
        }
        throw new Error('等待元素超时：' + selector);
      };
      const nav = (label) => {
        const item = byText(document.querySelectorAll('.nav-item'), label);
        if (!item) throw new Error('找不到导航：' + label);
        item.click();
      };
      const seg = (pane, label) => {
        const item = byText(document.querySelectorAll('#page-subtitle .seg-item'), label);
        if (!item) throw new Error('找不到分段：' + label);
        item.click();
      };

      // 1) 字幕校准：AI 开关联动提示 + 片源模式下拉
      nav('字幕处理');
      // 字幕已从旧页迁为懒加载积木：先等页面与分段挂载，再做交互。
      await waitFor('#page-subtitle');
      await waitFor('#page-subtitle .seg-item');
      seg('subtitle', '字幕校准');
      await sleep(200);
      const pane = document.getElementById('pane-calib');
      const aiRow = Array.from(pane.querySelectorAll('.hrow')).find((row) => row.textContent.includes('AI 校准'));
      aiRow.querySelector('.switch').click();
      await sleep(150);
      const aiNoteShown = !!pane.querySelector('#calibAiNote');

      const modeCombo = Array.from(pane.querySelectorAll('.combo')).find((combo) =>
        combo.querySelector('.combo-text').textContent.includes('中英双语')
      );
      modeCombo.querySelector('.combo-trigger').click();
      await sleep(150);
      const ak = byText(modeCombo.querySelectorAll('.combo-item'), '明日方舟（--ak）');
      ak.click();
      await sleep(150);
      const modeText = modeCombo.querySelector('.combo-text').textContent.trim();

      // 2) 字幕翻译：选 DeepL 出现密钥行，切回微软隐藏
      seg('subtitle', '字幕翻译');
      await sleep(200);
      const tlPane = document.getElementById('pane-translate');
      const serviceRow = Array.from(tlPane.querySelectorAll('.field-row')).find(
        (row) => row.querySelector('.field-label')?.textContent.trim() === '翻译服务'
      );
      const serviceCombo = serviceRow.querySelector('.combo');
      const pick = async (label) => {
        serviceCombo.querySelector('.combo-trigger').click();
        await sleep(120);
        const item = byText(serviceCombo.querySelectorAll('.combo-item'), label);
        item.click();
        await sleep(150);
      };
      await pick('DeepL');
      const deeplShown = !!tlPane.querySelector('input[placeholder="DeepL API Key"]');
      await pick('微软翻译');
      const deeplHidden = !tlPane.querySelector('input[placeholder="DeepL API Key"]');

      // 3) 设置：主题切换为浅色即时生效
      nav('设置');
      await sleep(250);
      // 设置页由自动发现懒加载，固定 250ms 在冷启动下不够；改为等待真实挂载。
      const settings = await waitFor('#page-settings');
      const themeRow = Array.from(settings.querySelectorAll('.field-row')).find(
        (row) => row.querySelector('.field-label')?.textContent.trim() === '主题'
      );
      const themeCombo = themeRow.querySelector('.combo');
      themeCombo.querySelector('.combo-trigger').click();
      await sleep(120);
      byText(themeCombo.querySelectorAll('.combo-item'), '浅色').click();
      await sleep(300);
      const theme = document.documentElement.dataset.theme;

      return { aiNoteShown, modeText, deeplShown, deeplHidden, theme };
    })()`)

    const problems = []
    if (!result.aiNoteShown) problems.push('AI 开关未显示复校说明')
    if (!String(result.modeText).includes('明日方舟')) problems.push('片源模式未切换：' + result.modeText)
    if (!result.deeplShown) problems.push('选 DeepL 未显示密钥行')
    if (!result.deeplHidden) problems.push('切回微软未隐藏密钥行')
    if (result.theme !== 'light') problems.push('主题未切换为浅色：' + result.theme)
    if (consoleErrors.length) problems.push('渲染层 console.error')

    finish(problems.length ? 1 : 0, JSON.stringify(result, null, 2) + (problems.length ? '\n问题：\n - ' + problems.join('\n - ') : ''))
  } catch (error) {
    finish(2, 'UI 冒烟异常：' + error.stack)
  }
})

app.on('window-all-closed', () => app.quit())
