// @version 4.22.5

// 真实 API 的 CalibAgent 端到端烟测（开发构建，不发 mock）。
// 运行：npx electron tools/electron_calib_real.js
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-calib-real-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')
const OUT_DIR = path.join(ROOT, 'docs', 'gates', 'p8-evidence-calib-merge', 'real-api-app')
fs.mkdirSync(OUT_DIR, { recursive: true })

require('../apps/desktop/out/main/index.js')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let finished = false

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== CALIB REAL API ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(typeof info === 'string' ? info : JSON.stringify(info, null, 2))
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  app.exit(code)
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) {
    finish(2, '主进程未创建窗口')
    return
  }
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1500)
  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const started = await window.vt.calibAgent.start(${JSON.stringify({ sourcePath: SOURCE, mode: 'pgr' })});
      if (!started?.ok) throw new Error('start 失败：' + JSON.stringify(started));
      const jobId = started.job.jobId;
      const deadline = Date.now() + 900000;
      let final = null;
      while (Date.now() < deadline) {
        const status = await window.vt.calibAgent.status(jobId);
        final = status?.job;
        if (final && ['done', 'failed', 'cancelled'].includes(final.state)) break;
        await sleep(1000);
      }
      return { jobId, final };
    })()`)
    const { jobId, final } = result
    if (!final || final.state !== 'done') {
      finish(3, { jobId, final })
      return
    }
    if (!(final.report?.changedCues > 0) || !final.report?.verify?.ok) {
      finish(4, { jobId, final })
      return
    }
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(OUT_DIR, 'subtitle-calib-real-api.png'), image.toPNG())
    fs.writeFileSync(
      path.join(OUT_DIR, 'calib-real-api.json'),
      `${JSON.stringify({ generatedAt: new Date().toISOString(), source: SOURCE, jobId, final }, null, 2)}\n`,
      'utf8'
    )
    finish(0, {
      jobId,
      state: final.state,
      chunks: final.chunks,
      commits: final.commits,
      changedCues: final.report?.changedCues,
      outputPath: final.outputPath,
      verify: final.report?.verify
    })
  } catch (error) {
    finish(5, error instanceof Error ? error.stack || error.message : String(error))
  }
})
