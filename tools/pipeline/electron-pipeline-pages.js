/**
 * 流水线 B-3 七页巡检 + 拔插相位检查器（隔离 Electron；仿 tools/library/electron-library-pages.js）。
 *
 * 由 `npm run test:pipeline:plug` 调用：
 * - PIPELINE_ROOT 工程根（默认本文件上两级）；
 * - PIPELINE_EXPECT=1/0 显式指定流水线积木在位 / 不在位；缺省按 feature.json 是否存在判断；
 * - PIPELINE_EXPECT_NAV 可选导航数断言；缺省自动。
 *
 * 检查：
 *  1. 导航数量与顺序；流水线在位 = 7，移出 = 6；
 *  2. 逐个激活导航页：页面节点在场、文本非空、盒模型未塌陷（宽高 > 0）、计算样式非空；
 *  3. 流水线在位时 #page-pipeline 在场；移出时 #page-pipeline 不存在；
 *  4. 渲染层 console.error = 0；
 *  5. 退出前快照活动资源 / python / ffmpeg 残留。
 *
 * 临时 userData + 假 Python CLI，不读写真实配置、不触发真实扫描；流水线 daemon
 * 在本环境指向临时根（不可用），页面呈现失败态，仍须在场、非空、无 console 错误。
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { app, BrowserWindow } = require('electron')

const ROOT = path.resolve(process.env.PIPELINE_ROOT || path.join(__dirname, '..', '..'))
const OUT_MAIN = path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const FEATURES_DIR = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features')
const FEATURE_ID = 'pipeline'

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-pipe-pages-'))
const TEMP_USER_DATA = path.join(TEMP_ROOT, 'userData')
const FAKE_CLI = path.join(TEMP_ROOT, 'fake_service_cli.js')

let finished = false
let exitCode = 0
const consoleErrors = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')) }

function featureDirs() {
  return fs.readdirSync(FEATURES_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.'))
    .map((e) => e.name)
}

function navOf(manifest) {
  if (typeof manifest.nav === 'boolean') return { show: manifest.nav, label: manifest.title, section: 'top' }
  const nav = manifest.nav && typeof manifest.nav === 'object' ? manifest.nav : {}
  return { show: nav.show !== false, label: String(nav.label || manifest.title), section: nav.section === 'bottom' ? 'bottom' : 'top' }
}

function featureDefs() {
  return featureDirs().map((id) => {
    const manifest = readJson(path.join(FEATURES_DIR, id, 'feature.json'))
    const nav = navOf(manifest)
    return { id, label: nav.label, order: Number(manifest.order), section: nav.section, showInNav: nav.show !== false }
  })
}

function sortedVisible(defs) {
  return defs.filter((d) => d.showInNav).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

const hasFeature = fs.existsSync(path.join(FEATURES_DIR, FEATURE_ID, 'feature.json'))
const EXPECT_FEATURE = process.env.PIPELINE_EXPECT === undefined ? hasFeature : process.env.PIPELINE_EXPECT === '1'
const EXPECT_NAV = process.env.PIPELINE_EXPECT_NAV ? Number(process.env.PIPELINE_EXPECT_NAV) : null

const allDefs = featureDefs()
const navDefs = sortedVisible(EXPECT_FEATURE ? allDefs : allDefs.filter((d) => d.id !== FEATURE_ID))
const expectedPages = navDefs.map((d) => ({ id: d.id, label: d.label }))
const expectedNav = navDefs.map((d) => d.label)

function writeFakeCli() {
  const settings = {
    ok: true,
    command: 'get',
    settings: {
      dirs: { download: path.join(TEMP_ROOT, 'downloads'), downloadConfigured: false, downloadDefault: path.join(TEMP_ROOT, 'downloads'), downloadExists: false, downloadWritable: false },
      ai: { enabled: false, baseUrl: 'https://pipe.invalid/v1', textModel: 'pipe', visionModel: 'pipe', secretConfigured: false, configured: false },
      asr: { mode: 'service', baseUrl: '', model: 'pipe', prompt: '', protocol: 'auto', language: 'auto', diarize: false, separate: false, localModel: '', localModelDir: '', secretConfigured: false, ready: false, configured: false },
      dataRoot: { current: TEMP_ROOT, pending: '', isDefault: false, source: 'pipeline pages check', apply: 'restart', restartRequired: false, writable: true }
    }
  }
  const status = {
    ok: true, version: '1.0.0-pipe-pages', app_root: TEMP_ROOT, data_root: TEMP_ROOT, data_dir: path.join(TEMP_ROOT, 'data'),
    tools_dir: path.join(TEMP_ROOT, 'tools'), ffmpeg: 'ffmpeg.exe', ffprobe: 'ffprobe.exe', yt_dlp: 'yt-dlp.exe', deno: '',
    ai: { configured: false, base_url: '', model: '', vision_model: '', asr: { mode: 'service', base_url: '', model: '', ready: false } },
    features: [{ id: 'pipe-pages', title: '巡检', available: true, detail: 'fake' }]
  }
  fs.writeFileSync(
    FAKE_CLI,
    `const args = process.argv.slice(2)\n` +
      `const settings = ${JSON.stringify(settings)}\n` +
      `const status = ${JSON.stringify(status)}\n` +
      `if (args.includes('status')) { process.stdout.write(JSON.stringify(status) + '\\n'); process.exit(0) }\n` +
      `if (args.includes('settings')) { process.stdout.write(JSON.stringify(settings) + '\\n'); process.exit(0) }\n` +
      `if (args.includes('info')) { process.stdout.write(JSON.stringify({ ok: true, file: args[args.indexOf('info') + 1], kind: 'video', duration_sec: 1, size_bytes: 10, format: 'fake', video: null, audio: null, n_streams: 0 }) + '\\n'); process.exit(0) }\n` +
      `process.stdout.write(JSON.stringify({ ok: false, error: 'fake: unknown command' }) + '\\n'); process.exit(1)\n`,
    'utf8'
  )
}

function residualSnapshot() {
  let activeResources = []
  try { activeResources = process.getActiveResourcesInfo().map((r) => (typeof r === 'string' ? r : (r && r.type) || String(r))) } catch { /* 旧 Electron */ }
  const tasklist = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
  const procs = (tasklist.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /python|ffmpeg/i.test(l))
  return { activeResources, timeouts: activeResources.filter((t) => t === 'Timeout').length, pythonLikeProcs: procs }
}

