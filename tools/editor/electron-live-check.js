// @version 4.26.0

// P6-5 整机 live 检查：真实编辑页 + 真 daemon（libmpv 子窗）+ 2000 cue 性能基准。
//
// 覆盖：
//   1. 隔离 env（临时 userData / VT_DATA_ROOT / 学习库重定向），dialog 桩返回本地夹具；
//   2. 进编辑页 → 打开本地 mp4 → 等 ready（不伪造：未 ready 如实标红，跳过 live 控制断言）；
//   3. 播放 1.5s 读时间码 → 暂停稳定 → 步进 1 帧 → 2× / 1× 位移比；
//   4. 载入 2000 cue SRT → 选中当前条 → 拖文字 / 拖右下把手读 data-pos-*/data-scale-*；
//   5. 2000 cue 整机 rAF 3s 基准（平均 fps / p95 帧 ms）；
//   6. 脏退出：改文本 → 关窗 → 自建弹窗 → 取消；
//   7. 子窗枚举探针复核几何；截图落 spike-shots；收口复核 electron/python 残留 0。
//
// 运行（先 npm run build）：
//   npx electron tools/editor/electron-live-check.js --phase dpr2real
//   npx electron tools/editor/electron-live-check.js --phase dpr1
//
// 说明：本脚本是测试 sidecar，不进 build/tsconfig，不改 src/ 业务代码；
// 媒体夹具用仓库既有 spike_media/gen.mp4 或 --media 指定；字幕夹具临时生成在临时目录。
'use strict'

const H = require('./lib/electron-harness.js')
const { app, BrowserWindow, dialog, screen, desktopCapturer } = H
const fs = require('node:fs')
const path = require('node:path')

// 路径 / 隔离 / 探针 / 夹具时钟统一来自公共 harness（与 electron-editor-check.js 共用）。
const {
  ROOT, PYTHON_ROOT, PYTHON_EXE, MPV_DIR, MEDIA, LOG_DIR, SHOT_DIR,
  U07_PROBE, CHILDREN_PROBE, SCREEN_SHOT, sleep, clock, runPyProbe: rawProbe
} = H

