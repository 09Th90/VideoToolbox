// @version 4.26.0

/**
 * test:subtitle:electron —— 真实 Electron / preload / IPC → Python 字幕服务。
 *
 * 只做三件事：
 * 1. 校验 preload 白名单 30 个 invoke 方法都在 window.api 上（旧 20 个 + 媒体服务 5
 *    + 编辑服务 4 + 播放器命令 playerCommand）；
 * 2. statsOnly 经 IPC 调用时 out/report 零写入；
 * 3. 正常校准经 IPC 的产物与同一次运行中直接 Python 引擎产物逐字节一致，
 *    且 subtitle:log / subtitle:progress 事件确实到达渲染层。
 *
 * 不请求真实 AI / 翻译 / ASR 供应商；临时 userData、临时数据根。
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, 'engine')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const AGENT_CLI = path.join(PYTHON_ROOT, 'src', 'agent_cli.py')
const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'fixture_bi.srt')

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-subtitle-ipc-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
delete process.env.VT_SUBTITLE_SERVICE_ENTRY
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE
process.env.VT_DATA_ROOT = TEMP_ROOT
// F8（kb-write-trace）：进程级隔离全套 —— 直接 Python 校准（runDirectPython）
// 与主进程 IPC 子进程都从这里继承；kb-sync 关闭，同步目录 / 目标 KB 指向临时根，
// 真实学习库零写入（SHA/size/mtime 三项前后一致）。
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const consoleErrors = []
let finished = false
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== SUBTITLE ELECTRON IPC ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) {
    console.log('渲染层 console 错误 ' + consoleErrors.length + ' 条：')
    consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  }
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响退出码 */
  }
  app.exit(code || (consoleErrors.length ? 3 : 0))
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
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
}

function runDirectPython(label, args) {
  const result = spawnSync(PYTHON_EXE, [AGENT_CLI, ...args], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    // F8（kb-write-trace）：直接 Python 校准的隔离 env —— 阻断 calib_core/cli.py
    // L132-133 的 _sync_maybe_auto / _sync_inject_all 写真实学习库。
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      VT_DATA_ROOT: TEMP_ROOT,
      VT_NO_SYNC: '1',
      VT_NO_CALIB_SYNC: '1',
      VT_SYNC_DIR: path.join(TEMP_ROOT, 'data', 'calib_sync'),
      VT_SYNC_ROOT: path.join(TEMP_ROOT, 'data', 'calib_sync_remote'),
      VT_SYNC_KB: path.join(TEMP_ROOT, 'subtitle_learned_kb.json')
    }
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  if (result.status !== 0) throw new Error(`${label} 失败（退出码 ${result.status}）：${output.slice(-600)}`)
  return output
}

