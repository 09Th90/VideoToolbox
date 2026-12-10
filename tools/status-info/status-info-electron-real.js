// @version 4.22.5

/**
 * 第三轮集成：首页 → preload → IPC → status 服务 → 真实 Python 的完整只读链路。
 *
 * 与 home-electron-check 的区别：不注入 fake CLI，使用真实 Python 工程；
 * 只停留在首页，不进入设置页，因此只会触发 status:get（不 ping、不写配置）。
 *
 * 运行：npm run build && npx electron tools/status-info/status-info-electron-real.js
 */
const { app, BrowserWindow } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = process.env.VT_PYTHON_ROOT || path.resolve(ROOT, 'engine')
const AI_CONFIG = path.join(PYTHON_ROOT, 'data', 'ai_config.json')
const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'fixture_bi.srt')
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-status-real-'))

function hash(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return 'missing'
  }
}

const beforeConfig = hash(AI_CONFIG)
const beforeFixture = hash(FIXTURE)

app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_TIMEOUT_MS = '30000'

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const consoleErrors = []
let finished = false

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== STATUS REAL ELECTRON ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) {
    console.log('渲染层 console 错误 ' + consoleErrors.length + ' 条：')
    consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  }
  console.log('ai_config before=' + beforeConfig)
  console.log('ai_config after =' + hash(AI_CONFIG))
  console.log('fixture   before=' + beforeFixture)
  console.log('fixture   after =' + hash(FIXTURE))
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 临时目录清理失败不影响断言 */
  }
  app.exit(code || (consoleErrors.length ? 3 : 0))
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForWindow() {
  for (let i = 0; i < 80; i += 1) {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) return win
    await sleep(100)
  }
  return null
}

async function waitForLoad(win) {
  if (win.webContents.isLoadingMainFrame()) return
  await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
}

app.whenReady().then(async () => {
  const win = await waitForWindow()
  if (!win) {
    finish(2, '主进程未创建窗口')
    return
  }

  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3) consoleErrors.push(message)
  })
  win.webContents.on('preload-error', (_event, _preloadPath, error) => consoleErrors.push('preload: ' + error))
  win.webContents.on('render-process-gone', (_event, details) => consoleErrors.push('render-gone: ' + details.reason))

  try {
    await waitForLoad(win)
    await sleep(800)

    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const waitFor = async (check, timeout = 15000) => {
        const started = Date.now();
        while (Date.now() - started < timeout) {
          const value = check();
          if (value) return value;
          await sleep(80);
        }
        return null;
      };
      const home = await waitFor(() => document.querySelector('#page-home.active'));
      if (!home) throw new Error('首页未激活');
      const statusText = await waitFor(() => {
        const line = document.querySelector('#page-home .home-feature-line');
        return line && line.textContent.includes('19/19') ? line.textContent.trim() : null;
      }, 20000);
      if (!statusText) throw new Error('首页未在 20s 内显示 19/19 功能状态');
      return {
        startup: document.querySelector('.page.active')?.id || '',
        statusText,
        hasStatusGet: typeof window.api?.statusGet === 'function',
        hasInfoProbe: typeof window.api?.infoProbe === 'function',
        hasPickMedia: typeof window.api?.pickMedia === 'function',
        cardCount: home.querySelectorAll('.home-card').length
      };
    })()`)

    const failures = []
    if (result.startup !== 'page-home') failures.push('默认页不是首页：' + result.startup)
    if (!result.statusText.includes('19/19')) failures.push('状态行未显示 19/19：' + result.statusText)
    if (!result.statusText.includes('find_spec')) failures.push('状态行未标注 find_spec：' + result.statusText)
    if (!result.hasStatusGet || !result.hasInfoProbe || !result.hasPickMedia) failures.push('preload 三个服务方法缺失')
    if (result.cardCount < 4) failures.push('首页卡片少于 4：' + result.cardCount)
    if (consoleErrors.length) failures.push('渲染层 console 错误 ' + consoleErrors.length + ' 条')

    if (failures.length) {
      finish(1, failures.join('\n'))
      return
    }

    const afterConfig = hash(AI_CONFIG)
    const afterFixture = hash(FIXTURE)
    if (afterConfig !== beforeConfig) {
      finish(4, 'status 真实链路修改了 ai_config.json')
      return
    }
    if (afterFixture !== beforeFixture) {
      finish(4, 'status 真实链路修改了 fixture_bi.srt')
      return
    }

    finish(0, JSON.stringify({
      startup: result.startup,
      statusText: result.statusText,
      cardCount: result.cardCount,
      preload: ['statusGet', 'infoProbe', 'pickMedia'],
      aiConfigUnchanged: true,
      fixtureUnchanged: true
    }, null, 2))
  } catch (error) {
    finish(1, String(error && error.stack ? error.stack : error))
  }
})
