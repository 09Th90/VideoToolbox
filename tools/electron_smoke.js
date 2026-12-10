// @version 4.22.5

// Electron 端到端冒烟：启动构建产物 out/main，真实建窗 + preload，
// 通过 window.api 走 IPC 验证 config / ffmpeg / 模式列表 / 真实校准。
// 校准期望不是过期夹具，而是同一次运行里直接调用 Python 引擎的 live 产物。
// 运行：npm run build && npx electron tools/electron_smoke.js
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { spawnSync } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, '..', '视频工具箱')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const AGENT_CLI = path.join(PYTHON_ROOT, 'src', 'agent_cli.py')
const PY_FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'fixture_bi.srt')

// 不注入 VT_SUBTITLE_SERVICE_ENTRY：冒烟必须走主进程的生产入口解析，
// 默认应为 <Python root>/src/features/_subtitle_cli.py。
delete process.env.VT_SUBTITLE_SERVICE_ENTRY
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE

// 构建后的主进程自行注册 IPC 并建窗
// 隔离真实用户配置：config:set({}) 等冒烟动作只写临时 userData。
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-smoke-user-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = TEMP_ROOT
// F8（kb-write-trace）：冒烟里的直接 Python 校准 cwd=真实 Python 根，
// LEARNED_KB_DEFAULT 是 cwd 相对路径——必须进程级钉死全套隔离 env，
// 阻断 calib_core/cli.py:132-133 的 _sync_maybe_auto / _sync_inject_all 双写真实学习库。
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

require('../apps/desktop/out/main/index.js')
const consoleErrors = []
let finished = false

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== SMOKE ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) {
    console.log('渲染层 console 错误 ' + consoleErrors.length + ' 条：')
    consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  }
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
  for (let i = 0; i < 60; i++) {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) return win
    await sleep(100)
  }
  return null
}

async function waitForLoad(win) {
  if (!win.webContents.isLoadingMainFrame()) return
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
  win.webContents.on('preload-error', (_event, _preloadPath, error) => {
    consoleErrors.push('preload: ' + error)
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    consoleErrors.push('render-gone: ' + details.reason)
  })

  try {
    await waitForLoad(win)
    await sleep(600)

    const outPath = path.join(TEMP_ROOT, 'vt_smoke_bi.srt')
    const directOut = path.join(TEMP_ROOT, 'vt_smoke_direct_bi.srt')
    const directReport = directOut.replace(/\.srt$/, '.md')
    fs.mkdirSync(path.dirname(directOut), { recursive: true })

    // live 期望：直接调用 Python 校准 CLI，和 IPC 路径使用同一夹具与模式。
    // F8 防御纵深：显式 --kb 挡 cli.py:124-125 的 cwd 相对自动加载真实学习库。
    const direct = spawnSync(
      PYTHON_EXE,
      [AGENT_CLI, 'calibrate', PY_FIXTURE, '--out', directOut, '--report', directReport, '--mode', 'bi',
        '--kb', path.join(TEMP_ROOT, 'subtitle_learned_kb.json')],
      {
        cwd: PYTHON_ROOT,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 180000,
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
      }
    )
    if (direct.status !== 0) {
      finish(2, '直接 Python 校准失败（' + direct.status + '）：' + (direct.stderr || '').slice(-500))
      return
    }

    const result = await win.webContents.executeJavaScript(`(async () => {
      const out = ${JSON.stringify(outPath)};
      const apiType = typeof window.api;
      const filePathType = typeof window.filePath?.forFile;
      const cfg = await window.api.configGet();
      const modes = await window.api.calibModes();
      const fc = await window.api.ffmpegCheck();
      const calib = await window.api.calibRun({
        src: ${JSON.stringify(PY_FIXTURE)},
        out, mode: 'bi', fixEn: false, report: true, statsOnly: false, ai: false,
      });
      return { apiType, filePathType, hasAsr: !!cfg.asr, modeCount: modes.length,
        ffmpegOk: !!(fc.ffmpeg && fc.ffmpeg.ok), calib };
    })()`)

    const problems = []
    if (result.apiType !== 'object') problems.push('window.api 未注入')
    if (result.filePathType !== 'function') problems.push('window.filePath 未注入')
    if (!result.hasAsr) problems.push('config.get 缺 asr')
    if (result.modeCount !== 35) problems.push('模式数=' + result.modeCount)
    if (!result.ffmpegOk) problems.push('ffmpeg 自检失败')
    if (!result.calib.ok) problems.push('calibRun 失败: ' + result.calib.error)
    if (result.calib.ok && result.calib.changes !== 108) problems.push('calib 改动数=' + result.calib.changes)

    let byteEqual = false
    if (result.calib.ok) {
      const actualOut =
        typeof result.calib.out === 'string' && result.calib.out ? result.calib.out : outPath
      const actualReport = actualOut.replace(/\.srt$/, '.md')
      const got = fs.readFileSync(actualOut)
      const want = fs.readFileSync(directOut)
      byteEqual = got.equals(want)
      if (!byteEqual) problems.push('IPC 产物与直接 Python 产物不一致（got ' + got.length + ' want ' + want.length + '）')
      if (!fs.existsSync(actualReport)) problems.push('报告 .md 未生成：' + actualReport)
    }
    if (consoleErrors.length) problems.push('渲染层有 console.error')

    const info = JSON.stringify({
      apiType: result.apiType, filePathType: result.filePathType, modeCount: result.modeCount, ffmpegOk: result.ffmpegOk,
      calibOk: result.calib.ok, changes: result.calib.changes, byteEqual,
      out: result.calib.out
    }, null, 2)
    finish(problems.length ? 1 : 0, info + (problems.length ? '\n问题：\n - ' + problems.join('\n - ') : ''))
  } catch (error) {
    finish(2, '冒烟脚本异常：' + error.stack)
  }
})

app.on('window-all-closed', () => app.quit())
