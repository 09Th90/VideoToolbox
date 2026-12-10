// @version 4.22.5

/**
 * Electron 真实设置链路冒烟：启动真实 Python 设置服务，读写全部落在临时数据根。
 *
 * 与 electron_settings_smoke.js 的区别：
 * - 不设置 VT_PYTHON_ROOT，验证启动时的自动发现能找到同级 Python 工程；
 * - 不替换 CLI，真实 spawn `tools/python/python.exe src/agent_cli.py`；
 * - 通过 VT_DATA_ROOT 把 AI / ASR / dirs 写入限制在临时目录；
 * - 不调用 settings:test，因此不发起任何真实模型网络请求；
 * - 断言真实用户配置文件的哈希前后不变。
 *
 * 运行：npm run build && electron tools/electron_settings_real_smoke.js
 */
const { app, BrowserWindow } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const PYTHON_ROOT = path.resolve(ROOT, '..', '视频工具箱')
const OUT_MAIN = path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-real-smoke-'))
const TEMP_USER_DATA = path.join(TEMP_ROOT, 'userData')
const TEMP_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
const SMOKE_SECRET = 'sk-real-electron-smoke-2e91'

const REAL_FILES = [
  path.join(PYTHON_ROOT, 'data', 'ai_config.json'),
  path.join(PYTHON_ROOT, 'data', 'credentials.json'),
  path.join(PYTHON_ROOT, 'data', 'config.json'),
  path.join(PYTHON_ROOT, 'data_dir.txt')
]

