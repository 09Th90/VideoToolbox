// @version 4.22.5

/**
 * B-3 流水线三态截图 + 7 页导航截图（隔离 Electron；仿 tools/library/electron-library-shots.js）。
 *
 * 双角色：
 *  - 父角色（未带 PIPELINE_SHOT_MODE）：按顺序为 4 个模式各起一次
 *    Electron 子进程（success / empty / failed / nav），汇总 sidecar；任一非零即红。
 *  - 子角色（electron 拉起，PIPELINE_SHOT_MODE 指定模式）：临时 userData + 临时数据根，
 *    真 daemon 加载夹具状态文件；成功 / 空态用真实 Python 根，失败态把 Python 根指向
 *    不存在的临时目录；截图落 docs/round8/spike-shots/，指标落 sidecar JSON。
 *
 * 三态口径（ADR D8 / D10，禁止 --fake-stages 与演示文案）：
 *  - success：临时数据根预置夹具状态文件（1 条 done 任务，8 阶段全 done），真 daemon
 *    加载渲染任务卡与全绿阶段轨；不触发任何阶段执行。
 *  - empty：临时数据根无状态文件；看到空态引导（添加链接 / 立即扫描）。
 *  - failed：Python 根指向不存在目录；如实展示失败原因 + 重试按钮，不伪造 ready。
 *  - nav：首页常态，截 7 页导航。
 *
 * 运行：npm run build && electron tools/pipeline/electron-pipeline-shots.js
 * （父角色也可直接 node tools/pipeline/electron-pipeline-shots.js）
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, 'engine')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const SHOT_DIR = path.join(ROOT, 'docs', 'round8', 'spike-shots')
const LOG_DIR = path.join(ROOT, 'docs', 'round8', 'logs')
fs.mkdirSync(SHOT_DIR, { recursive: true })
fs.mkdirSync(LOG_DIR, { recursive: true })

const MODES = ['success', 'empty', 'failed', 'nav']
const SHOT_FILES = {
  success: 'b-3-pipeline-success.png',
  empty: 'b-3-pipeline-empty.png',
  failed: 'b-3-pipeline-failed.png',
  nav: 'b-3-pipeline-nav.png'
}

function electronBin() {
  const direct = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  if (fs.existsSync(direct)) return direct
  return 'electron'
}

/* ------------------------------------------------------------------ *
 * 父角色：逐模式拉起 Electron 子进程并汇总（以 PIPELINE_SHOT_MODE 区分父子；
 * 包脚本经 electron 启动，父角色同样跑在 Electron 运行时内，不能用 versions.electron 判定）。
 * ------------------------------------------------------------------ */
if (!process.env.PIPELINE_SHOT_MODE) {
  const childScript = __filename
  const aggregate = { startedAt: new Date().toISOString(), shots: [], problems: [], finishedAt: null }
  let failed = false

  for (const mode of MODES) {
    console.log(`\n=== 截图模式：${mode} ===`)
    const sidecarPath = path.join(LOG_DIR, `b-3-pipeline-shots-${mode}.json`)
    if (fs.existsSync(sidecarPath)) fs.rmSync(sidecarPath, { force: true })
    const result = spawnSync(electronBin(), [childScript], {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, PIPELINE_SHOT_MODE: mode, B3_SIDECAR: sidecarPath }
    })
    const stdout = result.stdout || ''
    const stderr = result.stderr || ''
    console.log(stdout.trim())
    if (stderr.trim()) console.error(stderr.trim())
    if (result.status !== 0) {
      failed = true
      aggregate.problems.push(`${mode}: 子进程退出码 ${result.status}`)
      continue
    }
    try {
      const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
      aggregate.shots.push(sidecar)
    } catch (error) {
      failed = true
      aggregate.problems.push(`${mode}: sidecar 读取失败 ${String(error)}`)
    }
  }

  aggregate.finishedAt = new Date().toISOString()
  fs.writeFileSync(path.join(LOG_DIR, 'b-3-pipeline-shots-sidecar.json'), JSON.stringify(aggregate, null, 2))
  if (failed) {
    console.error('\n[RED] pipeline 截图存在失败模式：' + JSON.stringify(aggregate.problems, null, 2))
    process.exit(1)
  }
  console.log('\n[GREEN] pipeline 4 张截图全部落盘：' + aggregate.shots.map((s) => `${s.mode} ${s.width}x${s.height} ${s.bytes}B`).join(' | '))
  process.exit(0)
}

/* ------------------------------------------------------------------ *
 * 子角色：单模式 Electron 内执行
 * ------------------------------------------------------------------ */
const { app, BrowserWindow } = require('electron')

