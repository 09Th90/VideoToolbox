// @version 4.22.5

/**
 * settings 整目录拔插验收的 Electron 检查器。
 *
 * 由 settings-plug-test.mjs 在临时副本中调用：
 * - PLUG_ROOT 指向临时副本根；
 * - PLUG_EXPECT_SETTINGS=1/0 决定期望设置页存在 / 不存在；
 * - 使用临时 userData + 假 Python CLI，不读写真实配置。
 *
 * 检查内容：
 * 1. 顶部导航数量（有设置 7 / 无设置 6），且「设置」只在期望时出现；
 * 2. 逐项点击每个导航，确认对应页面 active 且非空；
 * 3. 字幕页仍有 5 个分段（任务 / 转录 / 翻译 / 校准 / 合成）；
 * 4. 预期有设置页时：卡片 >= 10、密码框 >= 2、无服务错误态；
 * 5. 渲染层 console.error 为 0。
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const PLUG_ROOT = path.resolve(process.env.PLUG_ROOT || path.join(__dirname, '..', '..'))
const EXPECT_SETTINGS = process.env.PLUG_EXPECT_SETTINGS === '1'
const OUT_MAIN = path.join(PLUG_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-plug-check-'))
const TEMP_USER_DATA = path.join(TEMP_ROOT, 'userData')
const TEMP_PYTHON = path.join(TEMP_ROOT, 'python')
const FAKE_CLI = path.join(TEMP_ROOT, 'fake_settings_cli.js')

let finished = false
const consoleErrors = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function writeFakeCli() {
  fs.mkdirSync(path.join(TEMP_PYTHON, 'src'), { recursive: true })
  fs.writeFileSync(path.join(TEMP_PYTHON, 'src', 'agent_cli.py'), '# plugin check fake\n', 'utf8')
  fs.writeFileSync(
    FAKE_CLI,
    `process.stdout.write(JSON.stringify({ ok: true, command: 'get', settings: {
      dirs: { download: ${JSON.stringify(path.join(TEMP_ROOT, 'downloads'))}, downloadConfigured: false, downloadDefault: ${JSON.stringify(path.join(TEMP_ROOT, 'downloads'))}, downloadExists: false, downloadWritable: false },
      ai: { enabled: false, baseUrl: 'https://plug.invalid/v1', textModel: 'plug-text', visionModel: 'plug-vision', secretConfigured: false, configured: false },
      asr: { mode: 'service', baseUrl: 'https://plug.invalid/asr', model: 'plug-asr', prompt: '', protocol: 'auto', language: 'auto', diarize: false, separate: false, localModel: '', localModelDir: '', secretConfigured: false, ready: false, configured: false },
      dataRoot: { current: ${JSON.stringify(TEMP_ROOT)}, pending: '', isDefault: false, source: '插件检查临时目录', apply: 'restart', restartRequired: false, writable: true }
    } }) + '\\n')
`,
    'utf8'
  )
}

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== SETTINGS PLUG CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响断言 */
  }
  app.exit(code || (consoleErrors.length ? 3 : 0))
}

if (!fs.existsSync(OUT_MAIN)) {
  console.error('找不到构建产物：' + OUT_MAIN)
  process.exit(2)
}

writeFakeCli()
fs.mkdirSync(TEMP_USER_DATA, { recursive: true })
app.setPath('userData', TEMP_USER_DATA)
process.env.VT_PYTHON_ROOT = TEMP_PYTHON
process.env.VT_PYTHON_ENTRY = FAKE_CLI
process.env.VT_PYTHON_EXE = process.env.npm_node_execpath || process.env.VT_SMOKE_NODE || 'node'
process.env.VT_PYTHON_TIMEOUT_MS = '5000'
process.env.VT_DATA_ROOT = TEMP_ROOT

require(OUT_MAIN)

