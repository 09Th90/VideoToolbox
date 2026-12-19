// @version 4.24.0

/**
 * 2026-12-11 —— live 悬浮窗「双语两行 / 自动高度 / 拖宽 / 不裁字」回归检查。
 *
 * 背景：旧窗口高度 = (history+main+sub)×1.35+28，与 CSS 盒模型不一致，长句会被压扁裁字；
 * 且旧版是三行（上一句 + 原文 + 译文），用户要求改为双语两行。本脚本走真实 main→overlay 广播链，
 * 用长双语字幕验证：
 *  1. #ov-content 实测高度 + 内边距 == 窗口高度（±1px），两行 rect 不越界；
 *  2. 调窄到 600px 后文字换行，窗口自动长高，仍不裁字；
 *  3. resizeWidth 走真实 IPC，宽度变化 + 几何落盘；
 *  4. 只显示最新一条的原文 + 译文，旧 cue 不得出现在 DOM 里；
 *  5. 顶部原生拖拽条 / 左右边条 / 两个斜角把手存在，moveBy 能端到端挪窗。
 *
 * 运行：electron tools/live/overlay-fit-check.js
 * 证据：docs/live-overlay-fix/overlay-fit.json + overlay-fit.png
 * 隔离：临时 userData / 状态文件 / 数据根，不写生产 data\。
 */
'use strict'

const { app, ipcMain, screen } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const OUT_DIR = path.join(ROOT, 'docs', 'live-overlay-fix')
const REPORT_FILE = path.join(OUT_DIR, 'overlay-fit.json')
const SHOT_FILE = path.join(OUT_DIR, 'overlay-fit.png')
const BUNDLE_MAIN = path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const OVERLAY_RENDERER = path.join(ROOT, 'apps', 'desktop', 'out', 'renderer', 'overlay.html')

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-overlay-fit-'))
const STATE_FILE = path.join(TEMP_ROOT, 'live_overlay.json')

app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_OVERLAY_STATE_FILE = STATE_FILE
process.env.VT_DATA_ROOT = TEMP_ROOT
process.env.VT_NO_SYNC = '1'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const checks = []
const observations = {}

