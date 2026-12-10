// @version 4.22.5

// test:transparent —— 透明主窗口专项检查（P6-2 / P6-5 透明回归口径）。
//
// 口径（P6-5 页面级 shield 落地后）：
//   1. 非 edit 页：body / .content-host 计算背景 alpha=0（透明祖先链），
//      .page.active 计算背景 alpha=1；每页 3×3 九点采样落在不透明祖先链内。
//   2. edit 页：允许 .ed-page 透明，不透明底色由页面级 .ed-shield 四向遮罩承担：
//      (a) shield 存在；非 live 四带覆盖整页（band 面积之和 ≈ 页面面积，无缝隙）；
//      (b) 非 live 整页等效不透明：窗口移到桌面两个不同背景位置 A/B，窗口区域
//          BitBlt 两次逐像素差分，洞外 diff 像素 = 0；
//      (c) live 洞 = stage 矩形：洞外窗口区域同样双位置差分 = 0；洞内彩条像素 >0
//          （顶层窗 PrintWindow，z-order 无关通道）。九点采样落洞内标 inside-hole，不判失败。
//   3. 断言 winControls / playerControls / api.playerCommand 预加载平面就位；
//   4. setBounds / maximize / restore 几何与渲染正常，consoleErrors=0。
// 注意：不调用真实外网；playerCommand 无效 action 仅验证本地拒绝链路。
'use strict'

const { app, BrowserWindow, dialog, screen } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, '..', '视频工具箱')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const MPV_DIR = (process.env.VT_MPV_DIR || path.join(PYTHON_ROOT, 'tools', 'mpv')).trim()
const DEFAULT_MEDIA = path.join(PYTHON_ROOT, 'data', 'tmp', 'spike_media', 'gen.mp4')
const MEDIA = (process.env.LIVE_MEDIA || DEFAULT_MEDIA).trim()
const SHOT_DIR = path.join(ROOT, 'docs', 'round7', 'spike-shots')
const DIFF_PY = path.join(__dirname, 'editor', 'transparent_diff.py')
const SCREEN_SHOT_PY = path.join(__dirname, 'editor', 'live_screen_shot.py')
fs.mkdirSync(SHOT_DIR, { recursive: true })

// 隔离真实用户配置与数据根；学习库零写入（全套隔离 env 沿用）。
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-transparent-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE
process.env.VT_MPV_DIR = MPV_DIR
process.env.VT_DATA_ROOT = TEMP_ROOT
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')
process.env.PYTHONUTF8 = '1'
process.env.PYTHONIOENCODING = 'utf-8'

// 文件选择桩：打开视频返回本地夹具；不弹真实原生对话框。
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [MEDIA] })

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const consoleErrors = []
let finished = false
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function finish(code, info, problems) {
  if (finished) return
  finished = true
  console.log('\n=== TRANSPARENT CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(JSON.stringify(info, null, 2))
  if (problems && problems.length) console.log('问题：\n - ' + problems.join('\n - '))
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

const watchdog = setTimeout(() => finish(5, '透明窗口专项检查超时'), 120000)
watchdog.unref?.()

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

async function shot(win, name) {
  const image = await win.webContents.capturePage()
  const file = path.join(SHOT_DIR, name)
  fs.writeFileSync(file, image.toPNG())
  return { file, bytes: image.toPNG().length }
}

function runPy(script, args, outFile) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON_EXE, [script, ...args], { cwd: ROOT, env: process.env })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d.toString('utf8') })
    child.stderr.on('data', (d) => { err += d.toString('utf8') })
    child.on('close', (code) => {
      let json = null
      try { json = JSON.parse(fs.readFileSync(outFile, 'utf8')) } catch { /* 探针未落盘 */ }
      resolve({ code, out: out.trim(), err: err.trim().slice(-300), json })
    })
    child.on('error', (error) => resolve({ code: -1, out, err: String(error), json: null }))
  })
}

