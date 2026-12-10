// @version 4.22.5

// Round14 渲染层截图：1180×729 内容区，逐屏 capturePage + 关键控件盒采集。
//
// 用法：npm run build && npx electron tools/visual/capture_ts.js [--only=home,library]
// 产物：docs/round14/shots/<id>.png 与 docs/round14/shots/<id>.json
//
// 与 Qt 基线同口径：窗口内容区 1180×729、zoomFactor=1、隔离 userData 与 VT_DATA_ROOT，
// 不读写用户真实配置 / data。
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..', '..')
const OUT = path.join(ROOT, 'docs', 'round14', 'shots')

// 物理像素 = CSS 像素：截图必须与 Qt 基线同为 1180×729，不能被系统 200% 缩放放大。
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.commandLine.appendSwitch('high-dpi-support', '1')

// 隔离：真实用户配置不参与截图
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-visual-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

// 隔离环境把本机 ffmpeg/ffprobe 注入进程（library 扫描预检缺 ffprobe 会直接 tool-missing）。
const FFMPEG_BIN = 'D:\\ffmpeg\\bin'
if (fs.existsSync(path.join(FFMPEG_BIN, 'ffmpeg.exe'))) {
  process.env.VT_LIB_FFMPEG = path.join(FFMPEG_BIN, 'ffmpeg.exe')
  process.env.VT_LIB_FFPROBE = path.join(FFMPEG_BIN, 'ffprobe.exe')
  process.env.PATH = `${FFMPEG_BIN}${path.delimiter}${process.env.PATH || ''}`
}

// 隔离种子：数据态视频目录（3 个占位 .mp4）与空目录，供 library 两态复现。
const SEED_VIDEOS = path.join(TEMP_ROOT, 'seed-videos')
const SEED_EMPTY = path.join(TEMP_ROOT, 'seed-empty')
fs.mkdirSync(SEED_VIDEOS, { recursive: true })
fs.mkdirSync(SEED_EMPTY, { recursive: true })
;['演示片段 01.mp4', '演示片段 02.mkv', '演示片段 03.webm'].forEach((name, i) => {
  fs.writeFileSync(path.join(SEED_VIDEOS, name), `dummy video payload ${i + 1}\n`)
})

require('../../apps/desktop/out/main/index.js')

const WIDTH = 1180
const HEIGHT = 729

/** 17 屏：nav 用导航文案定位；seg 是字幕处理内的分段；entry 是设置二级页。 */
const SCREENS = [
  { id: 'home', nav: '首页' },
  { id: 'video', nav: '视频处理' },
  { id: 'library', nav: '视频库', prep: 'libraryData' },
  { id: 'library-empty', nav: '视频库', prep: 'libraryEmpty' },
  { id: 'live', nav: '实时字幕' },
  { id: 'subtitle-edit', nav: '字幕编辑' },
  { id: 'pipeline', nav: '流水线' },
  { id: 'pipeline-empty', nav: '流水线', prep: 'pipelineEmpty' },
  { id: 'harness', nav: 'AI 托管' },
  { id: 'automation', nav: '自动化' },
  { id: 'transcribe', nav: '字幕处理', seg: '语音转录' },
  { id: 'translate', nav: '字幕处理', seg: '字幕翻译' },
  { id: 'calib', nav: '字幕处理', seg: '字幕校准' },
  { id: 'settings-ai', nav: '设置', entry: 'ai' },
  { id: 'settings-asr', nav: '设置', entry: 'asr' },
  { id: 'settings-engine', nav: '设置', entry: 'subtitle' },
  { id: 'settings-storage', nav: '设置', entry: 'storage' },
  { id: 'settings-appearance', nav: '设置', entry: 'appearance' },
  { id: 'settings-about', nav: '设置', entry: 'about' }
]

