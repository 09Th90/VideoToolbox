/**
 * 插件运行期热插拔 Electron 端到端检查（跑构建产物，不启动真实外部工具）。
 *
 * 验证：
 * 1. 启动时扫描 plugins 目录，示例插件页面出现在导航并通过 plugin:invoke 调主进程 ping；
 * 2. 运行中更新 feature.json + ui/entry.js：不重启应用，导航标题 / 页面内容更新，
 *    revision 变化导致组件重新挂载（本地计数归零）；
 * 3. 运行中新增第二个插件目录：导航即时出现、页面可打开、handler 正常；
 * 4. 当前插件改名为 _second-plugin 停用：当前页自动回默认页、导航消失、
 *    invoke 返回 plugin-not-found；恢复后重新出现，删除目录后再次消失；
 * 5. 生产构建 CSP 含 vt-plugin: 且页面 console 无错误 / CSP violation。
 */
const { app, BrowserWindow } = require('electron')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(process.env.PLUGIN_E2E_ROOT || path.join(__dirname, '..', '..'))
const OUT_MAIN = path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const BUILD_SCRIPT = path.join(ROOT, 'tools', 'plugins', 'build.mjs')
const FIXTURE_DIR = path.join(ROOT, 'tools', 'plugins', 'fixtures', 'hello')
const NODE_EXE = process.env.npm_node_execpath || process.env.VT_SMOKE_NODE || 'node'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const consoleErrors = []
let finished = false

if (!fs.existsSync(OUT_MAIN)) {
  console.error('找不到构建产物：' + OUT_MAIN)
  process.exit(2)
}

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-plugin-e2e-'))
const PLUGINS_DIR = path.join(TEMP_ROOT, 'plugins')
const TEMP_USER_DATA = path.join(TEMP_ROOT, 'userData')
const TEMP_PYTHON = path.join(TEMP_ROOT, 'python')
const FAKE_CLI = path.join(TEMP_ROOT, 'fake_service_cli.js')

function writeFakeCli() {
  fs.mkdirSync(path.join(TEMP_PYTHON, 'src'), { recursive: true })
  fs.writeFileSync(path.join(TEMP_PYTHON, 'src', 'agent_cli.py'), '# plugin e2e fake\n', 'utf8')
  const settings = {
    ok: true,
    command: 'get',
    settings: {
      dirs: {
        download: path.join(TEMP_ROOT, 'downloads'),
        downloadConfigured: false,
        downloadDefault: path.join(TEMP_ROOT, 'downloads'),
        downloadExists: false,
        downloadWritable: false
      },
      ai: {
        enabled: false,
        baseUrl: 'https://plugin.invalid/v1',
        textModel: 'e2e-text',
        visionModel: 'e2e-vision',
        secretConfigured: false,
        configured: false
      },
      asr: {
        mode: 'service',
        baseUrl: 'https://plugin.invalid/asr',
        model: 'e2e-asr',
        prompt: '',
        protocol: 'auto',
        language: 'auto',
        diarize: false,
        separate: false,
        localModel: '',
        localModelDir: '',
        secretConfigured: false,
        ready: false,
        configured: false
      },
      dataRoot: {
        current: TEMP_ROOT,
        pending: '',
        isDefault: false,
        source: 'plugin e2e',
        apply: 'restart',
        restartRequired: false,
        writable: true
      }
    }
  }
  const status = {
    ok: true,
    version: '1.0.0-plugin-e2e',
    app_root: TEMP_ROOT,
    data_root: TEMP_ROOT,
    data_dir: path.join(TEMP_ROOT, 'data'),
    tools_dir: path.join(TEMP_ROOT, 'tools'),
    ffmpeg: 'ffmpeg.exe',
    ffprobe: 'ffprobe.exe',
    yt_dlp: 'yt-dlp.exe',
    deno: '',
    ai: {
      configured: false,
      base_url: '',
      model: '',
      vision_model: '',
      asr: { mode: 'service', base_url: '', model: '', ready: false }
    },
    features: [{ id: 'plugin-e2e', title: '插件检查', available: true, detail: 'fake' }]
  }
  fs.writeFileSync(
    FAKE_CLI,
    `const args = process.argv.slice(2)\n` +
      `const settings = ${JSON.stringify(settings)}\n` +
      `const status = ${JSON.stringify(status)}\n` +
      `if (args.includes('status')) { process.stdout.write(JSON.stringify(status) + '\\n'); process.exit(0) }\n` +
      `if (args.includes('settings')) { process.stdout.write(JSON.stringify(settings) + '\\n'); process.exit(0) }\n` +
      `process.stdout.write(JSON.stringify({ ok: false, error: 'fake: unknown command' }) + '\\n'); process.exit(1)\n`,
    'utf8'
  )
}