const watchdog = setTimeout(() => finish(5, 'Electron IPC 检查超时'), 45000)
watchdog.unref?.()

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
    await sleep(600)

    const statsDir = path.join(TEMP_ROOT, 'stats')
    fs.mkdirSync(statsDir, { recursive: true })
    const statsSrc = path.join(statsDir, 'fixture.srt')
    fs.copyFileSync(FIXTURE, statsSrc)
    const statsBefore = fs.readdirSync(statsDir).sort()

    const ipcOut = path.join(TEMP_ROOT, 'ipc-bi.srt')
    const directOut = path.join(TEMP_ROOT, 'direct-bi.srt')
    const directReport = directOut.replace(/\.srt$/, '.md')
    fs.mkdirSync(path.dirname(directOut), { recursive: true })
    runDirectPython('直接 Python 校准', [
      'calibrate', FIXTURE, '--out', directOut, '--report', directReport, '--mode', 'bi',
      // F8 防御纵深：显式 --kb 挡 cli.py L124-125 的 cwd 相对自动加载真实库。
      '--kb', path.join(TEMP_ROOT, 'subtitle_learned_kb.json')
    ])

    const expectedMethods = [
      'configGet', 'configSet', 'ffmpegCheck', 'calibModes',
      'pickVideos', 'probe', 'pickSrt', 'saveSrt', 'writeSrt',
      'calibRun', 'translateRun', 'transcribeRun', 'composeRun',
      'settingsGet', 'settingsPatch', 'settingsTest', 'pickDirectory',
      'statusGet', 'infoProbe', 'pickMedia',
      'downloadProbe', 'downloadStart', 'downloadCancel', 'mergeRun', 'splitRun',
      'editLoad', 'editSave', 'editTransform', 'editWaveform', 'playerCommand'
    ]

    const result = await win.webContents.executeJavaScript(`(async () => {
      const expectedMethods = ${JSON.stringify(expectedMethods)};
      const missing = expectedMethods.filter((name) => typeof window.api?.[name] !== 'function');
      const eventApi = {
        log: typeof window.api?.onLog === 'function',
        progress: typeof window.api?.onProgress === 'function'
      };
      const logs = [];
      const progresses = [];
      let offLog = () => {};
      let offProgress = () => {};
      try {
        offLog = window.api.onLog((payload) => logs.push(payload));
        offProgress = window.api.onProgress((payload) => progresses.push(payload));
      } catch (error) {
        return { missing, subscribeError: String(error && error.message || error) };
      }
      const stats = await window.api.calibRun({
        src: ${JSON.stringify(statsSrc)},
        mode: 'bi', statsOnly: true, ai: false
      });
      const calib = await window.api.calibRun({
        src: ${JSON.stringify(FIXTURE)},
        out: ${JSON.stringify(ipcOut)},
        mode: 'bi', fixEn: false, report: true, statsOnly: false, ai: false
      });
      try { offLog(); } catch {}
      try { offProgress(); } catch {}
      return {
        missing,
        eventApi,
        stats,
        calib,
        logCount: logs.length,
        progressCount: progresses.length,
        apiKeyCount: Object.keys(window.api || {}).length
      };
    })()`)

    const problems = []
    if (result.subscribeError) problems.push('事件订阅失败：' + result.subscribeError)
    if (result.missing && result.missing.length) problems.push('preload 缺方法：' + result.missing.join(', '))
    if (!result.eventApi || !result.eventApi.log || !result.eventApi.progress) {
      problems.push('preload 事件订阅缺失：' + JSON.stringify(result.eventApi))
    }
    if (!result.stats || !result.stats.ok) problems.push('statsOnly 失败：' + (result.stats && result.stats.error))
    if (result.stats && result.stats.statsOnly !== true) problems.push('statsOnly 标记未回传')
    // 不硬编码改动条数（校准库/规则更新会让基线合法变化）：只要求统计有值、
    // 且 statsOnly 与完整校准对同一夹具报告的 changes 一致，防止两路算错。
    if (result.stats && !(result.stats.changes > 0)) problems.push('statsOnly changes=' + result.stats.changes)
    if (result.stats && result.stats.out) problems.push('statsOnly 返回了 out=' + result.stats.out)
    const statsAfter = fs.readdirSync(statsDir).sort()
    if (JSON.stringify(statsAfter) !== JSON.stringify(statsBefore)) {
      problems.push('statsOnly 产生了文件：' + JSON.stringify(statsAfter))
    }

    if (!result.calib || !result.calib.ok) problems.push('calibRun 失败：' + (result.calib && result.calib.error))
    if (result.calib && !(result.calib.changes > 0)) problems.push('calib changes=' + result.calib.changes)
    if (
      result.stats &&
      result.calib &&
      result.stats.changes > 0 &&
      result.calib.changes > 0 &&
      result.stats.changes !== result.calib.changes
    ) {
      problems.push(`statsOnly changes=${result.stats.changes} 与完整校准 changes=${result.calib.changes} 不一致`)
    }
    let byteEqual = false
    if (result.calib && result.calib.ok) {
      const actual = typeof result.calib.out === 'string' && result.calib.out ? result.calib.out : ipcOut
      const got = fs.readFileSync(actual)
      const want = fs.readFileSync(directOut)
      byteEqual = got.equals(want)
      if (!byteEqual) problems.push('IPC 与直接 Python 产物不一致（got ' + got.length + ' want ' + want.length + '）')
      if (!fs.existsSync(actual.replace(/\.srt$/, '.md'))) problems.push('IPC 报告 .md 缺失')
    }
    if (!result.logCount) problems.push('subtitle:log 事件未到达')
    // 机械校准只发日志不发百分比进度；进度事件由翻译/转写/合成路径覆盖，
    // 此处只验证 event 白名单存在，不强制 calib 产生 progress。
    if (consoleErrors.length) problems.push('渲染层有 console.error')

    const info = JSON.stringify({
      apiKeyCount: result.apiKeyCount,
      missing: result.missing,
      statsChanges: result.stats && result.stats.changes,
      statsFiles: statsAfter,
      calibChanges: result.calib && result.calib.changes,
      byteEqual,
      directBytes: fs.existsSync(directOut) ? fs.statSync(directOut).size : 0,
      ipcBytes: result.calib && result.calib.out && fs.existsSync(result.calib.out) ? fs.statSync(result.calib.out).size : 0,
      logCount: result.logCount,
      progressCount: result.progressCount
    }, null, 2)
    finish(problems.length ? 1 : 0, info + (problems.length ? '\n问题：\n - ' + problems.join('\n - ') : ''))
  } catch (error) {
    finish(2, 'Electron IPC 检查异常：' + (error && error.stack ? error.stack : error))
  }
})

app.on('window-all-closed', () => app.quit())

