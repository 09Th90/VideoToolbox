// @version 4.22.5

/**
 * home 导航 / 快捷入口 / 设置与字幕不回归的 Electron 检查器。
 *
 * 由 `npm run test:home:electron` 或 `home-plug-test.mjs` 调用：
 * - HOME_ROOT 指向工程根（默认本文件上两级）；
 * - HOME_EXPECT_HOME=1/0 显式指定首页在位 / 不在位；缺省按 feature.json 自动判断；
 * - 使用临时 userData + 假 Python CLI，不读写真实配置、不发起真实模型请求。
 *
 * 检查：
 * 1. 导航项数量与顺序（home 在位 8 / 移出 7）；
 * 2. 默认页有效（home 在位 = #page-home；移出 = #page-download）；
 * 3. 每个导航项都能激活非空页面；
 * 4. home 在位：3 张 home 卡 + 4 个常用入口，逐项点击可跳转；
 * 5. home 移出：#page-home 与 .home-launch 均不存在；
 * 6. 字幕页始终 3 个分段；设置首页 6 个入口，进入分区后至少 1 卡 / 1 密码框且无服务错误态；
 * 7. 渲染层 console.error 为 0。
 *
 * 可选 panel 断言（R5 媒体拔插用，缺省关闭、不影响 home / subtitle 既有口径）：
 * - HOME_PANEL_HOST=<featureId>：宿主导航页（如 download → 导航「视频处理」）；
 * - HOME_PANEL_PRESENT=slot1,slot2：宿主页必须存在的 [data-panel-slot]；
 * - HOME_PANEL_ABSENT=slot1,slot2：宿主页必须缺席的 [data-panel-slot]；
 * - 宿主导航不存在（积木整体移出）时：PRESENT 必须为空，ABSENT 自动满足；
 *   此时 panel.host 悬空的 console.error 属注册表设计降级，不判失败。
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const HOME_ROOT = path.resolve(process.env.HOME_ROOT || path.join(__dirname, '..', '..'))
const OUT_MAIN = path.join(HOME_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const FEATURES_DIR = path.join(HOME_ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features')

let finished = false
const consoleErrors = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ------------------------------------------------------------------ */
/* 从清单 / 旧页面登记计算期望导航（与渲染层同一个数据源）             */
/* ------------------------------------------------------------------ */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function featureDirs() {
  return fs
    .readdirSync(FEATURES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
}

function navOf(manifest) {
  if (typeof manifest.nav === 'boolean') {
    return { show: manifest.nav, label: manifest.title, section: 'top' }
  }
  const nav = manifest.nav && typeof manifest.nav === 'object' ? manifest.nav : {}
  return {
    show: nav.show !== false,
    label: typeof nav.label === 'string' && nav.label ? nav.label : manifest.title,
    section: nav.section === 'bottom' ? 'bottom' : 'top'
  }
}

function featureDefs() {
  return featureDirs().map((id) => {
    const manifest = readJson(path.join(FEATURES_DIR, id, 'feature.json'))
    const nav = navOf(manifest)
    return {
      id,
      label: String(nav.label),
      order: Number(manifest.order),
      section: nav.section,
      showInNav: nav.show !== false,
      defaultPage: manifest.default === true,
      source: 'feature'
    }
  })
}

function sortedVisible(defs) {
  return defs
    .filter((definition) => definition.showInNav)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

function defaultPageOf(defs) {
  const declared = defs
    .filter((definition) => definition.defaultPage)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const visibleDeclared = declared.find((definition) => definition.showInNav) ?? declared[0]
  if (visibleDeclared) return visibleDeclared.id
  const top = sortedVisible(defs).filter((definition) => definition.section === 'top')
  return top[0]?.id || sortedVisible(defs)[0]?.id || ''
}

const hasHomeManifest = fs.existsSync(path.join(FEATURES_DIR, 'home', 'feature.json'))
const hasSubtitleManifest = fs.existsSync(path.join(FEATURES_DIR, 'subtitle', 'feature.json'))
const EXPECT_HOME =
  process.env.HOME_EXPECT_HOME === undefined
    ? hasHomeManifest
    : process.env.HOME_EXPECT_HOME === '1'
const EXPECT_SUBTITLE =
  process.env.HOME_EXPECT_SUBTITLE === undefined
    ? hasSubtitleManifest
    : process.env.HOME_EXPECT_SUBTITLE === '1'

const allDefs = featureDefs()
const navDefs = sortedVisible(
  EXPECT_HOME ? allDefs : allDefs.filter((definition) => definition.id !== 'home')
)
const expectedPages = navDefs.map((definition) => ({ id: definition.id, label: definition.label }))
const expectedNav = navDefs.map((definition) => definition.label)
const expectedDefaultId = defaultPageOf(
  EXPECT_HOME ? allDefs : allDefs.filter((definition) => definition.id !== 'home')
)
// 原版首页只有四个常用入口；按导航标题从注册表取。
const QUICK_LABELS = ['视频处理', '字幕处理', '流水线', '视频库']
const expectedQuick = QUICK_LABELS.map((label) => expectedPages.find((page) => page.label === label)).filter(Boolean)

/* ------------------------------------------------------------------ */
/* 可选 panel 断言（R5 媒体拔插；缺省关闭，不改动 home/subtitle 口径）  */
/* ------------------------------------------------------------------ */
const PANEL_HOST = (process.env.HOME_PANEL_HOST || '').trim()
function panelSlotList(name) {
  return (process.env[name] || '')
    .split(',')
    .map((slot) => slot.trim())
    .filter(Boolean)
}
const PANEL_PRESENT = panelSlotList('HOME_PANEL_PRESENT')
const PANEL_ABSENT = panelSlotList('HOME_PANEL_ABSENT')

/** 宿主导航 label：宿主 feature.json 在位时取 nav.label，否则空串（宿主被视为移出）。 */
function panelHostLabelOf() {
  if (!PANEL_HOST) return ''
  const manifestPath = path.join(FEATURES_DIR, PANEL_HOST, 'feature.json')
  if (!fs.existsSync(manifestPath)) return ''
  const manifest = readJson(manifestPath)
  return String(navOf(manifest).label || manifest.title || '')
}
const PANEL_HOST_LABEL = panelHostLabelOf()

/* ------------------------------------------------------------------ */
/* 临时环境与假 Python CLI                                             */
/* ------------------------------------------------------------------ */
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-home-check-'))
const TEMP_USER_DATA = path.join(TEMP_ROOT, 'userData')
const TEMP_PYTHON = path.join(TEMP_ROOT, 'python')
const FAKE_CLI = path.join(TEMP_ROOT, 'fake_service_cli.js')

function writeFakeCli() {
  fs.mkdirSync(path.join(TEMP_PYTHON, 'src'), { recursive: true })
  fs.writeFileSync(path.join(TEMP_PYTHON, 'src', 'agent_cli.py'), '# home check fake\n', 'utf8')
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
        baseUrl: 'https://home.invalid/v1',
        textModel: 'home-text',
        visionModel: 'home-vision',
        secretConfigured: false,
        configured: false
      },
      asr: {
        mode: 'service',
        baseUrl: 'https://home.invalid/asr',
        model: 'home-asr',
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
        source: 'home check',
        apply: 'restart',
        restartRequired: false,
        writable: true
      }
    }
  }
  const status = {
    ok: true,
    version: '1.0.0-home-check',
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
    features: [{ id: 'home-check', title: '首页检查', available: true, detail: 'fake' }]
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

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== HOME ELECTRON CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  console.log(JSON.stringify({
    expectHome: EXPECT_HOME,
    expectedNav,
    expectedDefaultId,
    expectedQuick: expectedQuick.map((page) => page.label)
  }))
  if (info) console.log(info)
  if (consoleErrors.length) consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响断言 */
  }
  // 宿主积木被移出时，panel.host 悬空是注册表的**设计降级**（console.error + 跳过
  // 该 panel 声明，见 feature-registry.ts）；media 拔插（PANEL_HOST 在位但宿主
  // manifest 缺失）允许这一条预期消息，其余 console.error 仍判失败。
  const orphanPanelMsg =
    PANEL_HOST && !PANEL_HOST_LABEL
      ? new RegExp(`panel\\.host "${PANEL_HOST}" 不是注册表内已存在的可见积木`)
      : null
  const fatalErrors = orphanPanelMsg
    ? consoleErrors.filter((entry) => !orphanPanelMsg.test(String(entry)))
    : consoleErrors
  app.exit(code || (fatalErrors.length ? 3 : 0))
}