const MODE = (process.env.PIPELINE_SHOT_MODE || '').trim()
if (!MODES.includes(MODE)) {
  console.error('缺少 / 非法 PIPELINE_SHOT_MODE：' + MODE)
  process.exit(2)
}
const SIDECAR_PATH = (process.env.B3_SIDECAR || path.join(LOG_DIR, `b-3-pipeline-shots-${MODE}.json`)).trim()

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), `vt-pipe-shots-${MODE}-`))
const DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
fs.mkdirSync(path.join(DATA_ROOT, 'data'), { recursive: true })
fs.mkdirSync(path.join(DATA_ROOT, 'userData'), { recursive: true })
fs.mkdirSync(path.join(TEMP_ROOT, 'downloads'), { recursive: true })
fs.writeFileSync(
  path.join(DATA_ROOT, 'userData', 'settings.json'),
  JSON.stringify({ dirs: { download: path.join(TEMP_ROOT, 'downloads') } }),
  'utf8'
)

// 失败态：Python 根指向不存在的临时目录；其余模式用真实 Python 根。
const FAKE_ROOT = path.join(TEMP_ROOT, 'no-such-python-root')
const USE_REAL_PYTHON = MODE !== 'failed'

app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = DATA_ROOT
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'calib_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
process.env.VT_PYTHON_ROOT = USE_REAL_PYTHON ? PYTHON_ROOT : FAKE_ROOT
if (USE_REAL_PYTHON) {
  process.env.VT_PYTHON_EXE = PYTHON_EXE
} else {
  process.env.VT_PIPELINE_SERVICE_ENTRY = path.join(FAKE_ROOT, '_pipeline_daemon.py')
}
process.env.PYTHONUTF8 = '1'
process.env.PYTHONIOENCODING = 'utf-8'

/** 成功态夹具：1 条 done 任务，8 阶段全 done；out 留空避免加载时产物回退。 */
function writeSuccessFixture() {
  const now = Date.now() / 1000
  const chain = ['download', 'merge', 'transcribe', 'translate', 'calib1', 'calib2', 'publish', 'package']
  const stages = {}
  chain.forEach((key, index) => {
    stages[key] = { state: 'done', error: '', reason: '', out: '', ts: now - 3600 + index * 120 }
  })
  const state = {
    version: 1,
    saved: now,
    auto: false,
    ai_calib: true,
    workers: 3,
    dismissed: {},
    jobs: {
      'job-b3-fixture-001': {
        id: 'job-b3-fixture-001',
        name: '【鸣潮】3.0 PV · 字幕全流程',
        dir: path.join(TEMP_ROOT, 'downloads'),
        video: 'mingchao-3.0-pv.mp4',
        kind: 'link',
        url: 'https://example.invalid/mingchao-3.0-pv.mp4',
        chain,
        files: {},
        created: now - 3600,
        status: '已完成',
        bootstrap: false,
        stages
      }
    }
  }
  fs.writeFileSync(path.join(DATA_ROOT, 'data', 'pipeline_state.json'), JSON.stringify(state, null, 2), 'utf8')
}

if (MODE === 'success') writeSuccessFixture()

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const report = {
  mode: MODE,
  fixture: { tempRoot: TEMP_ROOT, dataRoot: DATA_ROOT, pythonRoot: USE_REAL_PYTHON ? PYTHON_ROOT : FAKE_ROOT },
  file: null,
  width: null,
  height: null,
  bytes: null,
  consoleErrors: [],
  observed: null,
  problems: [],
  startedAt: new Date().toISOString(),
  finishedAt: null
}

let finished = false
let exitCode = 0

function persistSidecar() {
  fs.writeFileSync(SIDECAR_PATH, JSON.stringify(report, null, 2), 'utf8')
}

function finish(code, info) {
  if (finished) return
  finished = true
  exitCode = code
  report.finishedAt = new Date().toISOString()
  try { persistSidecar() } catch (error) { console.error('sidecar 落盘失败：' + String(error)) }
  console.log(`\n=== PIPELINE SHOT ${MODE} ${code === 0 ? 'PASS' : 'FAIL'} exit=${code} ===`)
  if (info) console.log(info)
  try { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch { /* ignore */ }
  app.exit(code)
}

process.on('unhandledRejection', (error) => {
  report.problems.push('unhandledRejection: ' + String(error && error.stack || error))
  finish(2, report.problems[report.problems.length - 1])
})
process.on('uncaughtException', (error) => {
  report.problems.push('uncaughtException: ' + String(error && error.stack || error))
  finish(2, report.problems[report.problems.length - 1])
})

async function evalJs(win, js) { return win.webContents.executeJavaScript(js) }

async function waitFor(win, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await evalJs(win, `(() => {
      const page = document.querySelector('#page-pipeline');
      const cards = document.querySelectorAll('#page-pipeline .pp-card').length;
      const empty = document.querySelector('#page-pipeline .pp-empty');
      const emptyLine = document.querySelector('#page-pipeline .pp-empty-line');
      const banner = document.querySelector('#page-pipeline .pp-banner');
      const dots = Array.from(document.querySelectorAll('#page-pipeline .pp-dot'));
      const doneDots = dots.filter((d) => /\\bdone\\b/.test(d.className)).length;
      const retry = Array.from(document.querySelectorAll('#page-pipeline .pp-empty button')).some((b) => /重试连接/.test(b.textContent || ''));
      const scan = Array.from(document.querySelectorAll('#page-pipeline button')).some((b) => /刷新任务/.test(b.textContent || ''));
      return {
        present: Boolean(page),
        active: Boolean(page && page.classList.contains('active')),
        cards,
        emptyTitle: empty ? empty.querySelector('.pp-empty-title')?.textContent.trim() : null,
        emptyText: empty ? empty.querySelector('.pp-empty-text')?.textContent.trim() : null,
        emptyLine: emptyLine ? emptyLine.textContent.trim() : null,
        bannerText: banner ? banner.textContent.trim() : null,
        dots: dots.length,
        doneDots,
        retry,
        scan
      };
    })()`)
    if (predicate(last)) return last
    await sleep(100)
  }
  throw new Error(`等待超时：${label}（最后状态：${JSON.stringify(last)}）`)
}

