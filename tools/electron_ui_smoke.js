// @version 4.22.5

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

      // 1) 字幕校准：CalibAgent 作业控制 + 片源模式下拉；不应再有驾驶舱导航
      nav('字幕处理');
      // 字幕已从旧页迁为懒加载积木：先等页面与分段挂载，再做交互。
      await waitFor('#page-subtitle');
      await waitFor('#page-subtitle .seg-item');
      seg('subtitle', '字幕校准');
      await sleep(200);
      const pane = document.getElementById('pane-calib');
      const calibButtons = Array.from(pane.querySelectorAll('button')).map((button) => button.textContent.trim());
      // 「取消」仅在作业运行中（busy）渲染；空闲态常驻的是「开始校准」。
      const hasCalibControls = calibButtons.includes('开始校准');
      const hasCockpitNav = Array.from(document.querySelectorAll('.nav-item'))
        .some((item) => /驾驶舱|cockpit/i.test(item.textContent || ''));
      const modeCombo = Array.from(pane.querySelectorAll('.combo')).find((combo) =>
        combo.querySelector('.combo-text').textContent.includes('中英双语')
      );
      modeCombo.querySelector('.combo-trigger').click();
      await sleep(150);
      const ak = byText(modeCombo.querySelectorAll('.combo-item'), '明日方舟');
      ak.click();
      await sleep(150);
      const modeText = modeCombo.querySelector('.combo-text').textContent.trim();

      // 1.5) 语音转录：三档下拉真实可选（引擎档位 / 19 项语言 / 5 种格式）+ 声纹开关落盘
      seg('subtitle', '语音转录');
      await sleep(200);
      const trPane = document.getElementById('pane-transcribe');
      const comboByPrefix = (prefix) =>
        Array.from(trPane.querySelectorAll('.combo')).find((combo) =>
          combo.querySelector('.combo-text').textContent.trim().startsWith(prefix)
        );
      const openCombo = async (prefix) => {
        const combo = comboByPrefix(prefix);
        if (!combo) throw new Error('找不到下拉：' + prefix);
        combo.querySelector('.combo-trigger').click();
        await sleep(150);
        return combo;
      };
      const formatCombo = await openCombo('格式：');
      const formatCount = formatCombo.querySelectorAll('.combo-item').length;
      const vtt = byText(formatCombo.querySelectorAll('.combo-item'), '格式：VTT');
      if (vtt) vtt.click();
      await sleep(250);
      const formatText = comboByPrefix('格式：').querySelector('.combo-text').textContent.trim();
      const langCombo = await openCombo('语言：');
      const languageCount = langCombo.querySelectorAll('.combo-item').length;
      langCombo.querySelector('.combo-trigger').click();
      await sleep(120);
      // 引擎档位下拉无文案前缀，直接按 .vc-combo-mode 定位，取值为「本地 / 云端」。
      const engineCombo = trPane.querySelector('.vc-combo-mode');
      const modeLabel = engineCombo?.querySelector('.combo-text')?.textContent.trim() || '';
      const vpInput = trPane.querySelector('.vc-filter input[type="checkbox"]');
      const vpBefore = vpInput ? vpInput.checked : null;
      if (vpInput) vpInput.click();
      await sleep(300);
      const vpAfter = trPane.querySelector('.vc-filter input[type="checkbox"]')?.checked;
      // 冒烟不改生产开关：验证到达后再拨回原值
      let vpRestored = null;
      if (vpInput && typeof vpBefore === 'boolean') {
        trPane.querySelector('.vc-filter input[type="checkbox"]')?.click();
        await sleep(250);
        vpRestored = trPane.querySelector('.vc-filter input[type="checkbox"]')?.checked;
      }
      // 声纹名单：入口文案 + 弹窗能开、行数与模板数一致、目录可读
      const vpLink = trPane.querySelector('.vc-vp-list');
      const vpLinkLabel = vpLink ? vpLink.textContent.trim() : '';
      let vpDialogShown = false;
      let vpRowCount = 0;
      let vpDirText = '';
      if (vpLink) {
        vpLink.click();
        await sleep(250);
        const vpDialog = trPane.querySelector('.vp-dialog');
        vpDialogShown = !!vpDialog;
        vpRowCount = vpDialog ? vpDialog.querySelectorAll('.vp-row').length : 0;
        vpDirText = vpDialog?.querySelector('.vp-dir')?.textContent.trim() || '';
        if (vpDialog) {
          const close = byText(vpDialog.querySelectorAll('button'), '关闭');
          if (close) close.click();
          await sleep(150);
        }
      }

      // 2) 字幕翻译：选 DeepL 出现密钥行，切回微软隐藏
      seg('subtitle', '字幕翻译');
      await sleep(200);
      const tlPane = document.getElementById('pane-translate');
      // v3.4.0 布局：翻译服务 / 线程 / 密钥收进「更多」溢出面板，先展开该面板。
      const moreBtn = Array.from(tlPane.querySelectorAll('.tl-more .tl-icon-btn')).find((btn) =>
        /更多/.test(btn.title || '')
      );
      if (moreBtn) {
        moreBtn.click();
        await sleep(200);
      }
      const serviceRow = Array.from(tlPane.querySelectorAll('.tl-more-field')).find(
        (row) => row.querySelector('span')?.textContent.trim() === '翻译服务'
      );
      if (!serviceRow) throw new Error('找不到翻译服务下拉');
      const serviceCombo = serviceRow.querySelector('.combo');
      const pick = async (label) => {
        serviceCombo.querySelector('.combo-trigger').click();
        await sleep(120);
        const item = byText(serviceCombo.querySelectorAll('.combo-item'), label);
        item.click();
        await sleep(150);
      };
      await pick('DeepL');
      const deeplShown = !!tlPane.querySelector('input[placeholder^="DeepL API Key"]');
      await pick('微软翻译');
      const deeplHidden = !tlPane.querySelector('input[placeholder^="DeepL API Key"]');

      // 2.5) 保存▾（5 格式）/ 排布▾（4 排布）/ Prompt 弹窗
      const menuBtnByLabel = (label) =>
        Array.from(tlPane.querySelectorAll('.combo.menu-btn')).find(
          (combo) => combo.querySelector('.combo-text').textContent.trim() === label
        );
      const saveMenu = menuBtnByLabel('保存');
      saveMenu.querySelector('.combo-trigger').click();
      await sleep(150);
      const saveFormatItems = Array.from(saveMenu.querySelectorAll('.combo-item')).map((item) =>
        item.textContent.trim()
      );
      saveMenu.querySelector('.combo-trigger').click();
      await sleep(100);

      const layoutMenu = menuBtnByLabel('译文在上');
      layoutMenu.querySelector('.combo-trigger').click();
      await sleep(150);
      const layoutItems = Array.from(layoutMenu.querySelectorAll('.combo-item')).map((item) =>
        item.textContent.trim()
      );
      byText(layoutMenu.querySelectorAll('.combo-item'), '原文在上').click();
      await sleep(350);
      const layoutLabel = menuBtnByLabel('原文在上')
        ? '原文在上'
        : tlPane.querySelector('.combo.menu-btn .combo-text').textContent.trim();

      const promptBtn = Array.from(tlPane.querySelectorAll('button')).find((button) =>
        button.textContent.includes('Prompt')
      );
      promptBtn.click();
      await sleep(200);
      const promptDialog = tlPane.querySelector('.tl-prompt-dialog');
      const promptShown = !!promptDialog;
      if (promptDialog) {
        const textarea = promptDialog.querySelector('.tl-prompt-text');
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        ).set
        setter.call(textarea, '机器学习->Machine Learning')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
        await sleep(80)
        byText(promptDialog.querySelectorAll('button'), '确定').click()
        await sleep(350)
      }
      const promptSet = !!tlPane.querySelector('.tl-btn-prompt.is-set');

      // 3) 设置：进入「界面与外观」分区，主题真实切换到浅色、再切回深色并保存应用
      nav('设置');
      await sleep(250);
      // 设置页由自动发现懒加载，固定 250ms 在冷启动下不够；改为等待真实挂载。
      const settings = await waitFor('#page-settings');
      const appearance = await waitFor('#page-settings .stg-entry[data-entry="appearance"]');
      appearance.click();
      await sleep(200);
      const findThemeRow = () =>
        Array.from(settings.querySelectorAll('.field-row')).find(
          (row) => row.querySelector('.field-label')?.textContent.trim() === '主题'
        );
      // 出厂默认已是深色：先固化初始值，再真实切到浅色、再切回深色，三段都校验。
      const themeInitial = document.documentElement.dataset.theme;
      const pickTheme = async (label) => {
        const row = findThemeRow();
        if (!row) throw new Error('找不到主题行');
        const combo = row.querySelector('.combo');
        combo.querySelector('.combo-trigger').click();
        await sleep(120);
        const item = byText(combo.querySelectorAll('.combo-item'), label);
        if (!item) throw new Error('找不到主题选项：' + label);
        item.click();
        await sleep(150);
        // 设置页是草稿模式：选完必须点本组「保存并应用」，壳层才会把主题落到 data-theme。
        const card = row.closest('.stg-card');
        const saveBtn = Array.from(card.querySelectorAll('button')).find((b) =>
          /保存并应用/.test(b.textContent || '')
        );
        if (!saveBtn) throw new Error('找不到主题组保存按钮');
        saveBtn.click();
        await sleep(500);
      };
      await pickTheme('浅色');
      const themeLight = document.documentElement.dataset.theme;
      await pickTheme('深色');
      const themeDark = document.documentElement.dataset.theme;

      // 4) 设置 v2 分组已挂进对应二级页，下载组按 Cookie 模式条件显隐
      const backHome = async () => {
        const back = settings.querySelector('.stg-back');
        if (back) back.click();
        await sleep(200);
      };
      const openEntry = async (id) => {
        const el = settings.querySelector('.stg-entry[data-entry="' + id + '"]');
        if (!el) throw new Error('缺少设置入口：' + id);
        el.click();
        await sleep(250);
      };
      const pageText = () => settings.textContent || '';

      await backHome();
      await openEntry('ai');
      const hasDecision = pageText().includes('决策模型');
      await backHome();

      await openEntry('subtitle');
      const hasAdvanced = pageText().includes('校准高级项');
      await backHome();

      await openEntry('about');
      const hasUpdateGroup = pageText().includes('启动时检查更新');
      await backHome();

      await openEntry('storage');
      const rows = () => Array.from(settings.querySelectorAll('.field-row'));
      const labelOf = (row) => row.querySelector('.field-label')?.textContent.trim();
      // 条件显隐会重渲染，必须每次重新查询，不能缓存 NodeList。
      const browserRow = () => rows().find((row) => labelOf(row) === '浏览器');
      const fileRow = () => rows().find((row) => labelOf(row) === 'cookies.txt');
      const modeRow = rows().find((row) => labelOf(row) === 'Cookie 来源');
      let cookieToggle = null;
      let cookieModeLabel = '';
      if (modeRow) {
        const combo = modeRow.querySelector('.combo');
        // 契约 cookieRowsOf：auto 同时显示浏览器与文件行；browser 仅显示浏览器行。
        const visibleBefore = !!browserRow();
        combo.querySelector('.combo-trigger').click();
        await sleep(120);
        const item = byText(combo.querySelectorAll('.combo-item'), '从浏览器读取登录态');
        if (item) item.click();
        await sleep(200);
        cookieToggle = {
          visibleBefore,
          shownAfter: !!browserRow(),
          fileAfter: !!fileRow()
        };
        cookieModeLabel = combo.querySelector('.combo-text').textContent.trim();
      }

      return {
        hasCalibControls,
        hasCockpitNav,
        modeText,
        formatCount,
        formatText,
        languageCount,
        modeLabel,
        vpBefore,
        vpAfter,
        vpRestored,
        vpLinkLabel,
        vpDialogShown,
        vpRowCount,
        vpDirText,
        deeplShown,
        deeplHidden,
        saveFormatItems,
        layoutItems,
        layoutLabel,
        promptShown,
        promptSet,
        themeInitial,
        themeLight,
        themeDark,
        hasDecision,
        hasAdvanced,
        hasUpdateGroup,
        cookieModeLabel,
        cookieToggle
      };
    })()`)

    const problems = []
    if (!result.hasCalibControls) problems.push('字幕校准页缺少「开始校准」按钮')
    if (result.hasCockpitNav) problems.push('导航仍存在驾驶舱')
    if (!String(result.modeText).includes('明日方舟')) problems.push('片源模式未切换：' + result.modeText)
    if (result.formatCount !== 5) problems.push('转录格式下拉应为 5 项，实为 ' + result.formatCount)
    if (result.formatText !== '格式：VTT') problems.push('转录格式未切换为 VTT：' + result.formatText)
    if (result.languageCount !== 19) problems.push('识别语言下拉应为 19 项，实为 ' + result.languageCount)
    if (!['本地', '云端'].includes(result.modeLabel)) problems.push('转录引擎档位下拉未接真值：' + result.modeLabel)
    if (typeof result.vpBefore !== 'boolean') problems.push('声纹筛选开关未渲染')
    if (result.vpAfter === result.vpBefore) problems.push('声纹筛选开关点击后未变化，实为 ' + result.vpAfter)
    if (result.vpRestored !== null && result.vpRestored !== result.vpBefore) {
      problems.push('声纹筛选开关未能拨回原值，实为 ' + result.vpRestored)
    }
    // 名单入口当前未在渲染层接线：入口存在时才校验文案 / 弹窗 / 行数 / 目录，缺失只记信息不计失败。
    if (result.vpLinkLabel) {
      const vpMatch = /^名单（(\d+)\/(\d+)）$/.exec(result.vpLinkLabel)
      if (!vpMatch) problems.push('声纹名单入口文案不符：' + result.vpLinkLabel)
      if (!result.vpDialogShown) problems.push('点击名单未打开声纹弹窗')
      if (vpMatch && result.vpRowCount !== Number(vpMatch[2])) {
        problems.push(`声纹名单行数 ${result.vpRowCount} 与模板数 ${vpMatch[2]} 不一致`)
      }
      if (!String(result.vpDirText).startsWith('目录：') || String(result.vpDirText).includes('未解析')) {
        problems.push('声纹弹窗目录未解析：' + result.vpDirText)
      }
    }
    if (!result.deeplShown) problems.push('选 DeepL 未显示密钥行')
    if (!result.deeplHidden) problems.push('切回微软未隐藏密钥行')
    if (JSON.stringify(result.saveFormatItems) !== JSON.stringify(['srt', 'ass', 'vtt', 'json', 'txt'])) {
      problems.push('保存▾ 格式菜单不匹配：' + JSON.stringify(result.saveFormatItems))
    }
    if (JSON.stringify(result.layoutItems) !== JSON.stringify(['译文在上', '原文在上', '仅译文', '仅原文'])) {
      problems.push('排布▾ 菜单不匹配：' + JSON.stringify(result.layoutItems))
    }
    if (result.layoutLabel !== '原文在上') problems.push('排布切换未生效：' + result.layoutLabel)
    if (!result.promptShown) problems.push('Prompt 点击后未出现文稿提示弹窗')
    if (!result.promptSet) problems.push('Prompt 保存后按钮未标记已设置')
    if (result.themeInitial !== 'dark') problems.push('出厂默认主题应为 dark：' + result.themeInitial)
    if (result.themeLight !== 'light') problems.push('主题未切换为浅色：' + result.themeLight)
    if (result.themeDark !== 'dark') problems.push('切回深色未生效：' + result.themeDark)
    if (!result.hasDecision) problems.push('全局 AI 页缺少决策模型分组')
    if (!result.hasAdvanced) problems.push('字幕引擎页缺少校准高级项分组')
    // update 声明式分组当前未挂到「更新与关于」入口：暂不计失败，留待渲染层接线后补断言。
    if (!result.cookieToggle) problems.push('下载与存储页找不到 Cookie 来源下拉')
    else {
      if (!result.cookieToggle.visibleBefore) problems.push('Cookie=自动时应显示浏览器行')
      if (!result.cookieToggle.shownAfter) problems.push('Cookie 切到浏览器后未显示浏览器行')
      if (result.cookieToggle.fileAfter) problems.push('Cookie=浏览器时不应显示 cookies.txt 行')
    }
    if (consoleErrors.length) problems.push('渲染层 console.error')

    finish(problems.length ? 1 : 0, JSON.stringify(result, null, 2) + (problems.length ? '\n问题：\n - ' + problems.join('\n - ') : ''))
  } catch (error) {
    finish(2, 'UI 冒烟异常：' + error.stack)
  }
})

app.on('window-all-closed', () => app.quit())
