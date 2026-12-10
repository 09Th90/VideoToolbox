// @version 4.22.5

/**
 * P1 Electron E2E：真实 Main + preload + utilityProcess Host。
 *
 * 断言：
 * 1. window.agentHost 暴露且 status 从 starting → ready；
 * 2. ping 收到 pong，pid 与 status 一致；
 * 3. kill Host 进程后 Supervisor 重启，restarts≥1 且重新 ready；
 * 4. 关窗后 Host 进程被回收，无残留 PID。
 *
 * 运行：npm run build && npx electron tools/agent-host/electron-host-e2e.js
 */
const { app, BrowserWindow } = require('electron')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-host-e2e-'))
app.setPath('userData', path.join(TEMP, 'userData'))
process.env.VT_DATA_ROOT = TEMP
// 本 E2E 只验证 Host 生命周期：把 Python 指到空目录，避免启动真实流水线任务。
process.env.VT_PYTHON_ROOT = path.join(TEMP, 'no-python')
process.env.VT_PYTHON_EXE = path.join(TEMP, 'no-python', 'python.exe')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP, 'data', 'calib_sync')
process.env.VT_SYNC_KB = path.join(TEMP, 'subtitle_learned_kb.json')

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

let finished = false
function finish(code, info) {
  if (finished) return
  finished = true
  console.log(`\n=== AGENT HOST ELECTRON E2E ${code === 0 ? 'PASS' : 'FAIL'} ===`)
  if (info) console.log(info)
  try {
    fs.rmSync(TEMP, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响结论 */
  }
  app.exit(code)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitWindow() {
  for (let i = 0; i < 80; i += 1) {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) return win
    await sleep(100)
  }
  return null
}

async function waitFor(check, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await check()
    if (value) return value
    await sleep(100)
  }
  throw new Error(`等待超时：${label}`)
}

function processAlive(pid) {
  try {
    const output = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' })
    return output.includes(String(pid))
  } catch {
    return false
  }
}

app.whenReady().then(async () => {
  try {
    const win = await waitWindow()
    if (!win) return finish(2, '主进程未建窗')
    win.webContents.on('console-message', (event) => {
      console.log(`[renderer:${event.level}] ${event.message}`)
    })
    win.webContents.on('preload-error', (_event, preloadPath, error) => {
      console.error(`[preload-error] ${preloadPath} ${error.stack || error.message}`)
    })
    if (win.webContents.isLoadingMainFrame()) {
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
    }

    const api = await win.webContents.executeJavaScript('typeof window.agentHost')
    if (api !== 'object') {
      const diagnostics = await win.webContents.executeJavaScript(
        'JSON.stringify({ api: typeof window.api, keys: Object.keys(window).filter((k) => /agent|api|Controls/.test(k)) })'
      )
      return finish(3, `window.agentHost 未暴露：${api} diagnostics=${diagnostics}`)
    }

    await win.webContents.executeJavaScript(`
      window.__hostStates = []
      window.agentHost.onStatus((status) => window.__hostStates.push(status.state))
      true
    `)

    const ready = await waitFor(
      () => win.webContents.executeJavaScript('window.agentHost.status().then((s) => (s.state === "ready" ? s : null))'),
      15000,
      'Host ready'
    )
    const ping = await win.webContents.executeJavaScript('window.agentHost.ping()')
    if (ping.pong !== true) return finish(4, `ping 无效：${JSON.stringify(ping)}`)
    if (ready.pid !== ping.pid) return finish(5, `pid 不一致：status=${ready.pid} ping=${ping.pid}`)

    const firstPid = ready.pid
    process.kill(firstPid)
    const restarted = await waitFor(
      () =>
        win.webContents.executeJavaScript(
          'window.agentHost.status().then((s) => (s.state === "ready" && s.restarts >= 1 ? s : null))'
        ),
      20000,
      'Host 崩溃重启'
    )
    if (restarted.pid === firstPid) return finish(6, '重启后 pid 未变化')
    const ping2 = await win.webContents.executeJavaScript('window.agentHost.ping()')
    if (ping2.pong !== true) return finish(7, '重启后 ping 失败')

    const states = await win.webContents.executeJavaScript('window.__hostStates')
    if (!states.includes('starting') || !states.includes('ready') || !states.includes('restarting')) {
      return finish(8, `状态序列缺少关键阶段：${states.join(' → ')}`)
    }

    const secondPid = restarted.pid
    const pidFile = process.env.VT_HOST_E2E_PID_FILE || path.join(TEMP, 'host.pid')
    fs.writeFileSync(pidFile, String(secondPid), 'utf8')
    console.log(`[host-e2e] firstPid=${firstPid} secondPid=${secondPid} restarts=${restarted.restarts}`)
    console.log(`[host-e2e] states=${states.join(' → ')}`)
    console.log('[host-e2e] 关闭窗口，交给 window-all-closed 回收 Host')
    setTimeout(() => {
      console.error('[host-e2e] 关窗后 10s 未退出')
      app.exit(10)
    }, 10000)
    win.close()
  } catch (error) {
    return finish(9, error instanceof Error ? error.stack || error.message : String(error))
  }
})