function raiseWindow(win) {
  try {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
    win.show()
    win.focus()
  } catch (error) {
    /* 前台锁拒绝时忽略，差分仍以两张同位快照比对 */
  }
}

const alphaOf = (style) => {
  const match = /rgba?\(([^)]+)\)/.exec(style || '')
  if (!match) return style && style !== 'transparent' ? 1 : 0
  const parts = match[1].split(',').map((v) => parseFloat(v))
  return parts.length >= 4 ? parts[3] : 1
}

/** 渲染层 edit 页巡检：shield 四带矩形（页面相对 CSS px）、洞矩形、九点采样。 */
function editAuditScript() {
  return `(() => {
    const alphaOf = (style) => {
      const m = /rgba?\\(([^)]+)\\)/.exec(style || '');
      if (!m) return style && style !== 'transparent' ? 1 : 0;
      const p = m[1].split(',').map((v) => parseFloat(v));
      return p.length >= 4 ? p[3] : 1;
    };
    const page = document.querySelector('.ed-page');
    if (!page) return { error: 'no .ed-page' };
    const pr = page.getBoundingClientRect();
    const cs = getComputedStyle(page);
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const hole = {
      x: num(cs.getPropertyValue('--stage-x')),
      y: num(cs.getPropertyValue('--stage-y')),
      w: num(cs.getPropertyValue('--stage-w')),
      h: num(cs.getPropertyValue('--stage-h'))
    };
    const hostEl = document.querySelector('#videoHost');
    const hostRect = hostEl ? (() => { const r = hostEl.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })() : null;
    const hostVars = hostEl ? (() => { const cs = getComputedStyle(hostEl);
      return { x: cs.getPropertyValue('--stage-x'), y: cs.getPropertyValue('--stage-y'),
        w: cs.getPropertyValue('--stage-w'), h: cs.getPropertyValue('--stage-h') }; })() : null;
    const shield = document.querySelector('.ed-shield');
    const bands = shield ? Array.from(shield.querySelectorAll('i')).map((i) => {
      const r = i.getBoundingClientRect();
      return {
        cls: i.className,
        bg: getComputedStyle(i).backgroundColor,
        rect: { x: Math.round(r.left - pr.left), y: Math.round(r.top - pr.top),
                w: Math.round(r.width), h: Math.round(r.height) }
      };
    }) : [];
    const pageArea = Math.round(pr.width * pr.height);
    const bandArea = bands.reduce((sum, b) => sum + Math.max(0, b.rect.w) * Math.max(0, b.rect.h), 0);
    const samples = [];
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        const x = pr.left + (pr.width * (c + 0.5)) / 3;
        const y = pr.top + (pr.height * (r + 0.5)) / 3;
        const el = document.elementFromPoint(x, y);
        const insideHole = hole.w > 0 && hole.h > 0 &&
          x >= pr.left + hole.x && x <= pr.left + hole.x + hole.w &&
          y >= pr.top + hole.y && y <= pr.top + hole.y + hole.h;
        let node = el;
        let opaqueAncestor = false;
        let topBg = null;
        while (node && node !== document.body) {
          const bg = getComputedStyle(node).backgroundColor;
          if (topBg === null) topBg = bg;
          if (alphaOf(bg) >= 1) { opaqueAncestor = true; break; }
          if (node === page) break;
          node = node.parentElement;
        }
        samples.push({
          x: Math.round(x), y: Math.round(y),
          top: el ? (el.className && el.className.toString ? el.className.toString().split(' ')[0] : el.tagName) : null,
          topBg, covered: opaqueAncestor, insideHole
        });
      }
    }
    return {
      pageBg: cs.backgroundColor,
      dpr: window.devicePixelRatio,
      hostRect, hostVars,
      pageRect: { x: Math.round(pr.left), y: Math.round(pr.top), w: Math.round(pr.width), h: Math.round(pr.height) },
      hole, bands, pageArea, bandArea, bandCoverage: pageArea > 0 ? +(bandArea / pageArea).toFixed(4) : null,
      samples
    };
  })()`
}