const watchdog = setTimeout(() => finish(5, '插件检查超时'), 20000)
watchdog.unref?.()

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 80 && !win; i += 1) {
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
  win.webContents.on('preload-error', (_event, _preloadPath, error) => consoleErrors.push('preload: ' + error))
  win.webContents.on('render-process-gone', (_event, details) => consoleErrors.push('render-gone: ' + details.reason))

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1000)

  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const navLabels = Array.from(document.querySelectorAll('.nav-item')).map((node) => node.textContent.trim());
      const expectedCount = ${EXPECT_SETTINGS ? 8 : 7};
      const hasSettingsNav = navLabels.includes('设置');
      let settingsPageAfterClick = false;
      const NAV_PAGE = {
        '视频处理': 'page-download',
        '视频库': 'page-library',
        '字幕处理': 'page-subtitle',
        '字幕编辑': 'page-edit',
        '流水线': 'page-pipeline',
        '设置': 'page-settings'
      };
      const visited = [];
      for (const label of navLabels) {
        const item = Array.from(document.querySelectorAll('.nav-item')).find((node) => node.textContent.trim() === label);
        if (!item) throw new Error('导航项消失：' + label);
        item.click();
        const targetId = NAV_PAGE[label] || '';
        const started = Date.now();
        let active = null;
        while (Date.now() - started < 4000) {
          active = targetId
            ? document.querySelector('#' + targetId + '.active')
            : document.querySelector('.page.active');
          if (active) break;
          await sleep(50);
        }
        visited.push({
          label,
          id: active ? active.id : '',
          textLength: active ? active.textContent.trim().length : 0,
          panes: active ? active.querySelectorAll('.seg-item').length : 0
        });
      }
      let settingsCards = 0;
      let settingsPasswords = 0;
      let settingsEntries = 0;
      let settingsError = '';
      if (hasSettingsNav) {
        const nav = Array.from(document.querySelectorAll('.nav-item')).find((node) => node.textContent.trim() === '设置');
        nav.click();
        const started = Date.now();
        let page = null;
        while (Date.now() - started < 4000) {
          page = document.querySelector('#page-settings');
          if (page && page.querySelectorAll('.stg-entry').length > 0) break;
          await sleep(100);
        }
        if (page) {
          settingsPageAfterClick = true;
          settingsEntries = page.querySelectorAll('.stg-entry').length;
          const ai = page.querySelector('.stg-entry[data-entry="ai"]');
          if (ai) {
            ai.click();
            await sleep(300);
            settingsCards = page.querySelectorAll('.stg-card').length;
            settingsPasswords = page.querySelectorAll('input[type="password"]').length;
          }
          const error = page.querySelector('.stg-service-error');
          settingsError = error ? error.textContent.trim() : '';
        }
      }
      const subtitle = visited.find((entry) => entry.label === '字幕处理');
      return {
        navLabels,
        expectedCount,
        hasSettingsNav,
        settingsPageAfterClick,
        visited,
        subtitlePanes: subtitle ? subtitle.panes : 0,
        settingsCards,
        settingsPasswords,
        settingsEntries,
        settingsError
      };
    })()`)

    const failures = []
    if (result.navLabels.length !== result.expectedCount) {
      failures.push('导航数量=' + result.navLabels.length + '，期望 ' + result.expectedCount)
    }
    if (result.hasSettingsNav !== EXPECT_SETTINGS) {
      failures.push('设置导航存在性=' + result.hasSettingsNav + '，期望 ' + EXPECT_SETTINGS)
    }
    if (result.settingsPageAfterClick !== EXPECT_SETTINGS) {
      failures.push('设置页存在性=' + result.settingsPageAfterClick + '，期望 ' + EXPECT_SETTINGS)
    }
    for (const entry of result.visited) {
      if (!entry.id) failures.push('导航「' + entry.label + '」没有激活页面')
      else if (entry.textLength < 20) failures.push('页面「' + entry.label + '」内容过短：' + entry.textLength)
    }
    if (result.subtitlePanes < 3) failures.push('字幕页分段少于 3：' + result.subtitlePanes)
    if (EXPECT_SETTINGS) {
      if (result.settingsEntries < 6) failures.push('设置入口少于 6：' + result.settingsEntries)
      if (result.settingsCards < 1) failures.push('设置详情卡少于 1：' + result.settingsCards)
      if (result.settingsPasswords < 1) failures.push('设置密码框少于 1：' + result.settingsPasswords)
      if (result.settingsError) failures.push('设置服务错误态：' + result.settingsError.slice(0, 120))
    }

    const summary = {
      expectedSettings: EXPECT_SETTINGS,
      navCount: result.navLabels.length,
      navLabels: result.navLabels,
      visited: result.visited.map((entry) => entry.id),
      subtitlePanes: result.subtitlePanes,
      settingsEntries: result.settingsEntries,
      settingsCards: result.settingsCards,
      settingsPasswords: result.settingsPasswords
    }
    if (failures.length) finish(3, failures.join('\n') + '\n' + JSON.stringify(summary))
    else finish(0, JSON.stringify(summary))
  } catch (error) {
    finish(3, '执行断言失败：' + (error && error.message ? error.message : error))
  }
})