function finish(code, info) {
  if (finished) return
  finished = true
  exitCode = code
  const residual = residualSnapshot()
  console.log('\n=== PIPELINE PAGES CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' exit=' + code + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) consoleErrors.forEach((e) => console.log('  [console.error]', e))
  console.log('RESIDUAL ' + JSON.stringify(residual))
  try { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  app.exit(code)
}

if (!fs.existsSync(OUT_MAIN)) {
  console.error('找不到构建产物：' + OUT_MAIN)
  process.exit(2)
}

writeFakeCli()
fs.mkdirSync(TEMP_USER_DATA, { recursive: true })
app.setPath('userData', TEMP_USER_DATA)
process.env.VT_PYTHON_ROOT = TEMP_ROOT
process.env.VT_PYTHON_ENTRY = FAKE_CLI
process.env.VT_PYTHON_EXE = process.env.npm_node_execpath || process.env.VT_SMOKE_NODE || 'node'
process.env.VT_PYTHON_TIMEOUT_MS = '5000'
process.env.VT_DATA_ROOT = TEMP_ROOT
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'

require(OUT_MAIN)

const watchdog = setTimeout(() => finish(5, '七页巡检超时'), 60000)
watchdog.unref?.()

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 80 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) { finish(2, '主进程未创建窗口'); return }

  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) consoleErrors.push(String(message)) })
  win.webContents.on('preload-error', (_e, _p, error) => consoleErrors.push('preload: ' + String(error)))
  win.webContents.on('render-process-gone', (_e, details) => consoleErrors.push('render-gone: ' + details.reason))

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1200)

  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const expectedPages = ${JSON.stringify(expectedPages)};
      const expectFeature = ${EXPECT_FEATURE ? 'true' : 'false'};
      const navButtons = () => Array.from(document.querySelectorAll('.nav-item'));
      const navLabels = () => navButtons().map((n) => n.textContent.trim());
      const findNav = (label) => navButtons().find((n) => n.textContent.trim() === label);
      const waitFor = async (check, timeout = 5000) => {
        const started = Date.now();
        while (Date.now() - started < timeout) {
          const value = check();
          if (value) return value;
          await sleep(60);
        }
        return null;
      };
      const visited = [];
      for (const page of expectedPages) {
        const item = findNav(page.label);
        if (!item) throw new Error('导航项消失：' + page.label);
        item.click();
        const active = await waitFor(() => document.querySelector('#page-' + page.id + '.active'));
        if (!active) throw new Error('导航「' + page.label + '」未激活 #page-' + page.id);
        const style = getComputedStyle(active);
        visited.push({
          id: page.id,
          label: page.label,
          textLength: active.textContent.trim().length,
          width: active.offsetWidth,
          height: active.offsetHeight,
          bg: style.backgroundColor,
          fontFamily: style.fontFamily
        });
      }
      return {
        startLabels: navLabels(),
        featurePresent: Boolean(document.querySelector('#page-pipeline')),
        visited
      };
    })()`)

    const failures = []
    if (EXPECT_NAV !== null && result.startLabels.length !== EXPECT_NAV) {
      failures.push(`导航数量=${result.startLabels.length}，期望 ${EXPECT_NAV}`)
    }
    if (result.startLabels.length !== expectedNav.length) {
      failures.push(`导航数量=${result.startLabels.length}，期望 ${expectedNav.length}：${JSON.stringify(result.startLabels)}`)
    }
    if (JSON.stringify(result.startLabels) !== JSON.stringify(expectedNav)) {
      failures.push('导航顺序不一致：' + JSON.stringify(result.startLabels))
    }
    if (EXPECT_FEATURE && !result.featurePresent) failures.push('流水线在位但 #page-pipeline 不存在')
    if (!EXPECT_FEATURE && result.featurePresent) failures.push('流水线移出但 #page-pipeline 仍存在')

    for (const entry of result.visited) {
      if (!entry.id) failures.push(`导航「${entry.label}」没有激活页面`)
      else if (entry.textLength < 20) failures.push(`页面「${entry.label}」内容过短：${entry.textLength}`)
      if (entry.width <= 0 || entry.height <= 0) failures.push(`页面「${entry.label}」盒模型塌陷：${entry.width}x${entry.height}`)
      const bgTransparent = !entry.bg || entry.bg === 'rgba(0, 0, 0, 0)'
      if (bgTransparent && entry.id !== 'edit') failures.push(`页面「${entry.label}」背景计算样式缺失：${entry.bg}`)
      if (!entry.fontFamily) failures.push(`页面「${entry.label}」字体计算样式缺失`)
    }

    const summary = {
      expectFeature: EXPECT_FEATURE,
      navCount: result.startLabels.length,
      navLabels: result.startLabels,
      featurePresent: result.featurePresent,
      pages: result.visited,
      consoleErrors
    }
    console.log('SUMMARY_JSON ' + JSON.stringify(summary))
    if (consoleErrors.length) failures.push(`console.error ${consoleErrors.length} 条`)
    finish(failures.length ? 3 : 0, failures.join('\n'))
  } catch (error) {
    finish(3, '执行巡检失败：' + (error && error.message ? error.message : String(error)))
  }
}).catch((error) => finish(2, '巡检未进入 whenReady：' + String(error && error.stack || error)))

app.on('window-all-closed', () => app.exit(finished ? exitCode : 2))
process.on('SIGINT', () => app.exit(0))