/** 非 edit 页巡检：body/host 透明、活动页不透明、九点采样。 */
function auditScript() {
  return `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const items = Array.from(document.querySelectorAll('.nav-item'));
    const navLabels = items.map((item) => {
      const label = item.querySelector('.ni-label');
      return label ? label.textContent.trim() : (item.textContent || '').trim();
    });
    const pages = [];
    const problems = [];
    const alphaOf = (style) => {
      const match = /rgba?\\(([^)]+)\\)/.exec(style || '');
      if (!match) return style && style !== 'transparent' ? 1 : 0;
      const parts = match[1].split(',').map((v) => parseFloat(v));
      return parts.length >= 4 ? parts[3] : 1;
    };
    const sampleNine = (active) => {
      const rect = active.getBoundingClientRect();
      const points = [];
      for (let r = 0; r < 3; r += 1) {
        for (let c = 0; c < 3; c += 1) {
          const x = rect.left + (rect.width * (c + 0.5)) / 3;
          const y = rect.top + (rect.height * (r + 0.5)) / 3;
          const el = document.elementFromPoint(x, y);
          let node = el;
          let opaqueAncestor = false;
          let topBg = null;
          while (node && node !== document.body) {
            const bg = getComputedStyle(node).backgroundColor;
            if (topBg === null) topBg = bg;
            if (alphaOf(bg) >= 1) { opaqueAncestor = true; break; }
            if (node === active) break;
            node = node.parentElement;
          }
          points.push({
            x: Math.round(x), y: Math.round(y),
            top: el ? (el.className && el.className.toString ? el.className.toString().split(' ')[0] : el.tagName) : null,
            topBg, covered: opaqueAncestor
          });
        }
      }
      return points;
    };
    for (let i = 0; i < items.length; i += 1) {
      items[i].click();
      await sleep(450);
      const active = document.querySelector('.page.active');
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const hostEl = document.querySelector('.content-host') || document.body;
      const hostBg = getComputedStyle(hostEl).backgroundColor;
      const pageBg = active ? getComputedStyle(active).backgroundColor : null;
      const feature = active ? (active.getAttribute('data-feature') || active.className.split(' ')[0]) : null;
      if (alphaOf(bodyBg) > 0) problems.push('body 背景非透明：' + bodyBg);
      if (alphaOf(hostBg) > 0) problems.push('content-host 背景非透明：' + hostBg);
      if (!active) {
        problems.push('无活动页面（导航：' + navLabels[i] + '）');
        pages.push({ nav: navLabels[i], feature, active: false });
        continue;
      }
      if (feature === 'edit') {
        // edit 页根层允许透明；不透明由页面级 shield 承担，断言在 editAudit 块完成。
        pages.push({ nav: navLabels[i], feature, pageBg, bodyBg, hostBg, active: true, editPage: true });
        continue;
      }
      if (alphaOf(pageBg) < 1) problems.push('页面「' + feature + '」背景不透明不足：' + pageBg);
      const samples = sampleNine(active);
      const gaps = samples.filter((p) => !p.covered);
      if (gaps.length) {
        problems.push('页面「' + feature + '」九点采样存在透明空隙：' + JSON.stringify(gaps.slice(0, 3)));
      }
      pages.push({ nav: navLabels[i], feature, pageBg, bodyBg, hostBg, active: true, samples });
    }
    return { navLabels, pageCount: pages.length, pages, problems };
  })()`
}

