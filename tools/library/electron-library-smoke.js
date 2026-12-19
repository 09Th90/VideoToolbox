// @version 4.24.0

/**
 * Round8 A-2 视频库 Electron 冒烟（只测本页，不动 editor / live 既有检查脚本）。
 *
 * 隔离口径与 tools/editor/lib/electron-harness.js 一致：临时 userData + 临时数据根，
 * 学习库 / 真实用户配置零写入。流程：
 *   1. 起隔离 Electron，进「视频库」页；
 *   2. %TEMP% fixture 目录放 2 个 ffmpeg lavfi 真视频，回填目录并点「刷新」；
 *   3. 断言条目数 = 2、缩略图 <img> 存在且 naturalWidth > 0；
 *   4. 空目录文案「该文件夹下没有找到视频文件」；
 *   5. 不存在目录 → dir-not-found 文案；
 *   6. consoleErrors = 0；退出前快照活动资源 / python / ffmpeg 进程残留。
 *
 * 运行（先 npm run build）：npm run test:library:smoke
 * 输出 sidecar：docs/round8/logs/a-2-library-smoke-sidecar.json
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { app, BrowserWindow } = require('electron')

const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, 'engine')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const FFMPEG = path.join(PYTHON_ROOT, 'tools', 'ffmpeg.exe')
const LOG_DIR = path.join(ROOT, 'docs', 'round8', 'logs')
fs.mkdirSync(LOG_DIR, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ------------------------------------------------------------------
// 隔离：临时 userData + 临时数据根，学习库 / 真实用户配置零写入
// ------------------------------------------------------------------
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-lib-'))
const FIX_VID = path.join(TEMP_ROOT, 'videos')
const FIX_EMPTY = path.join(TEMP_ROOT, 'empty')
const FIX_MISSING = path.join(TEMP_ROOT, 'does-not-exist-' + Date.now())

app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'calib_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE
process.env.PYTHONUTF8 = '1'
process.env.PYTHONIOENCODING = 'utf-8'

function makeVideo(file) {
  const result = spawnSync(FFMPEG, [
    '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1.5',
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file
  ], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
  if (result.status !== 0) throw new Error(`ffmpeg 生成夹具失败：${(result.stderr || '').slice(-400)}`)
}

fs.mkdirSync(FIX_VID, { recursive: true })
fs.mkdirSync(FIX_EMPTY, { recursive: true })
makeVideo(path.join(FIX_VID, 'clip-a.mp4'))
makeVideo(path.join(FIX_VID, 'clip-b.mp4'))

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const report = {
  tag: 'library-smoke',
  startedAt: new Date().toISOString(),
  paths: { PYTHON_ROOT, PYTHON_EXE, FFMPEG },
  fixtures: { videos: FIX_VID, empty: FIX_EMPTY, missing: FIX_MISSING },
  checks: {},
  consoleErrors: [],
  residual: null,
  problems: [],
  finishedAt: null
}

function record(name, status, detail) {
  report.checks[name] = { status, ...(detail ? { detail } : {}) }
  console.log(`[${status}] ${name}${detail ? ' ' + JSON.stringify(detail) : ''}`)
}

function persistSidecar() {
  fs.writeFileSync(
    path.join(LOG_DIR, 'a-2-library-smoke-sidecar.json'),
    JSON.stringify(report, null, 2)
  )
}

const PROCESS_NAMES = ['python.exe', 'pythonw.exe', 'ffmpeg.exe', 'mpv.exe']

/** 一次性 CLI 入口（agent_cli / library / subtitle 壳与服务脚本）。 */
const CLI_ENTRY_MARKERS = ['agent_cli.py', '_library_cli.py', '_library_service.py', '_subtitle_cli.py', '_subtitle_service.py']

/** 按命令行归属判定：常驻 daemon / 一次性 cli / 媒体进程 / 未知。 */
function attributeProcess(name, cmdline) {
  const c = (cmdline || '').toLowerCase()
  if (c.includes('_pipeline_daemon.py')) return 'pipeline-daemon'
  if (c.includes('_player_daemon.py')) return 'player-daemon'
  if (CLI_ENTRY_MARKERS.some((m) => c.includes(m))) return 'python-cli'
  if (/ffmpeg\.exe/i.test(name)) return 'ffmpeg'
  if (/mpv\.exe/i.test(name)) return 'mpv'
  return 'unknown'
}