function check(name, ok, detail) {
  checks.push({ name, status: ok ? 'pass' : 'fail', detail })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} ${detail ? JSON.stringify(detail) : ''}`)
}

async function evalJs(win, js, timeoutMs = 5000) {
  if (!win || win.isDestroyed()) throw new Error('窗口已销毁')
  const result = win.webContents.executeJavaScript(js)
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`渲染层调用超时 ${timeoutMs}ms`)), timeoutMs)
  })
  try {
    return await Promise.race([result, timeout])
  } finally {
    clearTimeout(timer)
  }
}

function findOverlay() {
  const { BrowserWindow } = require('electron')
  return BrowserWindow.getAllWindows().find(
    (win) => !win.isDestroyed() && win.webContents.getURL().includes('overlay.html')
  )
}

function cue(seq, main, sub, interim = false) {
  return {
    seq,
    main,
    sub,
    backend: 'fixture',
    degraded: false,
    fallback_from: null,
    interim,
    t0_ms: seq * 2000,
    duration_ms: 2000,
    created: Math.floor(Date.now() / 1000)
  }
}

const METRICS_JS = `(() => {
  const root = document.getElementById('live-overlay-root');
  const content = document.getElementById('ov-content');
  const style = getComputedStyle(root);
  const padT = parseFloat(style.paddingTop) || 0;
  const padB = parseFloat(style.paddingBottom) || 0;
  const lines = ['ov-main', 'ov-sub'].map((id) => {
    const el = document.getElementById(id);
    const rect = el.getBoundingClientRect();
    return {
      id,
      text: el.textContent || '',
      display: getComputedStyle(el).display,
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      fontSize: getComputedStyle(el).fontSize
    };
  });
  return {
    innerW: window.innerWidth,
    innerH: window.innerHeight,
    contentH: content.getBoundingClientRect().height,
    rootH: root.getBoundingClientRect().height,
    padT,
    padB,
    scrollH: document.documentElement.scrollHeight,
    lines
  };
})()`

function fits(metrics) {
  const needed = metrics.contentH + metrics.padT + metrics.padB
  // 渲染层 ceil + 主进程 1px 抖动阈值 → 允许 +3px 余量，但绝不允许内容超出窗口。
  const heightOk = metrics.innerH >= needed - 1 && metrics.innerH <= needed + 3
  const linesOk = metrics.lines
    .filter((line) => line.display !== 'none' && line.text)
    .every((line) => line.bottom <= metrics.innerH - metrics.padB + 1)
  const scrollOk = metrics.scrollH <= metrics.innerH + 1
  return { heightOk, linesOk, scrollOk, needed }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  if (!fs.existsSync(BUNDLE_MAIN) || !fs.existsSync(OVERLAY_RENDERER)) {
    console.error('缺少构建产物：先运行 npm run build -w @vt/desktop')
    app.exit(2)
    return
  }

  require(BUNDLE_MAIN)
  await app.whenReady()
  await sleep(600)

  ipcMain.emit('overlay:show')
  await sleep(600)

  const overlay = findOverlay()
  if (!overlay) {
    check('overlay-window', false, { reason: '未找到 overlay.html 窗口' })
    finish(1)
    return
  }
  check('overlay-window', true, { url: overlay.webContents.getURL() })

  // 交互热区静态检查：顶部原生拖拽条 + 左右边条 + 两个斜角把手，且边条必须有绘制像素。
  const controls = await evalJs(
    overlay,
    `(() => {
      const drag = document.getElementById('ov-drag');
      const edge = document.querySelector('.ov-resize');
      return {
        drag: Boolean(drag),
        appRegion: drag
          ? getComputedStyle(drag).getPropertyValue('-webkit-app-region') ||
            getComputedStyle(drag).webkitAppRegion ||
            ''
          : '',
        edges: document.querySelectorAll('.ov-resize').length,
        corners: document.querySelectorAll('.ov-corner').length,
        edgeBg: edge ? getComputedStyle(edge).backgroundColor : ''
      };
    })()`
  )
  check(
    'interaction-handles-present',
    controls.drag &&
      controls.appRegion === 'drag' &&
      controls.edges === 2 &&
      controls.corners === 2 &&
      /rgba\(255, 255, 255, 0\.0[1-9]/.test(controls.edgeBg),
    controls
  )

  // 移动链路：bridge → overlay:move-by → setBounds，端到端验证主进程真的挪窗。
  const beforeMove = overlay.getBounds()
  await evalJs(overlay, 'window.liveControls.moveBy(12, -9)')
  await sleep(350)
  const afterMove = overlay.getBounds()
  check('move-by-applied', afterMove.x === beforeMove.x + 12 && afterMove.y === beforeMove.y - 9, {
    before: beforeMove,
    after: afterMove
  })
  await evalJs(overlay, 'window.liveControls.moveBy(-12, 9)')
  await sleep(250)

  const longCues = [
    cue(1, '这段是更早的一条终版字幕，悬浮窗只显示最新一条，不应出现它。', 'Previous final cue that must not appear.'),
    cue(2, '第二条旧字幕同样不应出现，用来验证两行只取最新 cue。', 'Second old cue that must not appear either.'),
    cue(
      3,
      '所以你可以去做你的事了，三十分钟后我们再回来继续这张专辑的讨论；接下来这一段故意写得很长，用来验证悬浮窗会自动长高而不会把第二行裁掉。',
      'So you can go do your thing and we will be back in about thirty minutes to continue this album breakdown, with a deliberately long English line that must wrap instead of being clipped by the overlay.'
    )
  ]
  overlay.webContents.send('live:cues', {
    type: 'live:cues',
    seq: 3,
    ts: new Date().toISOString(),
    cues: longCues,
    newest: 3
  })
  await sleep(700)

  const baseline = await evalJs(overlay, METRICS_JS)
  const baselineFit = fits(baseline)
  observations.baseline = baseline
  check('baseline-content-not-clipped', baselineFit.heightOk && baselineFit.linesOk && baselineFit.scrollOk, {
    ...baselineFit,
    innerH: baseline.innerH,
    contentH: baseline.contentH,
    lines: baseline.lines.map((line) => ({ id: line.id, h: Math.round(line.height), font: line.fontSize }))
  })
  const baselineText = await evalJs(overlay, 'document.body.innerText')
  check(
    'baseline-two-lines-only',
    baseline.lines[0].text.includes('所以你可以去做你的事了') &&
      baseline.lines[1].text.includes('So you can go do your thing') &&
      !baselineText.includes('更早的一条终版字幕') &&
      !baselineText.includes('第二条旧字幕'),
    { main: baseline.lines[0].text, sub: baseline.lines[1].text }
  )

  const baselineBounds = overlay.getBounds()

  // 调窄到 600px：长句必然换行，窗口应自动长高且不裁字。
  await evalJs(overlay, `window.liveControls.resizeWidth(${600 - baselineBounds.width}, 'right')`)
  await sleep(900)
  const narrowBounds = overlay.getBounds()
  const narrow = await evalJs(overlay, METRICS_JS)
  const narrowFit = fits(narrow)
  observations.narrow = narrow
  check('narrow-width-applied', narrowBounds.width === 600, {
    from: baselineBounds.width,
    to: narrowBounds.width
  })
  check(
    'narrow-auto-grew',
    narrow.innerH > baseline.innerH && narrowFit.heightOk && narrowFit.linesOk && narrowFit.scrollOk,
    {
      baselineH: baseline.innerH,
      narrowH: narrow.innerH,
      contentH: narrow.contentH,
      ...narrowFit
    }
  )

  // interim 最新：两行直接换成 interim 的原文 + 译文，不再显示上一句 history。
  overlay.webContents.send('live:cues', {
    type: 'live:cues',
    seq: 4,
    ts: new Date().toISOString(),
    cues: [
      ...longCues,
      cue(4, '这半句还在识别中', 'this line is still being recognized', true)
    ],
    newest: 4
  })
  await sleep(600)
  const interimMetrics = await evalJs(overlay, METRICS_JS)
  const interimText = await evalJs(overlay, 'document.body.innerText')
  check(
    'interim-two-lines-only',
    interimMetrics.lines[0].text.includes('这半句') &&
      interimMetrics.lines[1].text.includes('this line is still being recognized') &&
      !interimText.includes('更早的一条终版字幕'),
    { main: interimMetrics.lines[0].text, sub: interimMetrics.lines[1].text }
  )

  // 落盘：宽度应写入临时状态文件。
  await sleep(400)
  let persisted = null
  try {
    persisted = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  } catch {
    persisted = null
  }
  check('bounds-persisted', Boolean(persisted?.bounds) && persisted.bounds.w === narrowBounds.width, {
    file: STATE_FILE,
    bounds: persisted?.bounds ?? null
  })

  // 证据截图（不覆盖 round9 既有截图）。
  try {
    const image = await overlay.webContents.capturePage()
    fs.writeFileSync(SHOT_FILE, image.toPNG())
    observations.shot = { file: SHOT_FILE, width: image.getSize().width, height: image.getSize().height }
  } catch (error) {
    observations.shot = { error: String(error) }
  }

  const display = screen.getDisplayMatching(narrowBounds)
  observations.display = { workArea: display.workArea, scaleFactor: display.scaleFactor }
  finish(checks.every((item) => item.status === 'pass') ? 0 : 1)
}

function finish(code) {
  const report = {
    tag: 'overlay-fit-check',
    at: new Date().toISOString(),
    electron: process.versions.electron,
    stateFile: STATE_FILE,
    checks,
    observations
  }
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true })
    fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8')
  } catch (error) {
    console.error('写报告失败：', error)
  }
  console.log(`\n[RESULT] ${code === 0 ? 'PASS' : 'FAIL'} · 报告 ${REPORT_FILE}`)
  app.exit(code)
}

main().catch((error) => {
  console.error(error)
  check('uncaught', false, { message: String(error) })
  finish(1)
})