let finished = false
const consoleErrors = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fileHash(file) {
  if (!fs.existsSync(file)) return 'missing'
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function realHashes() {
  const result = {}
  for (const file of REAL_FILES) result[file] = fileHash(file)
  return result
}

function finish(code, info) {
  if (finished) return
  finished = true
  const after = realHashes()
  const untouched = JSON.stringify(after) === JSON.stringify(REAL_BEFORE)
  console.log('\n=== SETTINGS REAL ELECTRON SMOKE ' + (code === 0 && untouched ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  console.log('Python 根: ' + PYTHON_ROOT)
  console.log('临时数据根: ' + TEMP_DATA_ROOT)
  console.log('真实用户配置未被触碰: ' + (untouched ? 'yes' : 'NO'))
  if (consoleErrors.length) consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  const exitCode = code === 0 && untouched && consoleErrors.length === 0 ? 0 : code || 4
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 临时目录清理失败不影响断言 */
  }
  app.exit(exitCode)
}

if (!fs.existsSync(path.join(PYTHON_ROOT, 'src', 'agent_cli.py'))) {
  console.error('找不到 Python 工程：' + PYTHON_ROOT)
  process.exit(2)
}

const REAL_BEFORE = realHashes()
fs.mkdirSync(TEMP_USER_DATA, { recursive: true })
fs.mkdirSync(TEMP_DATA_ROOT, { recursive: true })

app.setPath('userData', TEMP_USER_DATA)
// 清掉可能继承的显式配置，强制走启动自动发现；数据根只指向临时目录。
delete process.env.VT_PYTHON_ROOT
delete process.env.VT_PYTHON_ENTRY
delete process.env.VT_PYTHON_EXE
delete process.env.VT_PYTHON_TIMEOUT_MS
process.env.VT_DATA_ROOT = TEMP_DATA_ROOT
// Round9 KB 事故兜底：阻断自动同步/重放回写，同步目录与 KB 指临时根。
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_DATA_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_DATA_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_DATA_ROOT, 'subtitle_learned_kb.json')

require(OUT_MAIN)

const watchdog = setTimeout(() => finish(5, '冒烟超时：窗口未在 30s 内完成'), 30000)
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
  await sleep(1200)

  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const nav = Array.from(document.querySelectorAll('.nav-item')).find((node) => node.textContent.trim() === '设置');
      if (!nav) throw new Error('找不到设置导航');
      nav.click();
      const started = Date.now();
      let page = null;
      while (Date.now() - started < 8000) {
        page = document.querySelector('#page-settings');
        if (page && (page.querySelector('.stg-service-note') || page.querySelector('.stg-service-error'))) break;
        await sleep(100);
      }
      if (!page) throw new Error('找不到 #page-settings');
      const serviceError = page.querySelector('.stg-service-error');
      const serviceNote = page.querySelector('.stg-service-note');

      const initial = await window.api.settingsGet();
      const configBefore = await window.api.configGet();
      const secret = ${JSON.stringify(SMOKE_SECRET)};
      const saved = await window.api.settingsPatch({
        ai: {
          enabled: true,
          baseUrl: 'https://settings-real-smoke.invalid/v1',
          textModel: 'vt-real-smoke-model',
          visionModel: 'vt-real-smoke-vision',
          secret
        }
      });
      await sleep(200);
      const reread = await window.api.settingsGet();
      const cleared = await window.api.settingsPatch({ ai: { clearSecret: true } });
      const configAfter = await window.api.configGet();
      return {
        serviceError: serviceError ? serviceError.textContent : '',
        serviceNote: serviceNote ? serviceNote.textContent : '',
        cards: page.querySelectorAll('.stg-card').length,
        initialOk: initial.ok === true,
        initialSource: initial.snapshot && initial.snapshot.source,
        initialRoot: initial.snapshot && initial.snapshot.dataRoot && initial.snapshot.dataRoot.current,
        savedOk: saved.ok === true,
        savedChanged: saved.changed || [],
        savedConfigured: !!(saved.snapshot && saved.snapshot.ai.key.configured),
        savedLeaksSecret: JSON.stringify(saved).includes(secret),
        rereadOk: reread.ok === true,
        rereadBaseUrl: reread.snapshot && reread.snapshot.ai && reread.snapshot.ai.baseUrl,
        rereadModel: reread.snapshot && reread.snapshot.ai && reread.snapshot.ai.textModel,
        clearedOk: cleared.ok === true,
        clearedConfigured: !!(cleared.snapshot && cleared.snapshot.ai.key.configured),
        configAiBaseUrl: configAfter && configAfter.ai ? configAfter.ai.baseUrl : '',
        configBeforeAiBaseUrl: configBefore && configBefore.ai ? configBefore.ai.baseUrl : '',
        configLeaksSecret: JSON.stringify(configAfter).includes(secret)
      };
    })()`)

    const failures = []
    if (result.serviceError) failures.push('设置页错误态：' + result.serviceError.slice(0, 160))
    if (!result.serviceNote.includes('Python 设置服务')) failures.push('设置页未显示 Python 服务来源')
    if (result.cards < 9) failures.push('设置卡片少于 9 个：' + result.cards)
    if (!result.initialOk) failures.push('settings:get 未返回成功')
    if (result.initialSource !== 'python') failures.push('settings:get 来源不是 python：' + result.initialSource)
    if (!String(result.initialRoot || '').includes('vt-settings-real-smoke-')) {
      failures.push('settings:get 未命中临时数据根：' + result.initialRoot)
    }
    if (!result.savedOk) failures.push('settings:patch 真实写入失败')
    if (!result.savedConfigured) failures.push('真实写入后密钥状态不是已配置')
    if (result.savedLeaksSecret) failures.push('settings:patch 返回值泄漏明文密钥')
    if (!result.rereadOk) failures.push('写入后重新读取失败')
    if (result.rereadBaseUrl !== 'https://settings-real-smoke.invalid/v1') {
      failures.push('重新读取 baseUrl 不一致：' + result.rereadBaseUrl)
    }
    if (result.rereadModel !== 'vt-real-smoke-model') failures.push('重新读取模型不一致：' + result.rereadModel)
    if (!result.clearedOk || result.clearedConfigured) failures.push('clearSecret 后密钥状态仍为已配置')
    if (result.configAiBaseUrl !== result.configBeforeAiBaseUrl) {
      failures.push(
        '真实设置写入污染 TS config.ai.baseUrl：' + result.configBeforeAiBaseUrl + ' → ' + result.configAiBaseUrl
      )
    }
    if (result.configLeaksSecret) failures.push('TS 配置出现真实设置密钥')

    if (failures.length) {
      finish(3, failures.join('\n'))
      return
    }
    finish(
      0,
      'cards=' + result.cards + ' source=python patch=ok reread=ok clear=ok config=untouched'
    )
  } catch (error) {
    finish(3, '执行断言失败：' + (error && error.message ? error.message : error))
  }
})