/**
 * 结构化枚举 python / pythonw / ffmpeg / mpv 进程（pid + 命令行 + 归属）。
 * 优先 PowerShell CIM 取 CommandLine；失败时退回 tasklist（无命令行，归属 unknown）。
 */
function enumerateProcesses() {
  const filter = PROCESS_NAMES.map((n) => `Name='${n}'`).join(' OR ')
  const ps = `Get-CimInstance Win32_Process -Filter "${filter}" | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`
  const out = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000
  })
  const text = (out.stdout || '').trim()
  let list = []
  if (text && out.status === 0) {
    try {
      const parsed = JSON.parse(text)
      list = Array.isArray(parsed) ? parsed : [parsed]
    } catch { list = [] }
  }
  if (list.length === 0) {
    // 退回 tasklist：仅名字 + pid，命令行缺失，归属记 unknown。
    const tasklist = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
    const lines = (tasklist.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /python|ffmpeg|mpv/i.test(l))
    for (const line of lines) {
      const cols = line.split('","').map((c) => c.replace(/^"|"$/g, ''))
      list.push({ ProcessId: Number(cols[1]), Name: cols[0], CommandLine: '' })
    }
  }
  return list
    .map((p) => {
      const name = String(p.Name || '')
      const cmdline = String(p.CommandLine || '')
      return { pid: Number(p.ProcessId), name, cmdline, attribution: attributeProcess(name, cmdline) }
    })
    .filter((p) => Number.isInteger(p.pid) && p.pid > 0)
    .sort((a, b) => a.pid - b.pid)
}

/** 活动资源 + 结构化进程快照（保留 pythonLikeProcs 旧字段兼容既有报告口径）。 */
function residualSnapshot() {
  let activeResources = []
  try {
    activeResources = process.getActiveResourcesInfo().map((r) => (typeof r === 'string' ? r : (r && r.type) || String(r)))
  } catch { /* 旧 Electron 无此 API */ }
  const processes = enumerateProcesses()
  const pythonLikeProcs = processes.map((p) => `"${p.name}","${p.pid}","${p.attribution}"`)
  return {
    activeResources,
    timeouts: activeResources.filter((t) => t === 'Timeout').length,
    processes,
    pythonLikeProcs
  }
}

/** 启动前基线：既存外部进程按 pid 排除，命令行入日志便于追溯。 */
const baselineSnapshot = residualSnapshot()
const baselineProcs = baselineSnapshot.processes
const baselinePids = new Set(baselineProcs.map((p) => p.pid))
console.log('[baseline] 既存进程：' + JSON.stringify(baselineProcs.map((p) => ({
  pid: p.pid, name: p.name, attribution: p.attribution, cmdline: p.cmdline.slice(0, 180)
}))))

/** 轮询等待指定归属的进程退出；超时返回仍存活清单（不强制杀进程）。 */
async function waitProcessesGone(kinds, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let remain = []
  while (Date.now() < deadline) {
    remain = enumerateProcesses().filter((p) => kinds.includes(p.attribution))
    if (remain.length === 0) return { gone: true, remain: [], label }
    await sleep(150)
  }
  return { gone: false, remain, label }
}

/** 经渲染层 IPC 下发 pipeline.quit，走应用自己的 daemon 收口路径（bye 干净退出）。 */
async function shutdownDaemon(win) {
  try {
    await evalJs(win, `(async () => {
      if (window.api && typeof window.api.pipelineCommand === 'function') {
        return await window.api.pipelineCommand({ op: 'pipeline.quit' })
      }
      return null
    })()`)
  } catch (error) {
    report.problems.push('pipeline.quit 调用异常（忽略，以进程轮询为准）：' + String(error && error.message || error))
  }
}

// ------------------------------------------------------------------
// 渲染层探针
// ------------------------------------------------------------------
async function evalJs(win, js) {
  return win.webContents.executeJavaScript(js)
}