const onlyArg = process.argv.find((a) => a.startsWith('--only='))
const ONLY = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',')) : null

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 采集关键控件盒：页标题、说明、卡片、按钮、输入、导航项、状态栏。 */
const BOX_SCRIPT = `(() => {
  const pick = (el, name) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      name,
      text: (el.textContent || '').trim().slice(0, 80),
      x: Math.round(r.x), y: Math.round(r.y),
      w: Math.round(r.width), h: Math.round(r.height),
      fontSize: cs.fontSize, fontWeight: cs.fontWeight,
      color: cs.color, background: cs.backgroundColor,
      radius: cs.borderRadius, visible: r.width > 0 && r.height > 0
    };
  };
  const page = document.querySelector('.page.active');
  const out = [];
  if (page) {
    out.push(pick(page.querySelector('.page-title'), 'page-title'));
    out.push(pick(page.querySelector('.page-caption'), 'page-caption'));
    page.querySelectorAll('.card, .lb-card, .lb-thumb, .lb-name, .lb-meta, .lb-dur').forEach((el, i) => out.push(pick(el, 'card#' + i)));
    page.querySelectorAll('button').forEach((el, i) => {
      const box = pick(el, 'button#' + i);
      if (box && box.visible) out.push(box);
    });
    page.querySelectorAll('input, select, textarea').forEach((el, i) => {
      const box = pick(el, 'input#' + i);
      if (box && box.visible) out.push(box);
    });
    // 设置页补充锚点：字段标签、下拉触发、开关、密钥状态、卡片标题/说明
    page.querySelectorAll('.field-label, .combo-trigger, .combo, .switch, .stg-secret-state, .card-title, .card-caption, .calib-section, .tab-caption, .calib-switch-text, .calib-agent-hint, .calib-advanced-note, .calib-log-title, .vc-drop-title, .vc-chips span, .field-note, .tl-status, .calib-style-row span, .vc-voice-title, .vc-voice-hint, .vc-note, .vp-title, .vp-empty').forEach((el, i) => {
      const box = pick(el, 'anchor#' + i);
      if (box && box.visible) out.push(box);
    });
  }
  // 页面骨架帧：给「页面根 / 页头 / 滚动体 / 第一个分区」的实测盒，便于对 refs 的容器链
  const frames = [];
  const frameSel = [
    ['.page.active', 'page'],
    ['.page.active .page-head', 'page-head'],
    ['.page.active .page-scroll', 'page-scroll'],
    ['.page.active .page-stack', 'page-stack'],
    ['.page.active .card', 'first-card'],
    ['.page.active .page-scroll > *', 'scroll-first-child'],
    ['.page.active .sub-sheet', 'sub-sheet'],
    ['.page.active .engine-host', 'engine-host'],
    ['.page.active .seg-top', 'seg-top'],
    ['.page.active .stack-host', 'stack-host'],
    ['.page.active .seg-pane.active', 'seg-pane'],
    ['.page.active .calib-row', 'calib-row'],
    ['.page.active .calib-mode-row', 'calib-mode-row'],
    ['.page.active .calib-switch-row', 'calib-switch-row'],
    ['.page.active .calib-actions', 'calib-actions']
  ];
  for (const [sel, name] of frameSel) {
    const els = Array.from(document.querySelectorAll(sel))
    els.forEach((el, i) => {
      if (!el) return
      const cs = getComputedStyle(el)
      const box = pick(el, els.length > 1 ? name + '#' + i : name)
      if (!box || !box.visible) return
      box.padding = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' ');
      box.margin = [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].join(' ')
      box.overflow = cs.overflowY;
      frames.push(box)
    })
  }
  out.push(pick(document.querySelector('.nav'), 'nav'));
  const active = document.querySelector('.nav-item.active');
  out.push(pick(active, 'nav-active'));
  out.push(pick(document.querySelector('.shell-top'), 'titlebar'));
  out.push(pick(document.querySelector('.shell-crumb'), 'crumb'));
  out.push(pick(document.querySelector('.statusbar'), 'statusbar'));
  return { boxes: out.filter(Boolean), frames, viewport: { w: innerWidth, h: innerHeight } };
})()`

async function js(win, code) {
  return win.webContents.executeJavaScript(code, true)
}

async function clickNav(win, label) {
  const ok = await js(
    win,
    `(() => {
      const nodes = Array.from(document.querySelectorAll('.nav-item .ni-label'));
      const node = nodes.find((n) => n.textContent.trim() === ${JSON.stringify(label)});
      if (!node) return false;
      node.closest('.nav-item').click();
      return true;
    })()`
  )
  await sleep(450)
  return ok
}

async function clickSeg(win, label) {
  const ok = await js(
    win,
    `(() => {
      const nodes = Array.from(document.querySelectorAll('.seg-item, .tabs .tab, .seg button'));
      const node = nodes.find((n) => n.textContent.trim() === ${JSON.stringify(label)});
      if (!node) return false;
      node.click();
      return true;
    })()`
  )
  await sleep(450)
  return ok
}