async function capture(win, file) {
  await sleep(500)
  const image = await win.webContents.capturePage()
  const png = image.toPNG()
  const out = path.join(SHOT_DIR, file)
  fs.writeFileSync(out, png)
  const size = image.getSize()
  report.file = path.relative(ROOT, out)
  report.width = size.width
  report.height = size.height
  report.bytes = png.length
  console.log(`shot ${file} ${size.width}x${size.height} ${png.length}B`)
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) { finish(2, '主进程未创建窗口'); return }

  win.setSize(1360, 900)
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) report.consoleErrors.push(String(message))
    else console.log(`[renderer:${level}] ${String(message)}`)
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    report.consoleErrors.push('render-gone: ' + details.reason)
    finish(2, '渲染进程崩溃：' + details.reason)
  })

  await sleep(600)

  try {
    if (MODE === 'nav') {
      const nav = await evalJs(win, `(() => {
        const items = Array.from(document.querySelectorAll('.nav-item')).map((n) => n.textContent.trim());
        return { count: items.length, items };
      })()`)
      report.observed = nav
      if (nav.count !== 10) throw new Error(`导航数=${nav.count}，期望 10：${JSON.stringify(nav.items)}`)
      await capture(win, SHOT_FILES.nav)
    } else {
      await evalJs(win, `(() => {
        const nav = Array.from(document.querySelectorAll('.nav-item')).find((n) => n.textContent.trim() === '流水线');
        if (nav) nav.click();
      })()`)
      await sleep(300)

      if (MODE === 'success') {
        const observed = await waitFor(win, (s) => s.present && s.active && s.cards >= 1 && s.doneDots === 8, 20000, '成功态：任务卡 + 8 阶段全绿')
        report.observed = observed
        await sleep(800)
        await capture(win, SHOT_FILES.success)
      } else if (MODE === 'empty') {
        const observed = await waitFor(win, (s) => s.present && s.active && s.cards === 0 && /暂无任务/.test(s.emptyLine || ''), 20000, '空态引导')
        report.observed = observed
        await capture(win, SHOT_FILES.empty)
      } else if (MODE === 'failed') {
        const observed = await waitFor(win, (s) => s.present && s.active && /流水线守护不可用/.test(s.bannerText || '') && s.scan, 20000, '失败态原因 + 重试入口')
        report.observed = observed
        await capture(win, SHOT_FILES.failed)
      }
    }

    // 禁止演示 / mock 文案出现在截图页面。
    const bodyText = await evalJs(win, `document.body.innerText`)
    const mockHits = (bodyText.match(/mock|PIPELINE_JOBS|PIPE_LOGS|演示数据|示例任务/g) || [])
    report.observed = report.observed || {}
    report.observed.mockTextHits = mockHits
    if (mockHits.length) throw new Error('截图出现演示/mock 文案：' + JSON.stringify(mockHits))

    if (report.consoleErrors.length) finish(1, 'consoleErrors: ' + JSON.stringify(report.consoleErrors))
    finish(0, JSON.stringify({ mode: MODE, width: report.width, height: report.height, bytes: report.bytes, observed: report.observed }))
  } catch (error) {
    report.problems.push(String(error && error.stack || error))
    finish(2, '截图异常：' + report.problems[report.problems.length - 1])
  }
}).catch((error) => {
  report.problems.push(String(error && error.stack || error))
  finish(2, '未进入 whenReady：' + report.problems[report.problems.length - 1])
})

app.on('window-all-closed', () => app.exit(finished ? exitCode : 2))
process.on('SIGINT', () => app.exit(0))