async function snapLibrary(win) {
  return evalJs(win, `(() => {
    const page = document.querySelector('#page-library');
    const cards = Array.from(document.querySelectorAll('.lb-card'));
    const imgs = cards.map((c) => {
      const i = c.querySelector('img.lb-thumb-img');
      return i ? { complete: i.complete, naturalWidth: i.naturalWidth, srcPrefix: i.src.slice(0, 24) } : null;
    });
    const empty = document.querySelector('.lb-empty');
    const notice = document.querySelector('.lb-notice');
    const input = document.querySelector('#page-library .lb-input');
    return {
      present: !!page,
      cardCount: cards.length,
      imgs,
      emptyText: empty ? empty.textContent.trim() : null,
      noticeText: notice ? notice.textContent.trim() : null,
      inputValue: input ? input.value : null
    };
  })()`)
}

async function setFolderAndRefresh(win, dir) {
  await evalJs(win, `(() => {
    const input = document.querySelector('#page-library .lb-input');
    if (!input) throw new Error('找不到目录输入框');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(dir)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = Array.from(document.querySelectorAll('#page-library .lb-btn'))
      .find((b) => /刷新/.test(b.textContent || ''));
    if (!btn) throw new Error('找不到「刷新」按钮');
    btn.click();
  })()`)
}

/** 扫描中态观察标记（scanning 为瞬态，命中即记，不作硬性断言）。 */
const scanningSeen = { value: false }

async function waitFor(win, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await snapLibrary(win)
    if (predicate(last)) return last
    if (last.emptyText && /正在扫描/.test(last.emptyText)) scanningSeen.value = true
    await sleep(100)
  }
  throw new Error(`等待超时：${label}（最后状态：${JSON.stringify(last)}）`)
}

let finished = false
let exitCode = 0

/** 硬截止看门狗：超时未收口直接 exit 1，禁止「日志 0 字节 + 退出码 0」假绿。 */
const HARD_DEADLINE_MS = 150_000
const watchdog = setTimeout(() => {
  if (!finished) finish(2, '看门狗：超过硬截止仍未结束，sidecar 未正常落盘。')
}, HARD_DEADLINE_MS)
watchdog.unref?.()