/** 双位置 BitBlt 差分：窗口移到 A/B 两个背景位置，窗口区域各截一次，逐像素比对。 */
async function dualPositionDiff(win, holePhys, tag) {
  const sf = screen.getPrimaryDisplay().scaleFactor || 1
  const wa = screen.getPrimaryDisplay().workAreaSize
  const size = { width: 1080, height: 720 }
  const phys = (bounds) => ({
    x: Math.round(bounds.x * sf), y: Math.round(bounds.y * sf),
    w: Math.round(bounds.width * sf), h: Math.round(bounds.height * sf)
  })
  const positions = [
    { x: 24, y: 24 },
    { x: Math.max(24, Math.round(wa.width - size.width - 24)), y: 120 }
  ]
  const snaps = []
  for (let i = 0; i < positions.length; i += 1) {
    win.setBounds({ ...size, ...positions[i] })
    await sleep(500)
    raiseWindow(win)
    await sleep(300)
    const bounds = win.getBounds()
    const rect = phys(bounds)
    const dom = await win.webContents.executeJavaScript(`(() => {
      const host = document.querySelector('#videoHost');
      const r = host ? host.getBoundingClientRect() : null;
      return { innerW: window.innerWidth, innerH: window.innerHeight, dpr: window.devicePixelRatio,
        host: r ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null };
    })()`)
    const png = path.join(SHOT_DIR, `p6_transparent_${tag}_${i === 0 ? 'A' : 'B'}.png`)
    const outJson = path.join(SHOT_DIR, `p6_transparent_${tag}_${i === 0 ? 'A' : 'B'}.json`)
    const res = await runPy(DIFF_PY, ['snap', '--rect', JSON.stringify(rect), '--out', png,
      '--cursor-x', '8', '--cursor-y', '8'], outJson)
    snaps.push({ rect, bounds, dom, png, snap: res.json?.shot || null })
  }
  const diffOut = path.join(SHOT_DIR, `p6_transparent_${tag}-diff.json`)
  const args = ['diff', '--a', snaps[0].png, '--b', snaps[1].png, '--out', diffOut]
  if (holePhys) args.push('--hole', JSON.stringify(holePhys))
  const diffRes = await runPy(DIFF_PY, args, diffOut)
  return { positions, snaps, diff: diffRes.json?.analysis || null, diffSidecar: diffOut }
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
  win.webContents.on('preload-error', (_event, _path, error) => consoleErrors.push('preload: ' + error))
  win.webContents.on('render-process-gone', (_event, details) => consoleErrors.push('render-gone: ' + details.reason))

  try {
    await waitForLoad(win)
    await sleep(900)

    const problems = []
    const step = async (label, script) => {
      try {
        return await win.webContents.executeJavaScript(script)
      } catch (error) {
        throw new Error('步骤「' + label + '」执行失败：' + String(error && error.message || error))
      }
    }

    // 1) preload 平面：winControls + playerControls + api.playerCommand
    const bridge = await step('bridge', `(async () => ({
      winControls: {
        minimize: typeof window.winControls?.minimize === 'function',
        toggleMaximize: typeof window.winControls?.toggleMaximize === 'function',
        close: typeof window.winControls?.close === 'function',
        onMaximizedChange: typeof window.winControls?.onMaximizedChange === 'function'
      },
      playerControls: {
        playerRect: typeof window.playerControls?.playerRect === 'function',
        onPlayerState: typeof window.playerControls?.onPlayerState === 'function'
      },
      playerCommand: typeof window.api?.playerCommand === 'function',
      playerCommandShape: await (async () => {
        try {
          const bad = await window.api.playerCommand({ action: 'nope' });
          return { invoked: true, rejected: bad && bad.ok === false && bad.error?.code === 'invalid-request' };
        } catch (error) {
          return { invoked: false, error: String(error && error.message || error) };
        }
      })()
    }))()`)
    if (!bridge.playerCommand) problems.push('window.api.playerCommand 缺失')
    if (!bridge.playerControls.playerRect) problems.push('window.playerControls.playerRect 缺失')
    if (!bridge.playerControls.onPlayerState) problems.push('window.playerControls.onPlayerState 缺失')
    if (!bridge.winControls.minimize || !bridge.winControls.toggleMaximize || !bridge.winControls.close) {
      problems.push('winControls 平面缺失：' + JSON.stringify(bridge.winControls))
    }
    if (!(bridge.playerCommandShape && bridge.playerCommandShape.rejected)) {
      problems.push('player:command 本地拒绝链路异常：' + JSON.stringify(bridge.playerCommandShape))
    }

    // 2) 全页巡检（非 edit 页 page alpha=1；edit 页交 shield 断言块）
    const audit = await step('audit', auditScript())
    if (audit.problems.length) problems.push(...audit.problems)
    if (audit.pageCount < 7) problems.push('导航页数量异常：' + audit.pageCount)

    // 2a) edit 页非 live shield 断言（块 a：四带覆盖整页）
    await step('edit-nav', `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const item = Array.from(document.querySelectorAll('.nav-item')).find((n) => (n.textContent || '').includes('字幕编辑'));
      if (item) { item.click(); await sleep(400); }
    })()`)
    const editNonLive = await step('edit-audit', editAuditScript())
    const shieldBlock = { bands: editNonLive.bands, pageRect: editNonLive.pageRect,
      pageArea: editNonLive.pageArea, bandArea: editNonLive.bandArea,
      bandCoverage: editNonLive.bandCoverage, hole: editNonLive.hole, samples: editNonLive.samples }
    if (!editNonLive.bands || editNonLive.bands.length !== 4) {
      problems.push('edit 页 .ed-shield 四带缺失：' + (editNonLive.bands || []).length)
    } else if (editNonLive.bandCoverage == null || editNonLive.bandCoverage < 0.99) {
      problems.push(`非 live shield 未铺满整页：覆盖率 ${editNonLive.bandCoverage}（band ${editNonLive.bandArea} / page ${editNonLive.pageArea}）`)
    }
    const nonLiveGaps = (editNonLive.samples || []).filter((p) => !p.covered && !p.insideHole)
    if (nonLiveGaps.length) {
      problems.push('edit 页非 live 九点采样存在透明空隙：' + JSON.stringify(nonLiveGaps.slice(0, 3)))
    }

    // 2b) 非 live 整页双位置差分（块 b：洞外 diff = 0；非 live 无洞，整页比对）
    const nonLiveDiff = await dualPositionDiff(win, null, 'nonlive')
    const nlDiff = nonLiveDiff.diff || {}
    if (nlDiff.error) {
      problems.push('非 live 双位置差分失败：' + nlDiff.error)
    } else if (nlDiff.diffOutsideHole !== 0) {
      problems.push(`非 live 双位置差分洞外像素 ${nlDiff.diffOutsideHole} ≠ 0`)
    }

    // 2c) live 洞断言：打开样片 → ready → 暂停 → 洞外差分 + 洞内彩条（块 c）
    let liveBlock = null
    const mediaExists = fs.existsSync(MEDIA)
    if (!mediaExists) {
      problems.push('样例媒体不存在：' + MEDIA)
    } else {
      await step('open-video', `(async () => {
        const btn = Array.from(document.querySelectorAll('#editMediaBar .m-btn'))
          .find((b) => /打开视频/.test(b.getAttribute('title') || ''));
        if (btn) btn.click();
      })()`)
      let ready = null
      const deadline = Date.now() + 20000
      while (Date.now() < deadline) {
        await sleep(120)
        const snap = await step('live-snap', `(() => {
          const status = document.querySelector('#editStatusBar');
          return { statusText: status ? status.textContent.trim() : '' };
        })()`)
        if (/就绪/.test(snap.statusText)) { ready = snap; break }
      }
      if (!ready) {
        problems.push('live 链路未就绪（超时 20s），洞内彩条断言跳过')
      } else {
        await sleep(300)
        // 暂停，保证 A/B 两帧一致（洞内差分不计洞外之外的播放位移）。
        await step('pause', `(() => {
          const btn = Array.from(document.querySelectorAll('#editMediaBar .m-btn'))
            .find((b) => /播放|暂停/.test(b.getAttribute('aria-label') || ''));
          if (btn && /暂停/.test(btn.getAttribute('aria-label'))) btn.click();
        })()`)
        await sleep(300)
        const liveAudit = await step('live-audit', editAuditScript())
        const dpr = liveAudit.dpr || 1
        const hole = liveAudit.hole
        // hole 是 .ed-page 相对 CSS px；客户区相对 = 加 pageRect 偏移；frameless 透明窗客户区 == 窗口矩形。
        const pageOff = liveAudit.pageRect || { x: 0, y: 0 }
        const holeClientCss = hole && hole.w > 0 && hole.h > 0
          ? { x: hole.x + pageOff.x, y: hole.y + pageOff.y, w: hole.w, h: hole.h }
          : null
        const holePhys = holeClientCss
          ? { x: Math.round(holeClientCss.x * dpr), y: Math.round(holeClientCss.y * dpr),
              w: Math.round(holeClientCss.w * dpr), h: Math.round(holeClientCss.h * dpr) }
          : null
        const liveDiff = await dualPositionDiff(win, holePhys, 'live')
        const lvDiff = liveDiff.diff || {}
        // 顶层窗 PrintWindow（z-order 无关）：洞内彩条 >0。
        const topHwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0))
        const bounds = win.getBounds()
        const sf = screen.getPrimaryDisplay().scaleFactor || dpr
        const holeScreen = holePhys
          ? { x: Math.round(bounds.x * sf) + holePhys.x, y: Math.round(bounds.y * sf) + holePhys.y,
              w: holePhys.w, h: holePhys.h }
          : null
        let pwBars = null
        let pwAnalysis = null
        if (holePhys && topHwnd) {
          const pwSidecar = path.join(SHOT_DIR, 'p6_transparent_live-pw.json')
          const pwArgs = ['--tag', 'transparent-live', '--shots-dir', SHOT_DIR,
            '--out', pwSidecar,
            '--host-rect', JSON.stringify(holeScreen || holePhys),
            '--host-hwnd', String(topHwnd),
            '--host-rect-client', JSON.stringify(holePhys)]
          const pwRes = await runPy(SCREEN_SHOT_PY, pwArgs, pwSidecar)
          pwAnalysis = pwRes.json?.hostPrintWindow?.analysis || null
          pwBars = pwAnalysis && !pwAnalysis.error ? (pwAnalysis.barPxInsideHost ?? 0) : null
        }
        liveBlock = {
          holeCss: hole, holeClientCss, hostRect: liveAudit.hostRect, hostVars: liveAudit.hostVars,
          holePhysical: holePhys, holeScreenPhysical: holeScreen,
          shieldBands: liveAudit.bands, samples: liveAudit.samples,
          dualPosition: { positions: liveDiff.positions, diff: lvDiff, diffSidecar: liveDiff.diffSidecar,
            snaps: liveDiff.snaps.map((s) => ({ bounds: s.bounds, dom: s.dom, rect: s.rect, png: s.png })) },
          printWindow: { barsInsideHole: pwBars, analysis: pwAnalysis }
        }
        if (lvDiff.error) {
          problems.push('live 洞外双位置差分失败：' + lvDiff.error)
        } else if (lvDiff.diffOutsideHole !== 0) {
          problems.push(`live 洞外双位置差分像素 ${lvDiff.diffOutsideHole} ≠ 0`)
        }
        if (pwBars == null) {
          problems.push('live 洞内 PrintWindow 彩条读取失败：' + (pwAnalysis?.error || '无洞矩形'))
        } else if (pwBars <= 0) {
          problems.push(`live 洞内彩条像素 ${pwBars} = 0（未见到 mpv 画面）`)
        }
      }
    }

    // 2d) 逐页截图（p6_2_transparent_page_*）
    const pageShots = []
    for (let i = 0; i < audit.navLabels.length; i += 1) {
      await step('page-shot-click', `(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const items = Array.from(document.querySelectorAll('.nav-item'));
        if (items[${i}]) { items[${i}].click(); await sleep(400); }
      })()`)
      const feature = audit.pages[i] && audit.pages[i].feature ? audit.pages[i].feature : `page${i + 1}`
      pageShots.push(await shot(win, `p6_2_transparent_page_${i + 1}_${feature}.png`))
    }

    // 3) setBounds / 最大化 / 还原（复刻 electron-s1.js AUTO 序列）
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0)
    win.setBounds({ width: 1080, height: 720 })
    await sleep(900)
    const bounds = win.getBounds()
    if (bounds.width !== 1080 || bounds.height !== 720) {
      problems.push('setBounds 后尺寸异常：' + JSON.stringify(bounds))
    }
    const boundsShot = await shot(win, 'p6_2_transparent_bounds.png')

    win.maximize()
    await sleep(900)
    const maximized = win.isMaximized()
    if (!maximized) problems.push('maximize 后 isMaximized()=false')
    const maximizeShot = await shot(win, 'p6_2_transparent_maximized.png')
    const maximizedAudit = await step('maximized-audit', `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const item = Array.from(document.querySelectorAll('.nav-item')).find((n) => (n.textContent || '').includes('首页'));
      if (item) { item.click(); await sleep(400); }
      const active = document.querySelector('.page.active');
      const bg = active ? getComputedStyle(active).backgroundColor : null;
      const alpha = (() => {
        const match = /rgba?\\(([^)]+)\\)/.exec(bg || '');
        if (!match) return bg && bg !== 'transparent' ? 1 : 0;
        const parts = match[1].split(',').map((v) => parseFloat(v));
        return parts.length >= 4 ? parts[3] : 1;
      })();
      return { hasActive: !!active, bg, alpha };
    })()`)
    if (!maximizedAudit.hasActive) problems.push('最大化后无活动页面')
    if (maximizedAudit.alpha < 1) problems.push('最大化后活动页背景透明：' + maximizedAudit.bg)

    win.restore()
    await sleep(900)
    const restored = win.isMaximized()
    if (restored) problems.push('restore 后仍处于最大化')
    const restoredShot = await shot(win, 'p6_2_transparent_restored.png')

    // 4) win: 平面零改动回归：最大化切换事件仍可达渲染层
    const events = await step('win-events', `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const states = [];
      const off = window.winControls.onMaximizedChange((v) => states.push(v));
      window.winControls.toggleMaximize();
      await sleep(500);
      window.winControls.toggleMaximize();
      await sleep(500);
      off();
      return states;
    })()`)
    if (!events.includes(true) || !events.includes(false)) {
      problems.push('win:maximized 事件未到达渲染层：' + JSON.stringify(events))
    }
    if (!win.isMaximized()) {
      win.unmaximize()
      await sleep(400)
    }

    const displays = screen.getAllDisplays().map((d) => ({
      scaleFactor: d.scaleFactor, size: d.size, workArea: d.workArea, bounds: d.bounds
    }))
    const info = {
      displays,
      hwnd: String(hwnd),
      bridge,
      navLabels: audit.navLabels,
      pageCount: audit.pageCount,
      pages: audit.pages,
      shieldNonLive: shieldBlock,
      nonLiveDualPosition: { diff: nonLiveDiff.diff,
        snaps: nonLiveDiff.snaps.map((s) => ({ bounds: s.bounds, dom: s.dom, rect: s.rect, png: s.png })) },
      live: liveBlock,
      boundsAfterSet: bounds,
      maximized,
      maximizedAudit,
      restoredMaximized: restored,
      winMaximizedEvents: events,
      shots: [...pageShots, boundsShot, maximizeShot, restoredShot],
      problems,
      consoleErrors: consoleErrors.length
    }
    finish(problems.length ? 1 : 0, info, problems)
  } catch (error) {
    finish(2, '透明窗口专项检查异常：' + (error && error.stack ? error.stack : error))
  }
})

app.on('window-all-closed', () => app.quit())