// ------------------------------------------------------------------
// CLI 参数
// ------------------------------------------------------------------
function argValue(name, fallback) {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`))
  if (eq) return eq.slice(name.length + 3)
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]
  return fallback
}
// dpr1=强制 sf1（100% 对照）；dpr2=强制 sf2（200% 模拟对照）；dpr2real=系统真实缩放（主证据）。
const PHASE = argValue('phase', 'dpr2real')
const TAG = argValue('tag', PHASE)
const CUE_COUNT = Number(argValue('cues', '2000'))
const SF_RAW = PHASE === 'dpr1' ? '1' : PHASE === 'dpr2' ? '2' : ''
const SIDECAR = path.join(LOG_DIR, `p6-live-${TAG}.json`)

// ------------------------------------------------------------------
// 隔离：临时 userData + 临时数据根（公共 harness，学习库 / 真实用户配置零写入）
// ------------------------------------------------------------------
const TEMP_ROOT = H.setupIsolation()

// 字幕夹具（临时目录，2000 cue；首条覆盖整段样片，便于起始即有当前条）。
const SRT_FILE = H.makeSrtFile(TEMP_ROOT, CUE_COUNT, { spanMs: 12000, tag: 'live' })

// 文件选择桩：可变队列依次返回 视频 → 字幕；不弹真实原生对话框。
const dialogQueue = [MEDIA, SRT_FILE]
H.installDialogQueue(dialogQueue)

// 200% 模拟必须在 app ready 前挂命令行开关；dpr2real 不挂。
if (SF_RAW) app.commandLine.appendSwitch('force-device-scale-factor', SF_RAW)

// 挂载真实主进程（窗口装配 / IPC / daemon 服务都在 out/main/index.js）。
require(path.join(__dirname, '..', '..', 'apps', 'desktop', 'out', 'main', 'index.js'))

// ------------------------------------------------------------------
// 日志 / 报告骨架
// ------------------------------------------------------------------
const consoleErrors = []
const report = {
  phase: PHASE,
  tag: TAG,
  cueCount: CUE_COUNT,
  startedAt: new Date().toISOString(),
  paths: { PYTHON_ROOT, PYTHON_EXE, MPV_DIR, MEDIA, srt: SRT_FILE },
  display: null,
  mediaExists: fs.existsSync(MEDIA),
  editorReady: null,
  checks: {},
  observations: [],
  screenshots: [],
  perf: null,
  residual: null,
  problems: [],
  finishedAt: null
}

function log(tag, obj) {
  const line = `[${new Date().toISOString()}] [${TAG}] ${tag} ` +
    (typeof obj === 'string' ? obj : JSON.stringify(obj))
  console.log(line)
  fs.appendFileSync(path.join(LOG_DIR, 'p6-live-check.log'), line + '\n')
}

function record(name, status, detail) {
  report.checks[name] = { status, ...(detail ? { detail } : {}) }
  log('check', { name, status, ...(detail ? { detail } : {}) })
}

// Python 探针子进程：子进程拉起 / 快照解析复用公共 harness，这里只补本轮日志。
async function runPyProbe(script, args, outFile) {
  const res = await rawProbe(script, args, outFile)
  log('py-probe', { script: path.basename(script), code: res.code, out: res.out.trim(), err: res.err.trim().slice(-300) })
  return res
}

// 屏幕级 BitBlt 取证：capturePage 抓不到原生 mpv 子窗，改用屏幕 DC 整屏截图 + 彩条分析。
async function injectHostTransparent(win, on) {
  return win.webContents.executeJavaScript(`(() => {
    const host = document.querySelector('.ed-video-host');
    const content = document.querySelector('.ed-content');
    const shields = document.querySelectorAll('.ed-shield i');
    if (host) host.style.background = ${on ? "'transparent'" : "''"};
    shields.forEach((i) => { i.style.background = ${on ? "'transparent'" : "''"}; });
    return {
      hostBg: host ? getComputedStyle(host).backgroundColor : null,
      contentBg: content ? getComputedStyle(content).backgroundColor : null
    };
  })()`)
}

function edgeErrorAgainst(bbox, rect) {
  if (!bbox || !rect) return null
  const diff = {
    left: bbox.x - rect.x,
    top: bbox.y - rect.y,
    right: (bbox.x + bbox.w) - (rect.x + rect.w),
    bottom: (bbox.y + bbox.h) - (rect.y + rect.h)
  }
  return { diff, maxAbsPx: Math.max(...Object.values(diff).map((v) => Math.abs(v))) }
}

async function runScreenCapture(win) {
  const refs = report.screenRefs
  if (!refs || !refs.expectedScreen) {
    record('screen-capture', 'skip', { reason: '无 host 物理矩形引用' })
    return
  }
  // stage 内容区物理矩形（client / screen 两套）；彩条 bbox 对 stage 比对，不再对 host。
  const dpr = refs.dpr || 1
  const stageCss = refs.stageCss || null
  const stageClient = stageCss && refs.expected
    ? { x: refs.expected.x + Math.round(stageCss.x * dpr), y: refs.expected.y + Math.round(stageCss.y * dpr),
        w: Math.round(stageCss.w * dpr), h: Math.round(stageCss.h * dpr) }
    : null
  const stageScreen = stageCss && refs.expectedScreen
    ? { x: refs.expectedScreen.x + Math.round(stageCss.x * dpr), y: refs.expectedScreen.y + Math.round(stageCss.y * dpr),
        w: Math.round(stageCss.w * dpr), h: Math.round(stageCss.h * dpr) }
    : null
  const outFile = path.join(LOG_DIR, `p6-live-${TAG}-screen.json`)
  const args = [
    '--tag', TAG,
    '--shots-dir', SHOT_DIR,
    '--host-rect', JSON.stringify(refs.expectedScreen)
  ]
  if (refs.childScreen) args.push('--child-rect', JSON.stringify(refs.childScreen))
  if (refs.hostWindowRect) args.push('--window-rect', JSON.stringify(refs.hostWindowRect))
  if (refs.childHwnd) args.push('--child-hwnd', String(refs.childHwnd))
  if (refs.mpvHwnd) args.push('--mpv-hwnd', String(refs.mpvHwnd))
  const topHwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0))
  if (topHwnd) args.push('--host-hwnd', String(topHwnd))
  if (refs.expected) args.push('--host-rect-client', JSON.stringify(refs.expected))
  const res = await runPyProbe(SCREEN_SHOT, args, outFile)
  const cap = (res.json && res.json.bitBlt) || null
  const pw = (res.json && res.json.printWindow) || null
  const hp = (res.json && res.json.hostPrintWindow) || null
  const hpAnalysis = hp?.analysis || null
  const hpInside = hpAnalysis && !hpAnalysis.error ? (hpAnalysis.barPxInsideHost ?? 0) : null
  const hpBars = hpAnalysis && !hpAnalysis.error
    ? Object.values(hpAnalysis.barCountsPerColor || {}).reduce((a, b) => a + b, 0) : null
  const pwAnalysis = pw?.analysis || null
  const pwBars = pwAnalysis && !pwAnalysis.error
    ? Object.values(pwAnalysis.barCountsPerColor || {}).reduce((a, b) => a + b, 0)
    : null
  const inside = cap ? cap.barPxInsideHost ?? 0 : 0
  const outside = cap ? cap.barPxOutsideHost ?? -1 : -1
  const winOut = cap?.barPxInWindowOutsideHost ?? -1
  const outsideWindow = cap?.barPxOutsideWindow ?? -1
  const edgeHost = cap?.edgeErrorHost?.maxAbsPx ?? null
  const edgeChild = cap?.edgeErrorChild?.maxAbsPx ?? null

  // 第三条通道：desktopCapturer（WinRT Graphics Capture，合成桌面，可抓 flip-model 表面）。
  let desktop = null
  try {
    const sf = report.display?.scaleFactor || 1
    const sizeCss = report.display?.sizeCss || { width: 1600, height: 1000 }
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(sizeCss.width * sf),
        height: Math.round(sizeCss.height * sf)
      }
    })
    const src = sources.find((s) => s.thumbnail && !s.thumbnail.isEmpty())
    if (src) {
      const deskPath = path.join(SHOT_DIR, `p6_live_${TAG}_desktop.png`)
      fs.writeFileSync(deskPath, src.thumbnail.toPNG())
      const deskSidecar = path.join(LOG_DIR, `p6-live-${TAG}-desktop.json`)
      const deskArgs = ['--tag', TAG, '--shots-dir', SHOT_DIR,
        '--host-rect', JSON.stringify(refs.expectedScreen),
        '--image', deskPath]
      if (refs.childScreen) deskArgs.push('--child-rect', JSON.stringify(refs.childScreen))
      if (refs.hostWindowRect) deskArgs.push('--window-rect', JSON.stringify(refs.hostWindowRect))
      const deskRes = await runPyProbe(SCREEN_SHOT, deskArgs, deskSidecar)
      desktop = deskRes.json?.desktopCapture || null
      if (desktop) desktop.source = 'desktopCapturer'
      desktop = { ...(desktop || {}), shot: deskPath }
    } else {
      desktop = { error: 'no screen source with thumbnail' }
    }
  } catch (error) {
    desktop = { error: String(error && error.message || error) }
  }
  // 隔离实验：仅在页面内存里把 host/shield 背景切透明（不改任何 src/css），
  // 再走 BitBlt + desktopCapturer。若此时 host 内出现彩条 → 不透明黑底是遮挡层；
  // 若仍为 0 → 指向 D3D flip-model 表面不可被系统级通道读取。
  let inject = null
  try {
    const afterBg = await injectHostTransparent(win, true)
    await sleep(350)
    raiseWindow(win)
    await sleep(200)
    const injectOut = path.join(LOG_DIR, `p6-live-${TAG}-inject-screen.json`)
    const injectArgs = ['--tag', `${TAG}-inject`, '--shots-dir', SHOT_DIR,
      '--host-rect', JSON.stringify(refs.expectedScreen)]
    if (refs.childScreen) injectArgs.push('--child-rect', JSON.stringify(refs.childScreen))
    if (refs.hostWindowRect) injectArgs.push('--window-rect', JSON.stringify(refs.hostWindowRect))
    if (refs.childHwnd) injectArgs.push('--child-hwnd', String(refs.childHwnd))
    if (refs.mpvHwnd) injectArgs.push('--mpv-hwnd', String(refs.mpvHwnd))
    const injectRes = await runPyProbe(SCREEN_SHOT, injectArgs, injectOut)
    const injectBit = injectRes.json?.bitBlt || null
    let injectDesktop = null
    try {
      const sf = report.display?.scaleFactor || 1
      const sizeCss = report.display?.sizeCss || { width: 1600, height: 1000 }
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: Math.round(sizeCss.width * sf), height: Math.round(sizeCss.height * sf) }
      })
      const src = sources.find((s) => s.thumbnail && !s.thumbnail.isEmpty())
      if (src) {
        const deskPath = path.join(SHOT_DIR, `p6_live_${TAG}-inject_desktop.png`)
        fs.writeFileSync(deskPath, src.thumbnail.toPNG())
        const deskSidecar = path.join(LOG_DIR, `p6-live-${TAG}-inject-desktop.json`)
        const deskArgs = ['--tag', `${TAG}-inject`, '--shots-dir', SHOT_DIR,
          '--host-rect', JSON.stringify(refs.expectedScreen), '--image', deskPath]
        if (refs.childScreen) deskArgs.push('--child-rect', JSON.stringify(refs.childScreen))
        if (refs.hostWindowRect) deskArgs.push('--window-rect', JSON.stringify(refs.hostWindowRect))
        const deskRes = await runPyProbe(SCREEN_SHOT, deskArgs, deskSidecar)
        injectDesktop = deskRes.json?.desktopCapture || null
        if (injectDesktop) injectDesktop.source = 'desktopCapturer'
        injectDesktop = { ...(injectDesktop || {}), shot: deskPath }
      } else {
        injectDesktop = { error: 'no screen source with thumbnail' }
      }
    } catch (error) {
      injectDesktop = { error: String(error && error.message || error) }
    }
    inject = {
      hostBgAfter: afterBg,
      bitBlt: {
        barBBox: injectBit?.barBBox || null,
        barPxInsideHost: injectBit?.barPxInsideHost ?? 0,
        barPxOutsideHost: injectBit?.barPxOutsideHost ?? -1,
        maxEdgeErrorPxHost: injectBit?.edgeErrorHost?.maxAbsPx ?? null,
        barCountsPerColor: injectBit?.barCountsPerColor || null,
        error: injectBit?.error || null
      },
      desktopCapture: injectDesktop
    }
    await injectHostTransparent(win, false)
  } catch (error) {
    inject = { error: String(error && error.message || error) }
  }

  const dcInside = desktop?.barPxInsideHost ?? 0
  const dcOutside = desktop?.barPxOutsideHost ?? -1
  const dcWinOut = desktop?.barPxInWindowOutsideHost ?? -1
  // 门禁：任一合成通道（BitBlt 或 desktopCapturer）在 host 内读到彩条，且「本窗内 host 外」
  // 为 0（窗外其他应用窗口的彩条不计入产品溢出）；PrintWindow 仅作捕获方式诊断。
  // 第三通道：顶层窗 PrintWindow（z-order 无关），host 客户区矩形内读到彩条即证明透出。
  const pass = (inside > 0 && winOut === 0) || (dcInside > 0 && dcWinOut === 0) ||
    (hpInside != null && hpInside > 0)
  const bitBltStageEdge = cap?.barBBox ? edgeErrorAgainst(cap.barBBox, stageScreen) : null
  const hpStageEdge = hpAnalysis?.barBBox ? edgeErrorAgainst(hpAnalysis.barBBox, stageClient) : null
  record('screen-capture', pass ? 'pass' : 'red', {
    hostPhysical: refs.expectedScreen,
    stagePhysical: stageScreen,
    stageClientPhysical: stageClient,
    stageCss,
    childPhysical: refs.childScreen,
    windowPhysical: refs.hostWindowRect || null,
    childHwnd: refs.childHwnd || null,
    bitBlt: {
      barBBox: cap?.barBBox || null,
      barPxInsideHost: inside,
      barPxOutsideHost: outside,
      barPxInWindowOutsideHost: winOut,
      barPxOutsideWindow: outsideWindow,
      barPxInsideChild: cap?.barPxInsideChild ?? null,
      barPxOutsideChild: cap?.barPxOutsideChild ?? null,
      maxEdgeErrorPxHost: edgeHost,
      maxEdgeErrorPxStage: bitBltStageEdge?.maxAbsPx ?? null,
      edgeErrorStage: bitBltStageEdge,
      maxEdgeErrorPxChild: edgeChild,
      barCountsPerColor: cap?.barCountsPerColor || null,
      error: cap?.error || null
    },
    cropAnalysis: res.json?.cropAnalysis || null,
    printWindow: pw ? {
      shot: pw.shot || null,
      barPx: pwBars,
      barBBox: pwAnalysis?.barBBox || null,
      barCountsPerColor: pwAnalysis?.barCountsPerColor || null,
      error: pwAnalysis?.error || null
    } : null,
    hostPrintWindow: hp ? {
      shot: hp.shot || null,
      barPx: hpBars,
      barPxInsideHost: hpInside,
      barBBox: hpAnalysis?.barBBox || null,
      barCountsPerColor: hpAnalysis?.barCountsPerColor || null,
      edgeErrorHost: hpAnalysis?.edgeErrorHost || null,
      edgeErrorStage: hpStageEdge,
      maxEdgeErrorPxStage: hpStageEdge?.maxAbsPx ?? null,
      error: hpAnalysis?.error || null
    } : null,
    desktopCapture: desktop,
    injectTransparent: inject,
    fullShot: res.json?.fullShot?.path || null,
    cropShot: res.json?.cropShot?.path || null
  })
}

// ------------------------------------------------------------------
// 渲染层探针（DOM 证据；不经系统级 sendInputEvent）
// ------------------------------------------------------------------
const SNAPSHOT_JS = `(() => {
  const q = (s) => document.querySelector(s);
  const bar = q('#editMediaBar');
  const status = q('#editStatusBar');
  const btns = bar ? Array.from(bar.querySelectorAll('.m-btn')) : [];
  const play = btns.find((b) => /播放|暂停/.test(b.getAttribute('aria-label') || ''));
  const overlay = q('.ed-overlay-text');
  const modal = q('.modal-mask.open');
  const tc = q('.ed-timecode');
  const statusText = status ? status.textContent.trim() : '';
  const parseClock = (s) => {
    const m = /(\\d+):(\\d+)\\.(\\d+)/.exec((s || '').trim());
    if (!m) return null;
    return (+m[1]) * 60000 + (+m[2]) * 1000 + (+m[3]);
  };
  let pos = null, dur = null;
  if (tc) { const parts = tc.textContent.split('/'); pos = parseClock(parts[0]); dur = parseClock(parts[1]); }
  const fpsM = /([\\d.]+)fps/.exec(statusText);
  const aspM = /比例 ([\\d.]+)/.exec(statusText);
  const spdM = /×([\\d.]+)/.exec(statusText);
  const cueM = /(\\d+) 条/.exec(statusText);
  const host = q('#videoHost');
  const hr = host ? host.getBoundingClientRect() : null;
  return {
    statusText,
    playLabel: play ? play.getAttribute('aria-label') : null,
    playing: play ? /暂停/.test(play.getAttribute('aria-label')) : false,
    speedText: bar && bar.querySelector('.speed-combo .combo-text')
      ? bar.querySelector('.speed-combo .combo-text').textContent.trim() : null,
    speed: spdM ? parseFloat(spdM[1]) : null,
    fps: fpsM ? parseFloat(fpsM[1]) : null,
    aspect: aspM ? parseFloat(aspM[1]) : null,
    positionMs: pos, durationMs: dur,
    cueCount: cueM ? +cueM[1] : null,
    overlay: overlay ? {
      posX: overlay.dataset.posX, posY: overlay.dataset.posY,
      scaleX: overlay.dataset.scaleX, scaleY: overlay.dataset.scaleY,
      text: overlay.textContent.trim()
    } : null,
    handleCount: document.querySelectorAll('.ed-handle').length,
    modalOpen: !!modal,
    modalTitle: modal ? (modal.querySelector('.modal-title') || {}).textContent.trim() : null,
    waitingBanner: !!q('[data-testid="edit-host-waiting"]'),
    currentRow: (() => {
      const row = document.querySelector('.ed-cue-row.current .c-no');
      return row ? row.textContent.trim() : null;
    })(),
    selectedRow: (() => {
      const row = document.querySelector('.ed-cue-row.selected .c-no');
      return row ? row.textContent.trim() : null;
    })(),
    firstRowTimes: (() => {
      const row = document.querySelector('.ed-cue-row');
      if (!row) return null;
      const inputs = row.querySelectorAll('.c-time');
      return Array.from(inputs).map((i) => i.value);
    })(),
    hostRect: hr ? { x: hr.x, y: hr.y, w: hr.width, h: hr.height, dpr: window.devicePixelRatio } : null,
    hostClassName: host ? host.className : null,
    hostBg: host ? getComputedStyle(host).backgroundColor : null,
    layerBg: (() => {
      const bg = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).backgroundColor : null; };
      const shield = document.querySelector('.ed-shield');
      const bands = shield ? Array.from(shield.querySelectorAll('i')).map((i) => ({
        cls: i.className, bg: getComputedStyle(i).backgroundColor,
        rect: { x: i.offsetLeft, y: i.offsetTop, w: i.offsetWidth, h: i.offsetHeight }
      })) : [];
      const frame = document.querySelector('.ed-stage-frame');
      const corners = document.querySelectorAll('.ed-corner');
      return {
        content: bg('.ed-content'),
        waveProgress: bg('.ed-wave-progress'),
        videoEmpty: document.querySelector('.ed-video-empty') ? 'present' : 'absent',
        shieldBands: bands,
        stageFrame: frame ? getComputedStyle(frame).backgroundColor : null,
        corners: Array.from(corners).map((c) => ({ cls: c.className, bg: getComputedStyle(c).backgroundColor })),
        overlay: bg('.ed-overlay')
      };
    })(),
    stageVars: (() => {
      if (!host) return null;
      const cs = getComputedStyle(host);
      return { x: cs.getPropertyValue('--stage-x'), y: cs.getPropertyValue('--stage-y'),
        w: cs.getPropertyValue('--stage-w'), h: cs.getPropertyValue('--stage-h') };
    })(),
    ancestorChain: (() => {
      if (!host) return null;
      const out = [];
      let el = host;
      while (el && el !== document.documentElement) {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const cls = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '';
        out.push({
          tag: el.tagName.toLowerCase(), id: el.id || null, cls,
          bg: cs.backgroundColor, opacity: cs.opacity,
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
        });
        el = el.parentElement;
      }
      return out;
    })(),
    hitAtCenter: (() => {
      if (!host) return null;
      const r = host.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const el = document.elementFromPoint(x, y);
      if (!el) return null;
      const chain = [];
      let e = el;
      while (e && e !== document.documentElement) {
        const cs = getComputedStyle(e);
        const cls = typeof e.className === 'string' ? e.className : (e.className && e.className.baseVal) || '';
        chain.push({ tag: e.tagName.toLowerCase(), id: e.id || null, cls, bg: cs.backgroundColor });
        e = e.parentElement;
      }
      const topCls = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '';
      return { x: Math.round(x), y: Math.round(y),
        top: { tag: el.tagName.toLowerCase(), id: el.id || null, cls: topCls,
          bg: getComputedStyle(el).backgroundColor }, chain };
    })()
  };
})()`

async function snap(win) {
  const raw = await win.webContents.executeJavaScript(SNAPSHOT_JS)
  return raw
}

async function waitFor(win, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await snap(win)
    if (predicate(last)) return last
    await sleep(80)
  }
  throw new Error(`等待超时：${label}（最后状态：${last ? last.statusText : '无快照'}）`)
}

async function clickNav(win) {
  await win.webContents.executeJavaScript(`(() => {
    const byText = (nodes, text) => Array.from(nodes).find((n) => n.textContent.trim() === text);
    const nav = byText(document.querySelectorAll('.nav-item'), '字幕编辑');
    if (!nav) throw new Error('找不到导航：字幕编辑');
    nav.click();
  })()`)
}

async function clickToolbarButton(win, titleRe) {
  await win.webContents.executeJavaScript(`(() => {
    const re = new RegExp(${JSON.stringify(titleRe)});
    const btn = Array.from(document.querySelectorAll('#editMediaBar .m-btn'))
      .find((b) => re.test(b.getAttribute('title') || ''));
    if (!btn) throw new Error('找不到工具条按钮：' + ${JSON.stringify(titleRe)});
    btn.click();
  })()`)
}

async function pickSpeed(win, label) {
  await win.webContents.executeJavaScript(`(() => {
    const combo = document.querySelector('.speed-combo');
    if (!combo) throw new Error('找不到倍速 Combo');
    combo.querySelector('.combo-trigger').click();
  })()`)
  await sleep(150)
  await win.webContents.executeJavaScript(`(() => {
    const item = Array.from(document.querySelectorAll('.speed-combo .combo-item'))
      .find((n) => n.textContent.trim() === ${JSON.stringify(label)});
    if (!item) throw new Error('找不到倍速项：' + ${JSON.stringify(label)});
    item.click();
  })()`)
  await sleep(200)
}

async function dragOverlay(win, kind, dx, dy) {
  return win.webContents.executeJavaScript(`(() => {
    const target = ${kind === 'handle-se'}
      ? document.querySelector('[data-handle="se"]')
      : document.querySelector('.ed-overlay-text');
    if (!target) throw new Error('拖拽目标不存在：' + ${kind});
    const r = target.getBoundingClientRect();
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const base = { bubbles: true, pointerId: 1, isPrimary: true, button: 0,
      clientX: cx, clientY: cy };
    target.dispatchEvent(new PointerEvent('pointerdown', base));
    window.dispatchEvent(new PointerEvent('pointermove', {
      ...base, clientX: cx + ${dx}, clientY: cy + ${dy}
    }));
    window.dispatchEvent(new PointerEvent('pointerup', {
      ...base, clientX: cx + ${dx}, clientY: cy + ${dy}
    }));
    return { x: cx, y: cy };
  })()`)
}

// 整机 rAF 基准：3s 采样，期间滚动 cue 表 + 时间轴滚轮制造真实重排负载。
async function perfBenchmark(win, ms) {
  return win.webContents.executeJavaScript(`(async () => {
    const intervals = [];
    const start = performance.now();
    let last = start;
    const scroll = document.querySelector('.ed-cue-scroll');
    const canvas = document.querySelector('.ed-timeline-canvas');
    const stim = setInterval(() => {
      if (scroll) scroll.scrollTop = Math.random() * Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    }, 250);
    await new Promise((resolve) => {
      function frame(now) {
        intervals.push(now - last);
        last = now;
        if (now - start >= ${ms}) return resolve();
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    clearInterval(stim);
    const sorted = intervals.slice().sort((a, b) => a - b);
    const elapsed = performance.now() - start;
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    return {
      frames: intervals.length,
      elapsedMs: Math.round(elapsed),
      avgFps: +(intervals.length / elapsed * 1000).toFixed(2),
      p95Ms: +p95.toFixed(2),
      maxMs: +sorted[sorted.length - 1].toFixed(2)
    };
  })()`)
}

// 置顶 + 前置：helper 跨进程 SetForegroundWindow 会被前台锁拒绝，属主线程 moveTop 权限更高。
function raiseWindow(win) {
  try {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
    win.show()
    win.focus()
  } catch (error) {
    log('raise-err', String(error))
  }
}

async function shoot(win, name) {
  try {
    const png = await win.webContents.capturePage()
    const file = path.join(SHOT_DIR, `p6_live_${TAG}_${name}.png`)
    fs.writeFileSync(file, png.toPNG())
    report.screenshots.push(path.relative(ROOT, file))
    log('shot', path.relative(ROOT, file))
  } catch (error) {
    log('shot-err', String(error))
  }
}

// ------------------------------------------------------------------
// 主流程
// ------------------------------------------------------------------
let finished = false
function finish(code, info) {
  if (finished) return
  finished = true
  report.finishedAt = new Date().toISOString()
  // 记录本轮 daemon pid（子窗探针拿到），供退出后独立残留快照比对。
  const kids = report.childrenProbe?.children || []
  report.daemonPids = [...new Set(kids.map((c) => c.pid).filter(Boolean))]
  // sidecar 先落盘；残留复核在 Electron 退出后由独立探针步骤完成（主进程 window-all-closed
  // 会直接 app.quit，finish 内来不及跑退出后快照）。
  fs.writeFileSync(SIDECAR, JSON.stringify(report, null, 2))
  console.log('\n=== LIVE CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
  if (consoleErrors.length) consoleErrors.forEach((e) => console.log('  [console.error]', e))
  try { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch { /* ignore */ }
  setTimeout(() => app.exit(code), 300)
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) { finish(2, '主进程未创建窗口'); return }

  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ level, message, line, sourceId: sourceId || null })
  })
  win.webContents.on('preload-error', (_e, _p, error) => consoleErrors.push({ level: 3, message: 'preload: ' + error }))
  win.webContents.on('render-process-gone', (_e, details) => consoleErrors.push({ level: 3, message: 'render-gone: ' + details.reason }))
  // 兜底捕获未被 console-message 上报的运行时异常（带堆栈）。
  await win.webContents.executeJavaScript(`(() => {
    window.__liveErrors = [];
    window.addEventListener('error', (e) => {
      window.__liveErrors.push(String(e.message || e.error) + (e.filename ? ' @' + e.filename + ':' + e.lineno : ''));
    });
    window.addEventListener('unhandledrejection', (e) => {
      window.__liveErrors.push('rejection: ' + String(e.reason && e.reason.message || e.reason));
    });
  })()`)

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1000)

  report.display = {
    scaleFactor: screen.getPrimaryDisplay().scaleFactor,
    sizeCss: screen.getPrimaryDisplay().size,
    forceScaleFactor: SF_RAW || null
  }
  log('display', report.display)

  // 跑前进程快照（electron / python / pythonw 计数）。
  const beforeSidecar = path.join(LOG_DIR, `p6-live-${TAG}-before.json`)
  const before = await runPyProbe(U07_PROBE, ['snapshot'], beforeSidecar)
  report.beforeSnapshot = before.json ? before.json.processes : null

  try {
    await clickNav(win)
    await waitFor(win, (s) => !!s.hostRect, 3000, '编辑页挂载')
    await sleep(200)

    let initial = await snap(win)
    report.editorReady = !initial.waitingBanner
    record('editor-ready', report.editorReady ? 'pass' : 'red',
      { waitingBanner: initial.waitingBanner, statusText: initial.statusText })

    if (!report.mediaExists) {
      record('media-fixture', 'red', { media: MEDIA, exists: false })
      throw new Error('样例媒体不存在：' + MEDIA)
    }
    record('media-fixture', 'pass', { media: MEDIA })

    // ---- 打开视频 → 等 ready ----
    await clickToolbarButton(win, '打开视频')
    let ready = null
    let liveAvailable = false
    try {
      ready = await waitFor(
        win,
        (s) => /就绪/.test(s.statusText),
        20000,
        '播放器 ready'
      )
      liveAvailable = true
      record('player-ready', 'pass', {
        fps: ready.fps, aspect: ready.aspect, durationMs: ready.durationMs,
        positionMs: ready.positionMs, speed: ready.speedText
      })
    } catch (error) {
      const failed = await snap(win)
      record('player-ready', 'red', { error: String(error), statusText: failed.statusText })
      report.observations.push('live 链路未就绪：后续播放 / 步进 / 倍速 / 子窗几何断言跳过，不伪造数字。')
    }

    if (liveAvailable) {
      await sleep(300)
      const paused = await snap(win)
      await shoot(win, 'ready_paused')

      // 子窗枚举探针：观测 mpv 子窗可见、落在 host 客户区内部、宽高比贴近视频 aspect。
      // 严格逐像素对齐以 U-07 spike 两轮 rect 证据为准（本脚本只做整机复核，不重算 letterbox）。
      const host = paused.hostRect
      if (host) {
        const dpr = Math.round(host.dpr * 100) / 100
        const expected = {
          x: Math.round(host.x * dpr), y: Math.round(host.y * dpr),
          w: Math.round(host.w * dpr), h: Math.round(host.h * dpr)
        }
        // 屏幕坐标物理期望：Electron bounds 为 DIP，× scaleFactor 折物理原点，
        // 再加客户区相对物理偏移（DPI-aware 探针读回的 rectScreen 与此 1:1）。
        const bounds = win.getBounds()
        const sf = report.display?.scaleFactor || dpr
        const expectedScreen = {
          x: Math.round(bounds.x * sf) + expected.x,
          y: Math.round(bounds.y * sf) + expected.y,
          w: expected.w, h: expected.h
        }
        const hwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0))
        const childSidecar = path.join(LOG_DIR, `p6-live-${TAG}-children.json`)
        const probe = await runPyProbe(CHILDREN_PROBE, [
          '--hwnd', String(hwnd),
          '--expected-rect', JSON.stringify(expected),
          '--expected-screen-rect', JSON.stringify(expectedScreen)
        ], childSidecar)
        report.childrenProbe = probe.json
        const kids = (probe.json && probe.json.children) || []
        const widget = kids.find((c) => /RenderWidgetHost|D3D/i.test(c.className || ''))
        const mpvChild = kids.find((c) => c.visible && c.rectInHost &&
          c.rectInHost.w > 0 && /mpv|VTPlayer/i.test(c.className || ''))
        const innerMpv = kids.find((c) => c.className === 'mpv')
        let geometry = { insideWidget: false, aspect: null, aspectOk: null, sizeMatchHost: null }
        if (mpvChild) {
          const r = mpvChild.rectInHost
          const widgetR = widget?.rectInHost
          geometry.insideWidget = !widgetR || (r.x >= -1 && r.y >= -1 &&
            r.x + r.w <= widgetR.w + 1 && r.y + r.h <= widgetR.h + 1)
          geometry.aspect = r.h > 0 ? +(r.w / r.h).toFixed(3) : null
          geometry.aspectOk = paused.aspect
            ? Math.abs(geometry.aspect - paused.aspect) <= 0.35 : null
          geometry.sizeMatchHost = host ? Math.abs(r.w - host.w) <= 2 && Math.abs(r.h - host.h) <= 2 : null
        }
        // stage 内容区（host 相对 CSS px，letterbox 后真实视频区）；边缘误差对它比对，
        // 不再对整个 host（host 含 letterbox 黑边，旧口径 maxAbs 数百 px 属口径错误）。
        const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0 }
        const stageCss = paused.stageVars
          ? { x: num(paused.stageVars.x), y: num(paused.stageVars.y),
              w: num(paused.stageVars.w), h: num(paused.stageVars.h) }
          : null
        // 屏幕取证引用矩形（供 BitBlt 截图与彩条分析）。
        report.screenRefs = {
          hostCss: host, dpr, expected, expectedScreen, stageCss,
          hostWindowRect: probe.json?.hostRect || null,
          childScreen: mpvChild?.rectScreen || null,
          childHwnd: mpvChild?.hwnd || null,
          mpvHwnd: innerMpv?.hwnd || null
        }
        // 门禁口径：mpv 子窗可见、非零、落在渲染控件内；逐分量物理 diff 见 strictChecks。
        const pass = !!mpvChild && geometry.insideWidget
        record('child-window-rect', pass ? 'pass' : 'red', {
          expectedHostPhysical: expected, expectedScreen, hostCss: host,
          hostClassName: paused.hostClassName,
          hostBg: paused.hostBg, contentBg: paused.contentBg,
          layerBg: paused.layerBg, stageVars: paused.stageVars,
          ancestorChain: paused.ancestorChain, hitAtCenter: paused.hitAtCenter,
          hostWindowRect: probe.json?.hostRect || null,
          dpiAwareness: probe.json?.dpiAwareness || null,
          aspect: paused.aspect, geometry, widget: widget?.rectInHost,
          childCount: kids.length,
          children: kids.map((c) => ({ hwnd: c.hwnd, pid: c.pid, className: c.className,
            rectScreen: c.rectScreen, rectInHost: c.rectInHost, visible: c.visible })),
          strictChecks: (probe.json && probe.json.checks) || []
        })
      } else {
        record('child-window-rect', 'red', { reason: 'host rect 不可读' })
      }

      // ---- 播放 1.5s ----
      const p0 = await snap(win)
      await clickToolbarButton(win, '播放|暂停')
      await sleep(1500)
      const p1 = await snap(win)
      await shoot(win, 'playing')
      const advanced = (p1.positionMs ?? 0) - (p0.positionMs ?? 0)
      // 1.5s 观测窗内含 mpv 起播 / 状态帧节流，前进 >400ms 即证明播放头真实走动。
      record('play-advances', advanced > 400 ? 'pass' : 'red',
        { from: p0.positionMs, to: p1.positionMs, advancedMs: advanced, playing: p1.playing })

      // ---- 屏幕级 BitBlt 取证（播放中；capturePage 抓不到原生子窗） ----
      raiseWindow(win)
      await sleep(300)
      await runScreenCapture(win)

      // ---- 暂停稳定 ----
      await clickToolbarButton(win, '播放|暂停')
      await sleep(300)
      const q0 = await snap(win)
      await sleep(250)
      const q1 = await snap(win)
      const drift = (q1.positionMs ?? 0) - (q0.positionMs ?? 0)
      record('pause-holds', drift < 120 ? 'pass' : 'red',
        { from: q0.positionMs, to: q1.positionMs, driftMs: drift, playing: q1.playing })
      await shoot(win, 'paused')

      // ---- 步进 1 帧 ----
      const s0 = await snap(win)
      await clickToolbarButton(win, '下一帧')
      await sleep(350)
      const s1 = await snap(win)
      const stepMs = (s1.positionMs ?? 0) - (s0.positionMs ?? 0)
      record('step-frame', stepMs >= 10 && stepMs <= 160 ? 'pass' : 'red',
        { from: s0.positionMs, to: s1.positionMs, stepMs, fps: s1.fps })

      // ---- 2× / 1× 位移比 ----
      await pickSpeed(win, '2×')
      const sp2 = await snap(win)
      const r0 = await snap(win)
      await clickToolbarButton(win, '播放|暂停')
      await sleep(1000)
      const r1 = await snap(win)
      await clickToolbarButton(win, '播放|暂停')
      const d2 = (r1.positionMs ?? 0) - (r0.positionMs ?? 0)
      await pickSpeed(win, '1×')
      const t0 = await snap(win)
      await clickToolbarButton(win, '播放|暂停')
      await sleep(1000)
      const t1 = await snap(win)
      await clickToolbarButton(win, '播放|暂停')
      const d1 = (t1.positionMs ?? 0) - (t0.positionMs ?? 0)
      const ratio = d1 > 0 ? +(d2 / d1).toFixed(2) : null
      // 1s 观测窗含播放命令延迟与 ~40ms 状态帧节流，固定延迟同时抬高两侧位移；
      // 2×/1× 比值 ≥1.25 即证明倍速真实生效（原始 d2/d1 一并入报告）。
      record('speed-ratio', ratio !== null && ratio >= 1.25 ? 'pass' : 'red',
        { speed2x: sp2.speedText, d2Ms: d2, d1Ms: d1, ratio })
    }

    // ---- 载入 2000 cue 字幕 ----
    await clickToolbarButton(win, '打开字幕')
    let cues = null
    try {
      cues = await waitFor(win, (s) => (s.cueCount ?? 0) >= CUE_COUNT, 15000, '字幕载入')
      record('subtitle-load', 'pass', { cueCount: cues.cueCount })
    } catch (error) {
      cues = await snap(win)
      record('subtitle-load', 'red', { error: String(error), cueCount: cues.cueCount })
    }

    if ((cues.cueCount ?? 0) >= CUE_COUNT && liveAvailable) {
      try {
        // 选中第一条可见 cue → overlay 把手出现（表格行绑 onMouseDown，需派发 mousedown）。
        await win.webContents.executeJavaScript(`(() => {
          const row = document.querySelector('.ed-cue-row');
          if (row) row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        })()`)
        await sleep(300)
        const sel = await snap(win)
        record('overlay-handles', sel.handleCount === 8 ? 'pass' : 'red',
          { handleCount: sel.handleCount, overlay: sel.overlay,
            currentRow: sel.currentRow, selectedRow: sel.selectedRow,
            firstRowTimes: sel.firstRowTimes })
        await shoot(win, 'handles')

        if (sel.overlay) {
          // 拖文字：data-pos-x/y 应从空变为 PlayRes 坐标。
          const beforeDrag = await snap(win)
          await dragOverlay(win, 'text', 40, 20)
          await sleep(200)
          const afterText = await snap(win)
          const posChanged = beforeDrag.overlay?.posX !== afterText.overlay?.posX ||
            beforeDrag.overlay?.posY !== afterText.overlay?.posY
          record('overlay-drag-pos', posChanged ? 'pass' : 'red',
            { before: beforeDrag.overlay, after: afterText.overlay })

          // 拖右下把手：scale-x/y 应变化（或落在 10–1000% 钳制边界）。
          const beforeScale = await snap(win)
          await dragOverlay(win, 'handle-se', -30, -30)
          await sleep(200)
          const afterScale = await snap(win)
          const scaleChanged = beforeScale.overlay?.scaleX !== afterScale.overlay?.scaleX ||
            beforeScale.overlay?.scaleY !== afterScale.overlay?.scaleY
          record('overlay-drag-scale', scaleChanged ? 'pass' : 'red',
            { before: beforeScale.overlay, after: afterScale.overlay })
        } else {
          record('overlay-drag-pos', 'skip', { reason: 'overlay 未渲染，无当前条或内容区为零' })
          record('overlay-drag-scale', 'skip', { reason: 'overlay 未渲染' })
        }
      } catch (error) {
        record('overlay-interact', 'red', { error: String(error && error.stack || error) })
      }
    }

    // ---- 2000 cue 整机 rAF 基准 ----
    if ((cues.cueCount ?? 0) >= CUE_COUNT) {
      raiseWindow(win)
      await sleep(300)
      const visibility = await win.webContents.executeJavaScript(
        `document.visibilityState + '/' + (document.hasFocus() ? 'focused' : 'blurred')`)
      const perf = await perfBenchmark(win, 3000)
      perf.visibility = visibility
      report.perf = perf
      record('perf-2000cue', perf.avgFps >= 55 && perf.p95Ms <= 20 ? 'pass' : 'red', perf)
    }

    // ---- 脏退出：改文本 → 关窗 → 弹窗 → 取消 ----
    let dirtyEditable = true
    let dirtyDiag = null
    try {
      dirtyDiag = await win.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('.ed-cue-row .c-text');
        if (!input) return { found: false };
        input.focus();
        input.value = '改写后的测试文本';
        input.blur();
        return { found: true, value: input.value };
      })()`)
    } catch (error) {
      dirtyEditable = false
      record('dirty-flag', 'skip', { reason: String(error && error.message || error) })
    }
    if (dirtyEditable) {
      await sleep(300)
      const dirty = await snap(win)
      record('dirty-flag', /● 未保存/.test(dirty.statusText) ? 'pass' : 'red',
        { statusText: dirty.statusText, diag: dirtyDiag })

      await win.webContents.executeJavaScript(`(() => { window.winControls && window.winControls.close(); })()`)
      await sleep(500)
      const modal = await snap(win)
      const windowAlive = !win.isDestroyed() && BrowserWindow.getAllWindows().length > 0
      record('dirty-modal', modal.modalOpen ? 'pass' : 'red',
        { modalOpen: modal.modalOpen, modalTitle: modal.modalTitle, windowAlive })
      await shoot(win, 'dirty_modal')

      if (modal.modalOpen) {
        await win.webContents.executeJavaScript(`(() => {
          const btns = Array.from(document.querySelectorAll('.modal-foot .btn'));
          const cancel = btns.find((b) => !b.classList.contains('btn-primary')) || btns[0];
          if (cancel) cancel.click();
        })()`)
        await sleep(200)
        const afterCancel = await snap(win)
        record('dirty-modal-cancel', !afterCancel.modalOpen ? 'pass' : 'red',
          { modalOpen: afterCancel.modalOpen })
      }
    }

    // 最大化截图（ bounds 对照）。
    try {
      win.maximize()
      await sleep(400)
      await shoot(win, 'maximized')
      win.unmaximize()
      await sleep(200)
    } catch (error) {
      log('maximize-err', String(error))
    }

    // 合并渲染层 error 钩子；passive preventDefault 属浏览器警告，单列不计入错误门禁。
    let liveErrors = []
    try {
      liveErrors = await win.webContents.executeJavaScript(`window.__liveErrors || []`)
    } catch { /* 页面已销毁时忽略 */ }
    const realErrors = consoleErrors.filter((e) =>
      !/Unable to preventDefault/i.test(String(e.message)))
    const passiveWarnings = consoleErrors.filter((e) =>
      /Unable to preventDefault/i.test(String(e.message)))
    report.consoleErrors = { real: realErrors, passiveWarnings: passiveWarnings, liveErrors }
    record('console-errors', realErrors.length === 0 && liveErrors.length === 0 ? 'pass' : 'red',
      { real: realErrors, passiveWarningCount: passiveWarnings.length, liveErrors })

    const failed = Object.values(report.checks).filter((c) => c.status === 'red')
    const info = JSON.stringify({
      checks: Object.fromEntries(Object.entries(report.checks).map(([k, v]) => [k, v.status])),
      perf: report.perf,
      daemonPids: report.daemonPids,
      problems: report.problems
    }, null, 2)
    finish(failed.length ? 1 : 0, info)
  } catch (error) {
    report.problems.push(String(error && error.stack || error))
    log('fatal', report.problems[report.problems.length - 1])
    finish(2, 'live 检查异常：' + report.problems[report.problems.length - 1])
  }
})

app.on('window-all-closed', () => app.quit())
process.on('SIGINT', () => app.exit(0))