function runBuild(srcDir, outDir) {
  execFileSync(NODE_EXE, [BUILD_SCRIPT, srcDir, '--out', outDir], {
    cwd: ROOT,
    stdio: 'pipe',
    encoding: 'utf8'
  })
}

function preparePluginSources() {
  fs.mkdirSync(PLUGINS_DIR, { recursive: true })
  const srcV1 = path.join(TEMP_ROOT, 'src-hello')
  fs.cpSync(FIXTURE_DIR, srcV1, { recursive: true })
  runBuild(srcV1, path.join(PLUGINS_DIR, 'hello-plugin'))

  const srcV2 = path.join(TEMP_ROOT, 'src-hello-v2')
  fs.cpSync(FIXTURE_DIR, srcV2, { recursive: true })
  const manifestPath = path.join(srcV2, 'feature.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  manifest.title = '热插拔示例 V2'
  manifest.version = '2.0.0'
  manifest.nav = { section: 'bottom', label: '示例插件V2' }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
  const uiPath = path.join(srcV2, 'src', 'ui', 'entry.tsx')
  fs.writeFileSync(
    uiPath,
    fs.readFileSync(uiPath, 'utf8').replace('热插拔示例插件', '热插拔示例插件 V2'),
    'utf8'
  )

  const srcSecond = path.join(TEMP_ROOT, 'src-second')
  fs.cpSync(FIXTURE_DIR, srcSecond, { recursive: true })
  const secondManifestPath = path.join(srcSecond, 'feature.json')
  const secondManifest = JSON.parse(fs.readFileSync(secondManifestPath, 'utf8'))
  secondManifest.id = 'second-plugin'
  secondManifest.title = '第二插件'
  secondManifest.version = '1.0.0'
  secondManifest.order = 96
  secondManifest.nav = { section: 'bottom', label: '第二插件' }
  fs.writeFileSync(secondManifestPath, JSON.stringify(secondManifest, null, 2), 'utf8')
  const secondUiPath = path.join(srcSecond, 'src', 'ui', 'entry.tsx')
  fs.writeFileSync(
    secondUiPath,
    fs
      .readFileSync(secondUiPath, 'utf8')
      .replaceAll('hello-plugin', 'second-plugin')
      .replace('热插拔示例插件', '第二插件'),
    'utf8'
  )
  return { srcV2, srcSecond }
}

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== PLUGIN HOTPLUG ELECTRON CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(typeof info === 'string' ? info : JSON.stringify(info, null, 2))
  if (consoleErrors.length) {
    consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  }
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响断言 */
  }
  app.exit(code || (consoleErrors.length ? 3 : 0))
}

let builtSources
try {
  builtSources = preparePluginSources()
  writeFakeCli()
  fs.mkdirSync(TEMP_USER_DATA, { recursive: true })
} catch (error) {
  console.error('准备插件夹具失败：', error)
  process.exit(2)
}

app.setPath('userData', TEMP_USER_DATA)
process.env.VT_DATA_ROOT = TEMP_ROOT
process.env.VT_PLUGINS_DIR = PLUGINS_DIR
process.env.VT_PYTHON_ROOT = TEMP_PYTHON
process.env.VT_PYTHON_ENTRY = FAKE_CLI
process.env.VT_PYTHON_EXE = NODE_EXE
process.env.VT_PYTHON_TIMEOUT_MS = '5000'

require(OUT_MAIN)

const watchdog = setTimeout(() => finish(5, '插件热插拔检查超时'), 60000)
watchdog.unref?.()

/** 在渲染层轮询表达式，直到返回 truthy。 */
async function waitForJs(win, expression, timeoutMs = 12000, label = expression) {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    try {
      last = await win.webContents.executeJavaScript(expression)
      if (last) return last
    } catch (error) {
      last = `ERR:${error instanceof Error ? error.message : String(error)}`
    }
    await sleep(100)
  }
  throw new Error(`等待超时（${label}）：${JSON.stringify(last)}`)
}

