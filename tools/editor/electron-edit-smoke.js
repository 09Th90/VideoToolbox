// @version 4.24.0

// P6-3 编辑页 Electron 冒烟：进编辑页、装配完整、consoleErrors=0、未开视频时不伪造播放态。
// 运行：npm run build && npx electron tools/editor/electron-edit-smoke.js
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// 隔离真实用户配置（与 electron_ui_smoke.js 同口径）。
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-edit-smoke-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
// Round9 KB 事故兜底：阻断自动同步/重放回写，同步目录与 KB 指临时根（口径同 smoke）。
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

require(path.join(__dirname, '..', '..', 'apps', 'desktop', 'out', 'main', 'index.js'))

const consoleErrors = []
let finished = false
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== EDIT SMOKE ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) consoleErrors.forEach((entry) => console.log('  [console.error]', entry))
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 临时目录清理失败不影响断言 */
  }
  app.exit(code || (consoleErrors.length ? 3 : 0))
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i++) {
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
  win.webContents.on('preload-error', (_event, _path, error) => consoleErrors.push('preload: ' + error))
  win.webContents.on('render-process-gone', (_event, details) => consoleErrors.push('render-gone: ' + details.reason))

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1000)

  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const byText = (nodes, text) => Array.from(nodes).find((n) => n.textContent.trim() === text);
      const waitFor = async (selector, timeout = 3000) => {
        const started = Date.now();
        while (Date.now() - started < timeout) {
          const el = document.querySelector(selector);
          if (el) return el;
          await sleep(50);
        }
        throw new Error('等待元素超时：' + selector);
      };

      const nav = byText(document.querySelectorAll('.nav-item'), '字幕编辑');
      if (!nav) throw new Error('找不到导航：字幕编辑');
      nav.click();
      await waitFor('#page-edit');
      await sleep(200);

      const host = document.getElementById('videoHost');
      const bar = document.getElementById('editMediaBar');
      const status = document.getElementById('editStatusBar');
      if (!host) throw new Error('缺少 #videoHost');
      if (!bar) throw new Error('缺少 #editMediaBar');
      if (!status) throw new Error('缺少 #editStatusBar');

      const shield = document.querySelector('.ed-shield');
      const shieldParts = document.querySelectorAll('.ed-shield i').length;
      const content = host.querySelector('.ed-content');
      const frame = host.querySelector('.ed-stage-frame');
      const corners = host.querySelectorAll('.ed-corner').length;
      const stageVars = {
        x: host.style.getPropertyValue('--stage-x'),
        y: host.style.getPropertyValue('--stage-y'),
        w: host.style.getPropertyValue('--stage-w'),
        h: host.style.getPropertyValue('--stage-h')
      };

      // 滚轮监听必须是非被动注册（{ passive: false }）：合成 wheel 可被
      // preventDefault 取消；若仍走 React 被动根监听，dispatchEvent 返回 true
      // 且控制台会报「Unable to preventDefault inside passive event listener」。
      const timelineCanvas = document.querySelector('.ed-timeline-canvas');
      let wheelCanceled = null;
      if (timelineCanvas) {
        const wheelEvt = new WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: 100, clientY: 60, deltaY: -10
        });
        wheelCanceled = timelineCanvas.dispatchEvent(wheelEvt) === false;
      }

      const statusText = status.textContent.trim();
      const playButton = Array.from(bar.querySelectorAll('.m-btn')).find((btn) =>
        (btn.getAttribute('aria-label') || '').includes('播放')
      );
      const speedCombo = bar.querySelector('.speed-combo .combo-text');
      const overlay = document.querySelector('.ed-overlay');

      // 未开视频：点播放只应如实提示，不翻播放态（图标保持 playSolid）。
      let flippedAfterWarn = false;
      if (playButton) {
        playButton.click();
        await sleep(150);
        const stillPlay = Array.from(bar.querySelectorAll('.m-btn')).some((btn) =>
          (btn.getAttribute('aria-label') || '').includes('播放')
        );
        flippedAfterWarn = !stillPlay;
      }

      return {
        statusText,
        playLabel: playButton ? playButton.getAttribute('aria-label') : null,
        speedText: speedCombo ? speedCombo.textContent.trim() : null,
        overlayPresent: !!overlay,
        shieldPresent: !!shield,
        shieldParts,
        contentPresent: !!content,
        framePresent: !!frame,
        corners,
        stageVars,
        wheelCanceled,
        flippedAfterWarn
      };
    })()`)

    const problems = []
    if (!result.statusText.includes('播放器 未打开视频')) {
      problems.push('状态栏未显示 idle 播放器状态：' + result.statusText)
    }
    if (result.speedText !== '1×') problems.push('倍速初始值应为 1×，实际：' + result.speedText)
    if (result.overlayPresent) problems.push('未开视频时不应渲染字幕 overlay')
    if (!result.shieldPresent) problems.push('缺少 .ed-shield 四向遮罩')
    if (result.shieldParts !== 4) problems.push('shield 应为 4 个遮罩片，实际：' + result.shieldParts)
    if (!result.contentPresent) problems.push('缺少 .ed-content 内容包装层')
    if (!result.framePresent) problems.push('缺少 .ed-stage-frame 内框')
    if (result.corners !== 4) problems.push('圆角补片应为 4 个，实际：' + result.corners)
    if (result.flippedAfterWarn) problems.push('无视频时点播放翻转了播放态（乐观翻转违规）')
    if (result.wheelCanceled === false) problems.push('时间轴 wheel 监听为被动注册，preventDefault 未生效')
    if (consoleErrors.length) problems.push('渲染层 console.error')

    finish(problems.length ? 1 : 0, JSON.stringify(result, null, 2) + (problems.length ? '\n问题：\n - ' + problems.join('\n - ') : ''))
  } catch (error) {
    finish(2, '编辑页冒烟异常：' + error.stack)
  }
})

app.on('window-all-closed', () => app.quit())