/** 屏位前置脚本：library 两态切换种子目录并触发扫描；pipeline 空态清空队列。 */
async function runPrep(win, prep) {
  if (prep === 'libraryData' || prep === 'libraryEmpty') {
    const key = prep === 'libraryData' ? 'videos' : 'empty'
    const setRes = await js(win, `(() => {
      const dir = window.__VT_SEED__[${JSON.stringify(key)}];
      const input = document.querySelector('#page-library .lb-input');
      if (!input) return 'no-input';
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, dir);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return input.value;
    })()`)
    await sleep(150)
    const clickRes = await js(win, `(() => {
      const btn = Array.from(document.querySelectorAll('#page-library .lb-btn')).find((b) => b.textContent.trim() === '刷新');
      if (btn) btn.click();
      return btn ? 'refresh' : 'no-btn';
    })()`)
    await sleep(900)
    const diag = await js(win, `(() => ({
      input: document.querySelector('#page-library .lb-input')?.value || '',
      summary: document.querySelector('#page-library .lb-summary')?.textContent?.trim() || '',
      emptyTitle: document.querySelector('#page-library .lb-empty-title')?.textContent?.trim() || '',
      emptyText: document.querySelector('#page-library .lb-empty-text')?.textContent?.trim() || '',
      cards: document.querySelectorAll('#page-library .lb-card').length
    }))()`)
    console.log('[prep]', prep, JSON.stringify({ setRes, clickRes, diag }))
    return
  }
  if (prep === 'pipelineEmpty') {
    await js(win, `(() => {
      const btn = Array.from(document.querySelectorAll('#page-pipeline button')).find((b) => b.textContent.trim() === '清空任务进度');
      if (btn && !btn.disabled) btn.click();
      return btn ? 'clear' : 'disabled-or-missing';
    })()`)
    await sleep(500)
  }
}

async function openEntry(win, id) {
  // 设置二级页：设置页会把 entry 记在 React state 里，先返回列表页再进目标页
  await js(
    win,
    `(() => {
      const back = document.querySelector('.stg-back');
      if (back) { back.click(); return true; }
      return false;
    })()`
  )
  await sleep(350)
  const ok = await js(
    win,
    `(() => {
      const node = document.querySelector('.stg-entry[data-entry=' + ${JSON.stringify(JSON.stringify(id))} + ']');
      if (!node) return false;
      node.click();
      return true;
    })()`
  )
  await sleep(600)
  return ok
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 80 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) {
    console.error('未创建窗口')
    app.exit(2)
    return
  }

  win.setContentSize(WIDTH, HEIGHT)
  win.webContents.setZoomFactor(1)
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1500)
  await js(win, `window.__VT_SEED__ = ${JSON.stringify({ videos: SEED_VIDEOS, empty: SEED_EMPTY })}`)

  fs.mkdirSync(OUT, { recursive: true })
  const manifest = []
  let failed = 0

  for (const screen of SCREENS) {
    if (ONLY && !ONLY.has(screen.id)) continue
    // 每屏都从设置首页之外的状态出发：先回首页，避免上一个二级页残留
    await clickNav(win, '首页')
    const navOk = await clickNav(win, screen.nav)
    if (!navOk) {
      console.error('导航失败', screen.id, screen.nav)
      failed += 1
      continue
    }
    if (screen.seg) {
      const segOk = await clickSeg(win, screen.seg)
      if (!segOk) {
        console.error('分段失败', screen.id, screen.seg)
        failed += 1
        continue
      }
    }
    if (screen.entry) {
      const entryOk = await openEntry(win, screen.entry)
      if (!entryOk) {
        console.error('二级页失败', screen.id, screen.entry)
        failed += 1
        continue
      }
    }
    if (screen.prep) await runPrep(win, screen.prep)
    await sleep(700)
    // 等两帧，避免抓到过渡态
    await js(win, 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))')

    const image = await win.webContents.capturePage()
    const size = image.getSize()
    fs.writeFileSync(path.join(OUT, screen.id + '.png'), image.toPNG())
    const inventory = await js(win, BOX_SCRIPT)
    fs.writeFileSync(
      path.join(OUT, screen.id + '.json'),
      JSON.stringify({ id: screen.id, size, ...inventory }, null, 2),
      'utf8'
    )
    manifest.push({ id: screen.id, size, boxes: inventory.boxes.length })
    console.log('shot', screen.id, size.width + 'x' + size.height, 'boxes=' + inventory.boxes.length)
  }

  fs.writeFileSync(
    path.join(OUT, 'capture-ts-manifest.json'),
    JSON.stringify({ at: new Date().toISOString(), width: WIDTH, height: HEIGHT, screens: manifest, failed }, null, 2),
    'utf8'
  )
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响结果 */
  }
  console.log(failed === 0 ? 'CAPTURE OK' : 'CAPTURE FAILED ' + failed)
  app.exit(failed === 0 ? 0 : 1)
})

app.on('window-all-closed', () => app.quit())
