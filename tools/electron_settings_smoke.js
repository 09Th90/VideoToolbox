// @version 4.22.5

/**
 * Electron 设置页冒烟（不迁移真实数据根目录、不读取真实 ai_config.json）。
 *
 * 做法：
 * - 启动前把 app.getPath('userData') 指到临时目录，config.json 只写临时目录；
 * - 用临时 Node 假 CLI 顶替 Python 设置服务，返回纯内存快照，不请求 AI / ASR；
 * - 只验证设置页卡片、密码框、settings:get 与 config:get/set 桥接存在；
 * - 临时目录位于系统 %TEMP%，Windows 文件锁可能留下少量缓存，不影响真实配置；
 *
 * 运行：npm run test:settings:electron（先 npm run build）
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const OUT_MAIN = path.join(__dirname, '..', 'apps', 'desktop', 'out', 'main', 'index.js')
const APP_DATA = path.join(app.getPath('appData'), '视频工具箱')
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-smoke-'))
const TEMP_USER_DATA = path.join(TEMP_ROOT, 'userData')
const TEMP_DATA = path.join(TEMP_ROOT, 'data')
const TEMP_CONFIG = path.join(TEMP_USER_DATA, 'config.json')
const FAKE_CLI = path.join(TEMP_ROOT, 'fake_settings_cli.js')
const SMOKE_SECRET = 'sk-electron-smoke-secret-4c7a'

let finished = false
let appDataBefore = null
const consoleErrors = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readStat(target) {
  try {
    const stat = fs.statSync(target)
    return { exists: true, mtimeMs: stat.mtimeMs, size: stat.size }
  } catch {
    return { exists: false, mtimeMs: 0, size: 0 }
  }
}

function writeFakeCli() {
  fs.writeFileSync(
    FAKE_CLI,
    `const chunks = []
let settings = {
  dirs: {
    download: ${JSON.stringify(path.join(TEMP_DATA, 'downloads'))},
    downloadConfigured: true,
    downloadDefault: ${JSON.stringify(path.join(TEMP_DATA, 'default-downloads'))},
    downloadExists: true,
    downloadWritable: true
  },
  ai: { enabled: true, baseUrl: 'https://smoke.invalid/v1', textModel: 'smoke-text', visionModel: 'smoke-vision', secretConfigured: false, configured: true },
  asr: { mode: 'service', baseUrl: 'https://smoke.invalid/asr', model: 'smoke-asr', prompt: '', protocol: 'auto', language: 'auto', diarize: false, separate: false, localModel: '', localModelDir: '', secretConfigured: false, ready: true, configured: true },
  dataRoot: { current: ${JSON.stringify(TEMP_DATA)}, pending: '', isDefault: false, source: 'Electron 冒烟临时目录', apply: 'restart', restartRequired: false, writable: true }
}
const changed = []
const secretActions = {}
function applySection(name, patch, allowed) {
  if (!patch || typeof patch !== 'object') return
  const target = settings[name]
  if (patch.clearSecret === true) {
    if ('secretConfigured' in target) { target.secretConfigured = false; secretActions[name] = 'cleared'; changed.push(name + '.key') }
  }
  if (typeof patch.secret === 'string' && patch.secret.trim() !== '') {
    if ('secretConfigured' in target) { target.secretConfigured = true; secretActions[name] = 'updated'; changed.push(name + '.key') }
  }
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    if (target[key] === patch[key]) continue
    target[key] = patch[key]
    changed.push(name + '.' + key)
  }
}
process.stdin.on('data', (chunk) => chunks.push(chunk))
process.stdin.on('end', () => {
  const args = process.argv.slice(2)
  const command = args[0]
  const sub = args[1]
  let stdin = null
  try { stdin = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null } catch { stdin = null }
  if (command !== 'settings') {
    process.stderr.write('unsupported command\\n')
    process.exit(2)
  }
  if (sub === 'get') {
    process.stdout.write(JSON.stringify({ ok: true, command: 'get', settings }) + '\\n')
    return
  }
  if (sub === 'patch') {
    if (stdin && stdin.ai) applySection('ai', stdin.ai, ['enabled', 'baseUrl', 'textModel', 'visionModel'])
    if (stdin && stdin.asr) applySection('asr', stdin.asr, ['mode', 'baseUrl', 'model', 'prompt', 'protocol', 'language', 'localModel', 'localModelDir'])
    if (stdin && stdin.dirs && typeof stdin.dirs.download === 'string' && stdin.dirs.download) {
      settings.dirs.download = stdin.dirs.download
      settings.dirs.downloadConfigured = true
      changed.push('dirs.download')
    }
    process.stdout.write(JSON.stringify({ ok: true, command: 'patch', settings, changed, secretActions }) + '\\n')
    return
  }
  if (sub === 'test') {
    const targetIndex = args.indexOf('--target')
    const target = targetIndex >= 0 ? args[targetIndex + 1] : 'unknown'
    process.stdout.write(JSON.stringify({ ok: true, command: 'test', target, passed: true, detail: 'Electron 冒烟假 CLI：测试通过（未发起真实网络请求）', secret: 'provided', fields: [], restart_required: false }) + '\\n')
    return
  }
  process.stderr.write('unsupported settings subcommand\\n')
  process.exit(2)
})
`,
    'utf8'
  )
}

function finish(code, info) {
  if (finished) return
  finished = true
  const after = readStat(APP_DATA)
  const appDataUntouched =
    !appDataBefore ||
    !after.exists ||
    (after.exists === appDataBefore.exists && after.mtimeMs === appDataBefore.mtimeMs && after.size === appDataBefore.size)
  console.log('\n=== SETTINGS ELECTRON SMOKE ' + (code === 0 && appDataUntouched ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  console.log('userData: ' + app.getPath('userData'))
  console.log('真实配置目录未被触碰: ' + (appDataUntouched ? 'yes' : 'NO'))
  if (consoleErrors.length) consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  const exitCode = code === 0 && appDataUntouched && consoleErrors.length === 0 ? 0 : code || 4
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 临时目录清理失败不影响断言 */
  }
  app.exit(exitCode)
}