async function evalJs(win, expression) {
  return win.webContents.executeJavaScript(expression)
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 100 && !win; i += 1) {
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
  win.webContents.on('preload-error', (_event, _preloadPath, error) => {
    consoleErrors.push('preload: ' + String(error))
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    consoleErrors.push('render-gone: ' + details.reason)
  })

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }

  const report = {}
  try {
    // 0. 生产 CSP 含 vt-plugin:，preload 桥已暴露
    const csp = await evalJs(
      win,
      `document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') || ''`
    )
    if (!/script-src 'self' vt-plugin:/.test(csp) || /unsafe-eval/.test(csp)) {
      throw new Error('生产 CSP 不符合预期：' + csp)
    }
    report.csp = csp
    await waitForJs(win, `Boolean(window.pluginHost && window.pluginHost.list && window.pluginHost.onChanged)`, 5000, 'pluginHost 桥')

    // 1. 启动扫描：示例插件出现在底部导航，点击后页面与 handler 正常
    await waitForJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).some((node) => node.textContent.trim() === '示例插件')`,
      12000,
      '示例插件导航出现'
    )
    await evalJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).find((node) => node.textContent.trim() === '示例插件').click()`
    )
    const pluginReady = await waitForJs(
      win,
      `(() => {
        const page = document.querySelector('.page.active[data-plugin-page="hello-plugin"]')
        if (!page) return null
        const pong = page.querySelector('[data-testid="plugin-pong"]')?.textContent || ''
        if (!pong.includes('"pong":true') || !pong.includes('"pluginId":"hello-plugin"')) return null
        return { revision: page.getAttribute('data-plugin-revision') || '', pong, count: page.querySelector('[data-testid="plugin-counter"]')?.textContent || '' }
      })()`,
      12000,
      '示例插件页面与 ping'
    )
    report.initial = pluginReady
    const rev1 = pluginReady.revision
    if (!rev1) throw new Error('插件页面缺少 revision')

    // 切到内置页再切回：只允许一个 .page.active，避免插件页叠在内置页上（叠层）
    await evalJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).find((node) => node.textContent.trim() === '首页').click()`
    )
    const homeOnly = await waitForJs(
      win,
      `(() => {
        const actives = Array.from(document.querySelectorAll('.page.active'))
        if (actives.length !== 1) return null
        if (!actives[0].classList.contains('home-page') && actives[0].id !== 'page-home') return null
        const pluginHosts = document.querySelectorAll('[data-plugin-page="hello-plugin"]').length
        return { activeCount: actives.length, activeId: actives[0].id || actives[0].className, pluginHosts }
      })()`,
      12000,
      '切到首页后无叠层'
    )
    if (homeOnly.pluginHosts !== 1) throw new Error('插件页切走后应保留挂载但隐藏：' + JSON.stringify(homeOnly))
    await evalJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).find((node) => node.textContent.trim() === '示例插件').click()`
    )
    await waitForJs(
      win,
      `(() => {
        const actives = Array.from(document.querySelectorAll('.page.active'))
        return actives.length === 1 && actives[0].getAttribute('data-plugin-page') === 'hello-plugin'
      })()`,
      12000,
      '切回插件页仅一个活动层'
    )
    report.stacking = homeOnly

    // 本地状态 +1，用来验证热更新后组件确实重新挂载
    await evalJs(win, `document.querySelector('[data-testid="plugin-counter"]').click()`)
    await waitForJs(
      win,
      `document.querySelector('[data-testid="plugin-counter"]')?.textContent?.includes('1')`,
      3000,
      '本地计数 +1'
    )

    const listBefore = await evalJs(win, `window.pluginHost.list()`)
    if (!listBefore.ok || !listBefore.plugins.some((item) => item.id === 'hello-plugin' && item.uiUrl.includes('?v='))) {
      throw new Error('pluginHost.list() 未返回 hello-plugin：' + JSON.stringify(listBefore))
    }

    // 2. 运行中热更新：重编 V2 到同一目录，不重启应用
    runBuild(builtSources.srcV2, path.join(PLUGINS_DIR, 'hello-plugin'))
    await waitForJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).some((node) => node.textContent.trim() === '示例插件V2')`,
      12000,
      '更新后导航标题'
    )
    const updated = await waitForJs(
      win,
      `(() => {
        const page = document.querySelector('.page.active[data-plugin-page="hello-plugin"]')
        if (!page) return null
        if (document.querySelectorAll('.page.active').length !== 1) return null
        if (document.querySelectorAll('[data-plugin-page="hello-plugin"]').length !== 1) return null
        const text = page.textContent || ''
        const revision = page.getAttribute('data-plugin-revision') || ''
        const pong = page.querySelector('[data-testid="plugin-pong"]')?.textContent || ''
        const count = page.querySelector('[data-testid="plugin-counter"]')?.textContent || ''
        if (!text.includes('热插拔示例插件 V2')) return null
        if (!revision || revision === ${JSON.stringify(rev1)}) return null
        if (!pong.includes('"revision":"' + revision + '"')) return null
        if (!count.includes('本地计数：0')) return null
        return { revision, pong, count }
      })()`,
      12000,
      '热更新后页面内容 / revision / 挂载重置'
    )
    report.updated = updated

    // 3. 运行中新增第二个插件目录
    const secondOut = path.join(PLUGINS_DIR, 'second-plugin')
    runBuild(builtSources.srcSecond, secondOut)
    await waitForJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).some((node) => node.textContent.trim() === '第二插件')`,
      12000,
      '新增插件导航出现'
    )
    await evalJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).find((node) => node.textContent.trim() === '第二插件').click()`
    )
    const secondPage = await waitForJs(
      win,
      `(() => {
        const actives = document.querySelectorAll('.page.active')
        if (actives.length !== 1) return null
        const page = actives[0].matches('[data-plugin-page="second-plugin"]') ? actives[0] : null
        if (!page) return null
        const pong = page.querySelector('[data-testid="plugin-pong"]')?.textContent || ''
        if (!pong.includes('"pluginId":"second-plugin"')) return null
        return { revision: page.getAttribute('data-plugin-revision') || '', pong, activeCount: actives.length }
      })()`,
      12000,
      '第二插件页面与 handler'
    )
    report.second = secondPage

    // 4. 运行时改名为 _second-plugin 停用：当前页自动回默认页、导航消失、invoke 失败
    fs.renameSync(secondOut, path.join(PLUGINS_DIR, '_second-plugin'))
    await waitForJs(
      win,
      `!Array.from(document.querySelectorAll('.nav-item')).some((node) => node.textContent.trim() === '第二插件')`,
      12000,
      '停用插件导航消失'
    )
    await waitForJs(
      win,
      `!document.querySelector('.page.active[data-plugin-page="second-plugin"]') && document.querySelector('.page.active') !== null`,
      12000,
      '当前页已回退到默认页'
    )
    const activeAfterDisable = await evalJs(
      win,
      `document.querySelector('.shell-crumb')?.textContent || ''`
    )
    if (!activeAfterDisable.includes('首页')) {
      throw new Error('停用当前插件后未回退到首页：' + activeAfterDisable)
    }
    const invokeDisabled = await evalJs(win, `window.pluginHost.invoke('second-plugin', 'ping', null)`)
    if (invokeDisabled.ok || invokeDisabled.error?.code !== 'plugin-not-found') {
      throw new Error('停用后 invoke 未返回 plugin-not-found：' + JSON.stringify(invokeDisabled))
    }
    report.disabled = { activeAfterDisable, invokeDisabled }

    // 恢复目录 → 重新 added 且 revision 变化；再删除目录 → removed
    fs.renameSync(path.join(PLUGINS_DIR, '_second-plugin'), secondOut)
    await waitForJs(
      win,
      `Array.from(document.querySelectorAll('.nav-item')).some((node) => node.textContent.trim() === '第二插件')`,
      12000,
      '恢复插件导航重新出现'
    )
    const secondList = await evalJs(win, `window.pluginHost.list()`)
    const secondDesc = secondList.ok
      ? secondList.plugins.find((item) => item.id === 'second-plugin')
      : null
    if (!secondDesc) throw new Error('恢复后 list 缺少 second-plugin')
    report.restored = { revision: secondDesc.revision }

    fs.rmSync(secondOut, { recursive: true, force: true })
    await waitForJs(
      win,
      `!Array.from(document.querySelectorAll('.nav-item')).some((node) => node.textContent.trim() === '第二插件')`,
      12000,
      '删除插件目录后导航消失'
    )
    const invokeDeleted = await evalJs(win, `window.pluginHost.invoke('second-plugin', 'ping', null)`)
    if (invokeDeleted.ok || invokeDeleted.error?.code !== 'plugin-not-found') {
      throw new Error('删除后 invoke 未返回 plugin-not-found：' + JSON.stringify(invokeDeleted))
    }
    report.deleted = invokeDeleted

    finish(0, report)
  } catch (error) {
    finish(1, { error: error instanceof Error ? error.message : String(error), report })
  }
})