if (!fs.existsSync(OUT_MAIN)) {
  console.error('找不到构建产物：' + OUT_MAIN)
  process.exit(2)
}
if (EXPECT_HOME && !hasHomeManifest) {
  console.error('HOME_EXPECT_HOME=1 但 src/renderer/src/features/home/feature.json 不存在')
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

const watchdog = setTimeout(() => finish(5, '首页检查超时'), 30000)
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
      const expectedNav = ${JSON.stringify(expectedNav)};
      const expectedPages = ${JSON.stringify(expectedPages)};
      const expectedQuick = ${JSON.stringify(expectedQuick)};
      const expectedDefaultId = ${JSON.stringify(expectedDefaultId)};
      const expectHome = ${EXPECT_HOME ? 'true' : 'false'};
      const expectSubtitle = ${EXPECT_SUBTITLE ? 'true' : 'false'};
      const navButtons = () => Array.from(document.querySelectorAll('.nav-item'));
      const navLabels = () => navButtons().map((node) => node.textContent.trim());
      const findNav = (label) => navButtons().find((node) => node.textContent.trim() === label);
      const waitFor = async (check, timeout = 5000) => {
        const started = Date.now();
        while (Date.now() - started < timeout) {
          const value = check();
          if (value) return value;
          await sleep(60);
        }
        return null;
      };
      const activeId = () => {
        const node = document.querySelector('.page.active');
        return node ? node.id : '';
      };
      const clickNav = async (label) => {
        const item = findNav(label);
        if (!item) throw new Error('导航项消失：' + label);
        item.click();
        const expected = expectedPages.find((page) => page.label === label);
        const target = expected ? expected.id : '';
        const active = await waitFor(() => document.querySelector('#page-' + target + '.active'));
        if (!active) throw new Error('导航「' + label + '」未激活 ' + target);
        return { id: target, textLength: active.textContent.trim().length };
      };

      const startupId = await waitFor(() => activeId(), 5000);
      const startLabels = navLabels();
      const homePresent = Boolean(document.querySelector('#page-home'));
      const homeQuickNow = document.querySelectorAll('.home-launch').length;

      const visited = [];
      const quickVisited = [];
      if (expectHome && homePresent) {
        const homeCards = await waitFor(() => {
          const node = document.querySelector('#page-home.active');
          return node && node.querySelectorAll('.home-card').length >= 3 ? node : null;
        }, 8000);
        if (!homeCards) throw new Error('首页 3 张卡片未在 8s 内就绪');
      }

      if (expectHome) {
        if (startupId !== 'page-home') throw new Error('默认页不是 #page-home：' + startupId);
        const quickButtons = Array.from(document.querySelectorAll('#page-home .home-launch'));
        if (quickButtons.length !== expectedQuick.length) {
          throw new Error('快捷入口数量=' + quickButtons.length + '，期望 ' + expectedQuick.length);
        }
        for (const expected of expectedQuick) {
          const button = quickButtons.find((node) => {
            const label = node.querySelector('.home-launch-label');
            return label && label.textContent.trim() === expected.label;
          });
          if (!button) throw new Error('缺少快捷入口：' + expected.label);
          button.click();
          const active = await waitFor(() => document.querySelector('#page-' + expected.id + '.active'));
          if (!active) throw new Error('快捷入口「' + expected.label + '」未跳到 #page-' + expected.id);
          quickVisited.push({ label: expected.label, id: expected.id, textLength: active.textContent.trim().length });
          const homeNav = findNav('首页');
          if (!homeNav) throw new Error('快捷入口跳转后找不到「首页」导航');
          homeNav.click();
          const backHome = await waitFor(() => document.querySelector('#page-home.active'));
          if (!backHome) throw new Error('快捷入口跳转后无法返回首页');
        }
      } else {
        if (homePresent) throw new Error('home 已移出但 #page-home 仍存在');
        if (homeQuickNow !== 0) throw new Error('home 已移出但 .home-launch 仍有 ' + homeQuickNow + ' 个');
        if (startupId !== 'page-' + expectedDefaultId) {
          throw new Error('移出 home 后默认页=' + startupId + '，期望 #page-' + expectedDefaultId);
        }
      }

      for (const page of expectedPages) {
        const entry = await clickNav(page.label);
        visited.push({ label: page.label, ...entry });
      }

      // 回到默认页，确认状态稳定。
      const defaultNav = findNav(expectedPages.find((page) => page.id === expectedDefaultId)?.label || '首页');
      if (defaultNav) defaultNav.click();
      await waitFor(() => document.querySelector('#page-' + expectedDefaultId + '.active'));

      const subtitle = visited.find((entry) => entry.label === '字幕处理');
      let subtitlePanes = 0;
      let subtitlePagePresent = Boolean(document.querySelector('#page-subtitle'));
      if (expectSubtitle) {
        if (!subtitle) throw new Error('字幕功能在位但导航/页面缺失');
        const nav = findNav('字幕处理');
        nav.click();
        const pageNode = await waitFor(() => document.querySelector('#page-subtitle.active'));
        subtitlePanes = pageNode ? pageNode.querySelectorAll('.seg-item').length : 0;
        // 字幕页有懒加载分段，给 5 段渲染留时间。
        if (subtitlePanes < 5) {
          await sleep(600);
          const again = document.querySelector('#page-subtitle.active');
          subtitlePanes = again ? again.querySelectorAll('.seg-item').length : subtitlePanes;
        }
      } else if (subtitlePagePresent) {
        throw new Error('字幕功能已移出但 #page-subtitle 仍存在');
      }

      let settingsCards = 0;
      let settingsPasswords = 0;
      let settingsError = '';
      let settingsEntries = 0;
      const settingsNav = findNav('设置');
      if (settingsNav) {
        settingsNav.click();
        const homeNode = await waitFor(() => {
          const node = document.querySelector('#page-settings.active .stg-entry-grid');
          return node || null;
        }, 8000);
        if (homeNode) {
          settingsEntries = homeNode.querySelectorAll('.stg-entry').length;
          homeNode.querySelector('.stg-entry')?.click();
          const page = await waitFor(() => {
            const node = document.querySelector('#page-settings.active');
            if (!node) return null;
            if (node.querySelector('.stg-card') || node.querySelector('.stg-service-error')) return node;
            return null;
          }, 8000);
          if (page) {
            settingsCards = page.querySelectorAll('.stg-card').length;
            settingsPasswords = page.querySelectorAll('input[type="password"]').length;
            const error = page.querySelector('.stg-service-error');
            settingsError = error ? error.textContent.trim() : '';
          }
        }
      }

      // panel 断言（可选）：宿主导航在位时逐个检查 [data-panel-slot]。
      const panelHostLabel = ${JSON.stringify(PANEL_HOST_LABEL)};
      const panelPresent = ${JSON.stringify(PANEL_PRESENT)};
      const panelAbsent = ${JSON.stringify(PANEL_ABSENT)};
      const panel = { hostLabel: panelHostLabel, hostActive: false, present: [], absent: [] };
      if (panelHostLabel) {
        const hostNav = findNav(panelHostLabel);
        if (hostNav) {
          hostNav.click();
          const hostId = (expectedPages.find((page) => page.label === panelHostLabel) || {}).id || '';
          const hostPage = await waitFor(() => document.querySelector('#page-' + hostId + '.active'), 6000);
          if (hostPage) {
            panel.hostActive = true;
            for (const slot of panelPresent) {
              panel.present.push({ slot, found: Boolean(hostPage.querySelector('[data-panel-slot="' + slot + '"]')) });
            }
            for (const slot of panelAbsent) {
              panel.absent.push({ slot, found: Boolean(hostPage.querySelector('[data-panel-slot="' + slot + '"]')) });
            }
          }
        }
      }

      return {
        expectedNav,
        expectedDefaultId,
        expectHome,
        expectSubtitle,
        startLabels,
        startupId,
        homePresent,
        homeQuickNow,
        quickVisited,
        visited,
        subtitlePanes,
        subtitlePagePresent,
        settingsEntries,
        settingsCards,
        settingsPasswords,
        settingsError,
        panel
      };
    })()`)

    const failures = []
    if (result.startLabels.length !== expectedNav.length) {
      failures.push('导航数量=' + result.startLabels.length + '，期望 ' + expectedNav.length)
    }
    if (JSON.stringify(result.startLabels) !== JSON.stringify(expectedNav)) {
      failures.push('导航顺序不一致：' + JSON.stringify(result.startLabels))
    }
    if (result.expectHome && result.startLabels.includes('首页') !== true) {
      failures.push('home 在位但导航没有「首页」')
    }
    if (!result.expectHome && result.startLabels.includes('首页')) {
      failures.push('home 移出但导航仍有「首页」')
    }
    if (result.visited.length !== expectedPages.length) {
      failures.push('导航点击覆盖=' + result.visited.length + '/' + expectedPages.length)
    }
    for (const entry of result.visited) {
      if (!entry.id) failures.push('导航「' + entry.label + '」没有激活页面')
      else if (entry.textLength < 20) failures.push('页面「' + entry.label + '」内容过短：' + entry.textLength)
    }
    if (result.expectHome) {
      if (result.quickVisited.length !== expectedQuick.length) {
        failures.push('快捷入口点击覆盖=' + result.quickVisited.length + '/' + expectedQuick.length)
      }
      for (const entry of result.quickVisited) {
        if (!entry.id) failures.push('快捷入口「' + entry.label + '」没有页面')
        else if (entry.textLength < 20) failures.push('快捷入口「' + entry.label + '」页面内容过短')
      }
    } else {
      if (result.homePresent) failures.push('home 移出但 #page-home 仍存在')
      if (result.homeQuickNow !== 0) failures.push('home 移出但快捷入口仍存在')
    }
    if (result.expectSubtitle) {
      if (!result.subtitlePagePresent) failures.push('字幕功能在位但 #page-subtitle 不存在')
      if (result.subtitlePanes !== 3) failures.push('字幕页分段=' + result.subtitlePanes + '，期望 3')
    } else {
      if (result.subtitlePagePresent) failures.push('字幕功能移出但 #page-subtitle 仍存在')
      if (result.subtitlePanes !== 0) failures.push('字幕功能移出但仍有 ' + result.subtitlePanes + ' 个分段')
    }
    if (result.settingsEntries !== 6) failures.push('设置入口=' + result.settingsEntries + '，期望 6')
    if (result.settingsCards < 1) failures.push('设置详情分组卡=' + result.settingsCards + '，期望至少 1')
    if (result.settingsPasswords < 1) failures.push('设置密码框少于 1：' + result.settingsPasswords)
    if (result.settingsError) failures.push('设置服务错误态：' + result.settingsError.slice(0, 160))

    // panel 断言（缺省 PANEL_HOST 为空时整段跳过，不影响既有口径）
    if (PANEL_HOST) {
      const panel = result.panel || { hostActive: false, present: [], absent: [] }
      if (!panel.hostActive) {
        if (PANEL_PRESENT.length) {
          failures.push(`宿主 ${PANEL_HOST} 导航/页面不在位，但期望板块 [${PANEL_PRESENT.join(', ')}] 存在`)
        }
      } else {
        for (const entry of panel.present) {
          if (!entry.found) failures.push(`宿主页缺少 [data-panel-slot="${entry.slot}"]`)
        }
        for (const entry of panel.absent) {
          if (entry.found) failures.push(`宿主页仍存在本应缺席的 [data-panel-slot="${entry.slot}"]`)
        }
      }
    }

    const summary = {
      expectHome: result.expectHome,
      expectSubtitle: result.expectSubtitle,
      navCount: result.startLabels.length,
      navLabels: result.startLabels,
      startupId: result.startupId,
      homePresent: result.homePresent,
      quickCount: result.quickVisited.length,
      quickPages: result.quickVisited.map((entry) => entry.id),
      visited: result.visited.map((entry) => entry.id),
      subtitlePanes: result.subtitlePanes,
      settingsCards: result.settingsCards,
      settingsPasswords: result.settingsPasswords,
      panelHost: PANEL_HOST || null,
      panelHostActive: result.panel ? result.panel.hostActive : null,
      panelPresent: result.panel ? result.panel.present : [],
      panelAbsent: result.panel ? result.panel.absent : []
    }
    if (failures.length) finish(3, failures.join('\n') + '\n' + JSON.stringify(summary))
    else finish(0, JSON.stringify(summary))
  } catch (error) {
    finish(3, '执行断言失败：' + (error && error.message ? error.message : error))
  }
})