appDataBefore = readStat(APP_DATA)
fs.mkdirSync(TEMP_USER_DATA, { recursive: true })
fs.mkdirSync(TEMP_DATA, { recursive: true })
fs.writeFileSync(
  TEMP_CONFIG,
  JSON.stringify(
    {
      dirs: { download: path.join(TEMP_DATA, 'downloads'), dataRoot: TEMP_DATA },
      ai: { enabled: true, baseUrl: 'https://smoke.invalid/v1', textModel: 'smoke-text', visionModel: 'smoke-vision' },
      asr: { mode: 'service', baseUrl: 'https://smoke.invalid/asr', model: 'smoke-asr' }
    },
    null,
    2
  ),
  'utf8'
)
writeFakeCli()

app.setPath('userData', TEMP_USER_DATA)
process.env.VT_PYTHON_ROOT = TEMP_ROOT
process.env.VT_PYTHON_ENTRY = FAKE_CLI
process.env.VT_PYTHON_EXE = process.env.npm_node_execpath || process.env.VT_SMOKE_NODE || 'node'
process.env.VT_PYTHON_TIMEOUT_MS = '5000'

// 复用真实主进程装配（含 16 通道注册），但 userData 已指向临时目录。
require(OUT_MAIN)

const watchdog = setTimeout(() => finish(5, '冒烟超时：窗口未在 20s 内完成'), 20000)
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
      const findByText = (nodes, text) => Array.from(nodes).find((node) => node.textContent.trim() === text);
      const nav = findByText(document.querySelectorAll('.nav-item'), '设置');
      if (!nav) throw new Error('找不到设置导航');
      nav.click();
      await sleep(400);

      const page = document.querySelector('#page-settings');
      if (!page) throw new Error('找不到 #page-settings');
      const entries = page.querySelectorAll('.stg-entry');
      const aiEntry = page.querySelector('.stg-entry[data-entry="ai"]');
      if (!aiEntry) throw new Error('找不到「全局 AI」设置入口');
      aiEntry.click();
      await sleep(350);
      const cards = page.querySelectorAll('.stg-card');
      const passwordInputs = page.querySelectorAll('input[type="password"]');
      const serviceError = page.querySelector('.stg-service-error');
      const settingsGet = await window.api.settingsGet();
      const configGet = await window.api.configGet();
      const configSet = await window.api.configSet({});

      const secret = ${JSON.stringify(SMOKE_SECRET)};
      const patched = await window.api.settingsPatch({
        ai: { baseUrl: 'https://smoke.invalid/v2', textModel: 'smoke-text-2', secret }
      });
      const tested = await window.api.settingsTest({
        target: 'ai',
        draft: { ai: { baseUrl: 'https://smoke.invalid/v2', textModel: 'smoke-text-2' } }
      });
      const configAfter = await window.api.configGet();

      return {
        entries: entries.length,
        cards: cards.length,
        passwordInputs: passwordInputs.length,
        serviceError: serviceError ? serviceError.textContent : '',
        hasSettingsApi: ['settingsGet', 'settingsPatch', 'settingsTest', 'pickDirectory'].every((name) => typeof window.api[name] === 'function'),
        hasConfigApi: typeof window.api.configGet === 'function' && typeof window.api.configSet === 'function',
        settingsOk: settingsGet.ok === true,
        settingsDirs: settingsGet.snapshot && settingsGet.snapshot.dirs,
        configOk: typeof configGet === 'object' && configGet !== null,
        configSetOk: typeof configSet === 'object' && configSet !== null,
        patchOk: patched.ok === true,
        patchChanged: patched.changed || [],
        patchSecretConfigured: !!(patched.snapshot && patched.snapshot.ai.key.configured),
        patchLeaksSecret: JSON.stringify(patched).includes(secret),
        testOk: tested.ok === true,
        testMessage: tested.message || '',
        configAiBaseUrl: configAfter && configAfter.ai ? configAfter.ai.baseUrl : '',
        configLeaksSecret: JSON.stringify(configAfter).includes(secret)
      };
    })()`)

    const failures = []
    if (result.entries < 6) failures.push('设置入口少于 6 个：' + result.entries)
    if (result.cards < 1) failures.push('设置详情卡少于 1 个：' + result.cards)
    if (result.passwordInputs < 1) failures.push('密码框少于 1 个：' + result.passwordInputs)
    if (!result.hasSettingsApi) failures.push('preload 缺少 settings 4 方法')
    if (!result.hasConfigApi) failures.push('preload 缺少 config:get/set 方法')
    if (result.serviceError) failures.push('设置服务错误态：' + result.serviceError.slice(0, 120))
    if (!result.settingsOk) failures.push('settings:get 未返回成功')
    if (!result.settingsDirs || !String(result.settingsDirs.dataRoot || '').includes('vt-settings-smoke-')) {
      failures.push('settings:get 的 dataRoot 不是临时目录')
    }
    if (!result.configOk) failures.push('config:get 未返回对象')
    if (!result.configSetOk) failures.push('config:set 未返回对象')
    if (!result.patchOk) failures.push('settings:patch 未返回成功')
    if (!result.patchChanged.includes('ai.baseUrl') || !result.patchChanged.includes('ai.key')) {
      failures.push('settings:patch 未回传 ai.baseUrl / ai.key 改动：' + result.patchChanged.join(','))
    }
    if (!result.patchSecretConfigured) failures.push('settings:patch 后密钥状态不是已配置')
    if (result.patchLeaksSecret) failures.push('settings:patch 返回值泄漏明文密钥')
    if (!result.testOk) failures.push('settings:test 未通过：' + result.testMessage)
    if (result.configAiBaseUrl !== 'https://smoke.invalid/v1') {
      failures.push('设置写入污染了 TS config.ai.baseUrl：' + result.configAiBaseUrl)
    }
    if (result.configLeaksSecret) failures.push('TS 配置出现设置密钥')

    if (failures.length) {
      finish(3, failures.join('\n'))
      return
    }
    finish(
      0,
      'entries=' + result.entries + ' cards=' + result.cards + ' passwords=' + result.passwordInputs +
        ' settings:get=ok patch=ok test=ok config:get/set=ok'
    )
  } catch (error) {
    finish(3, '执行断言失败：' + (error && error.message ? error.message : error))
  }
})