function finish(code, info) {
  if (finished) return
  finished = true
  clearTimeout(watchdog)
  exitCode = code
  report.finishedAt = new Date().toISOString()
  report.residual = residualSnapshot()
  try { persistSidecar() } catch (error) {
    console.error('sidecar 落盘失败：' + String(error && error.stack || error))
  }
  console.log(`\n=== LIBRARY SMOKE ${code === 0 ? 'PASS' : 'FAIL'} exit=${code} ===`)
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

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) { finish(2, '主进程未创建窗口'); return }

  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) report.consoleErrors.push({ level, message: String(message) })
  })
  win.webContents.on('preload-error', (_e, _p, error) => report.consoleErrors.push({ level: 3, message: 'preload: ' + String(error) }))
  win.webContents.on('render-process-gone', (_e, details) => {
    report.consoleErrors.push({ level: 3, message: 'render-gone: ' + details.reason })
    finish(2, '渲染进程崩溃：' + details.reason)
  })

  await sleep(600)

  try {
    // 1. 进视频库页
    await evalJs(win, `(() => {
      const nav = Array.from(document.querySelectorAll('.nav-item')).find((n) => n.textContent.trim() === '视频库');
      if (!nav) throw new Error('找不到导航：视频库');
      nav.click();
    })()`)
    await sleep(300)
    const pageReady = await waitFor(win, (s) => s.present, 10000, '#page-library 挂载')
    if (!pageReady.present) throw new Error('#page-library 未挂载')
    record('page-mounted', 'pass', { present: true })

    // 2. preload 三通道方法已暴露
    const apiShape = await evalJs(win, `(() => ({
      libraryScan: typeof window.api?.libraryScan,
      libraryThumbs: typeof window.api?.libraryThumbs,
      shellOpen: typeof window.api?.shellOpen
    }))()`)
    const apiOk = apiShape.libraryScan === 'function' && apiShape.libraryThumbs === 'function' && apiShape.shellOpen === 'function'
    if (!apiOk) throw new Error('preload 三通道方法缺失：' + JSON.stringify(apiShape))
    record('api-bridge', 'pass', apiShape)

    // 3. 真视频目录扫描：2 条目 + 缩略图 naturalWidth > 0
    await setFolderAndRefresh(win, FIX_VID)
    const scanned = await waitFor(
      win,
      (s) => s.cardCount === 2,
      30000,
      '扫描出 2 个视频条目'
    )
    record('scan-count', 'pass', { cardCount: scanned.cardCount, scanningObserved: scanningSeen.value })

    const thumbs = await waitFor(
      win,
      (s) => s.imgs.length === 2 && s.imgs.every((i) => i && i.complete && i.naturalWidth > 0),
      30000,
      '两张缩略图解码完成且 naturalWidth > 0'
    )
    const widths = thumbs.imgs.map((i) => i && i.naturalWidth)
    record('thumbs', 'pass', { naturalWidths: widths, allLoaded: thumbs.imgs.every((i) => i && i.complete && i.naturalWidth > 0) })

    // 4. 空目录文案
    await setFolderAndRefresh(win, FIX_EMPTY)
    const empty = await waitFor(
      win,
      (s) => /该文件夹下没有找到视频文件/.test(s.emptyText || ''),
      15000,
      '空目录文案'
    )
    record('empty-dir', 'pass', { emptyText: empty.emptyText })

    // 5. 不存在目录 → dir-not-found 文案
    await setFolderAndRefresh(win, FIX_MISSING)
    const missing = await waitFor(
      win,
      (s) => /不存在/.test(s.noticeText || '') || /不存在/.test(s.emptyText || ''),
      15000,
      '目录不存在提示'
    )
    record('dir-not-found', 'pass', { noticeText: missing.noticeText, emptyText: missing.emptyText })

    // 5b. tool-missing（注入缝指向不存在 ffprobe）→ failed 态：标题「扫描失败」
    process.env.VT_LIB_FFPROBE = path.join(TEMP_ROOT, 'no-ffprobe.exe')
    await setFolderAndRefresh(win, FIX_VID)
    const failedState = await waitFor(
      win,
      (s) => /扫描失败/.test(s.noticeText || '') || /扫描失败/.test(s.emptyText || ''),
      15000,
      'tool-missing 扫描失败态'
    )
    record('scan-failed', 'pass', { noticeText: failedState.noticeText, emptyText: failedState.emptyText })
    delete process.env.VT_LIB_FFPROBE

    // 6. console 错误收口
    const liveErrors = await evalJs(win, `window.__liveErrors || []`).catch(() => [])
    const realErrors = report.consoleErrors.filter((e) => !/Unable to preventDefault/i.test(String(e.message)))
    record('console-errors', realErrors.length === 0 && liveErrors.length === 0 ? 'pass' : 'red', {
      real: realErrors,
      liveErrors
    })

    // 6b. 显式走应用关停路径后再做残留快照：
    //     先经渲染层 IPC quit 常驻 daemon（≤8s 轮询退出），再等一次性 python-cli
    //     自然 idle 退出（≤10s）；快照时点晚于关停，避免把未收口的常驻进程误判为泄漏。
    await shutdownDaemon(win)
    const daemonWait = await waitProcessesGone(['pipeline-daemon', 'player-daemon'], 8000, '常驻 daemon 退出')
    const cliWait = await waitProcessesGone(['python-cli'], 10000, 'python-cli 一次性子进程退出')

    report.residual = residualSnapshot()
    const leaked = report.residual.processes.filter((p) => !baselinePids.has(p.pid))
    record('residual-process', leaked.length === 0 ? 'pass' : 'red', {
      baseline: baselineProcs,
      after: report.residual.processes,
      leaked,
      daemonWait,
      cliWait,
      activeResources: report.residual.activeResources
    })

    persistSidecar()
    const failedChecks = Object.values(report.checks).filter((c) => c.status === 'red')
    finish(failedChecks.length ? 1 : 0, JSON.stringify({
      checks: Object.fromEntries(Object.entries(report.checks).map(([k, v]) => [k, v.status])),
      cardCount: scanned.cardCount,
      naturalWidths: widths,
      consoleErrors: realErrors.length
    }, null, 2))
  } catch (error) {
    report.problems.push(String(error && error.stack || error))
    persistSidecar()
    finish(2, '视频库冒烟异常：' + report.problems[report.problems.length - 1])
  }
}).catch((error) => {
  report.problems.push(String(error && error.stack || error))
  finish(2, '冒烟未进入 whenReady：' + report.problems[report.problems.length - 1])
})

app.on('window-all-closed', () => app.exit(finished ? exitCode : 2))
process.on('SIGINT', () => app.exit(0))
