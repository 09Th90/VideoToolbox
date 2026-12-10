// @version 4.22.5

// I5 spike S4 主进程（仅实验）：HTML5 video 兜底测试。
// webSecurity:false 仅为让 file:// 页面能喂 file:// 媒体（spike 专用）。
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const TMP = 'D:/Agent Work/软件开发/视频工具箱/data/tmp'
const RESULTS = path.join(TMP, 'spike_s4_results.json')
const SHOT_DIR = 'D:/Agent Work/软件开发/视频工具箱-TypeScript/docs/round6/spike-shots'
const LOG = path.join(TMP, 'spike_s4_events.log')

fs.writeFileSync(LOG, '=== spike S4 ' + new Date().toISOString() + ' ===\n')
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true })

let win = null

function mlog(tag, obj) {
  fs.appendFile(LOG, '[' + new Date().toISOString() + '] ' + tag + ' ' +
    (typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n', () => {})
}

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1100, height: 760, alwaysOnTop: true,
                            webPreferences: { webSecurity: false,
                                              preload: path.join(__dirname, 'spike-preload.js') } })
  await win.loadFile(path.join(__dirname, 'spike-s4.html'))
  win.focus()
  win.webContents.on('console-message', (_e, level, message) => mlog('console', message))
  process.on('unhandledRejection', (r) => mlog('rejection', String(r)))

  ipcMain.handle('spike-cmd', async (_e, obj) => {
    mlog('ipc', obj && obj.cmd)
    if (obj && obj.cmd === 's4-shot' && obj.name) {
      try {
        const img = await win.webContents.capturePage()
        fs.writeFileSync(path.join(SHOT_DIR, obj.name + '.png'), img.toPNG())
        mlog('shot', obj.name)
      } catch (e) { mlog('shot-err', String(e)) }
    }
    if (obj && obj.cmd === 's4-result') {
      fs.writeFileSync(RESULTS, JSON.stringify(obj.data, null, 2))
      mlog('results', 'written')
      setTimeout(() => app.exit(0), 800)
    }
    return true
  })
})
