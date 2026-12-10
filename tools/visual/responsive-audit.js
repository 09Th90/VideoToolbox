// @version 4.22.5

// Round15 响应式审计：同一份 17 屏在多个窗口尺寸下截图 + 几何断言。
//
// 用法：
//   npx electron tools/visual/responsive-audit.js
//   npx electron tools/visual/responsive-audit.js --sizes=1180x729,1920x1080
//   npx electron tools/visual/responsive-audit.js --only=home,library,live
//   npx electron tools/visual/responsive-audit.js --out=.cache/responsive-w1
//
// 产物：<out>/<w>x<h>/<id>.png 与 <out>/summary.json；任一 FAIL 退出码 1。
//
// 判据（见 docs/round15/responsive-layout.md）：
//   1) documentElement.scrollWidth/scrollHeight 不得超出窗口内容区（+1px 容差）；
//   2) 主内容右边界占可用宽度：表单/列表页 >= 0.9（WARN），任何页不得 < 0.75（FAIL）；
//   3) 页面内元素不得越出窗口（弹层/浮层/下拉/提示条除外）；滚动容器内部的纵向超出不算；
//   4) 关键帧断言：1180 外壳 200/48/26、首页 634/292、实时字幕 908、编辑页 421/641/292；
//      1440+ 以上编辑页视频区吃余高、首页右栏按 clamp 放大。
const { app, BrowserWindow, screen } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..', '..')

// 物理像素 = CSS 像素，尺寸断言才有意义（与 capture_ts.js 同口径）。
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.commandLine.appendSwitch('high-dpi-support', '1')

// 隔离：真实用户配置 / data 不参与截图
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-resp-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

const FFMPEG_BIN = 'D:\\ffmpeg\\bin'
if (fs.existsSync(path.join(FFMPEG_BIN, 'ffmpeg.exe'))) {
  process.env.VT_LIB_FFMPEG = path.join(FFMPEG_BIN, 'ffmpeg.exe')
  process.env.VT_LIB_FFPROBE = path.join(FFMPEG_BIN, 'ffprobe.exe')
  process.env.PATH = `${FFMPEG_BIN}${path.delimiter}${process.env.PATH || ''}`
}

// library 两态种子目录
const SEED_VIDEOS = path.join(TEMP_ROOT, 'seed-videos')
const SEED_EMPTY = path.join(TEMP_ROOT, 'seed-empty')
fs.mkdirSync(SEED_VIDEOS, { recursive: true })
fs.mkdirSync(SEED_EMPTY, { recursive: true })
;['演示片段 01.mp4', '演示片段 02.mkv', '演示片段 03.webm'].forEach((name, i) => {
  fs.writeFileSync(path.join(SEED_VIDEOS, name), `dummy video payload ${i + 1}\n`)
})

require('../../apps/desktop/out/main/index.js')

// ---------------------------------------------------------------- 参数
const argOf = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const DEFAULT_SIZES = [
  [1180, 729],
  [1440, 900],
  [1920, 1080],
  [2560, 1440]
]
const SIZES = argOf('sizes', '')
  .split(',')
  .filter(Boolean)
  .map((s) => s.split('x').map(Number))
  .filter((pair) => pair.length === 2 && pair.every((n) => Number.isFinite(n)))
const TARGET_SIZES = SIZES.length ? SIZES : DEFAULT_SIZES

const ONLY = new Set(
  argOf('only', '')
    .split(',')
    .filter(Boolean)
)
const OUT = path.resolve(ROOT, argOf('out', '.cache/responsive'))

// ---------------------------------------------------------------- 17 屏（与 capture_ts.js 同一定义）
const SCREENS = [
  { id: 'home', nav: '首页' },
  { id: 'video', nav: '视频处理' },
  { id: 'merge', nav: '视频处理', seg: '音画合并' },
  { id: 'split', nav: '视频处理', seg: '视频切片' },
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
  { id: 'settings-home', nav: '设置', prep: 'settingsHome' },
  { id: 'settings-ai', nav: '设置', entry: 'ai' },
  { id: 'settings-asr', nav: '设置', entry: 'asr' },
  { id: 'settings-engine', nav: '设置', entry: 'subtitle' },
  { id: 'settings-storage', nav: '设置', entry: 'storage' },
  { id: 'settings-appearance', nav: '设置', entry: 'appearance' },
  { id: 'settings-about', nav: '设置', entry: 'about' }
]

// 表单/列表页：主内容右边界要求更严（>= 0.9）
const FORM_LIST = new Set([
  'home',
  'video',
  'merge',
  'split',
  'library',
  'library-empty',
  'live',
  'pipeline',
  'pipeline-empty',
  'harness',
  'automation',
  'transcribe',
  'translate',
  'calib',
  'settings-home',
  'settings-ai',
  'settings-asr',
  'settings-engine',
  'settings-storage',
  'settings-appearance',
  'settings-about'
])

// 每屏额外采样的关键帧
const EXTRA = {
  home: ['.home-stack', '.home-body', '.home-create', '.home-route', '.hq-grid', '.hq-btn'],
  video: ['.stack-host', '.dl-panel', '.log-card', '.dl-task-table'],
  merge: ['.mg-seg', '.mg-run-row', '.mg-outdir', '.mg-result-table'],
  split: ['.sp-spec-input', '.sp-run-row', '.sp-outdir', '.sp-result-table'],
  library: ['.lb-grid', '.lb-card', '.lb-thumb', '.lb-grow', '.lb-input'],
  'library-empty': ['.lb-grid', '.lb-grow', '.lb-empty'],
  live: ['.lv-section', '.lv-actions', '.lv-grow', '.lv-cues', '.lv-table'],
  'subtitle-edit': ['.ed-body', '.ed-hsplit', '.ed-video-col', '.ed-video-host', '.ed-props-panel', '.ed-timeline', '.ed-cue-drawer'],
  automation: ['.au-card', '.au-stack', '.au-row', '.au-source', '.au-log'],
  harness: ['.hs-card', '.hs-stack', '.hs-actions', '.hs-log'],
  pipeline: ['.pp-stack', '.pp-section', '.pp-job-list', '.pp-log-box'],
  'pipeline-empty': ['.pp-stack', '.pp-section', '.pp-job-list', '.pp-log-box'],
  transcribe: ['.engine-host', '.engine-stack', '.seg-pane.active', '.engine-pivot'],
  translate: ['.engine-host', '.engine-stack', '.seg-pane.active', '.engine-pivot'],
  calib: ['.engine-host', '.engine-stack', '.seg-pane.active', '.engine-pivot'],
  'settings-home': ['.settings-scroll', '.stg-entry-grid', '.stg-entry'],
  'settings-ai': ['.settings-scroll', '.stg-entry-grid', '.stg-card'],
  'settings-asr': ['.settings-scroll', '.stg-entry-grid', '.stg-card'],
  'settings-engine': ['.settings-scroll', '.stg-entry-grid', '.stg-card'],
  'settings-storage': ['.settings-scroll', '.stg-entry-grid', '.stg-card'],
  'settings-appearance': ['.settings-scroll', '.stg-entry-grid', '.stg-card'],
  'settings-about': ['.settings-scroll', '.stg-entry-grid', '.stg-card']
}

// 每屏「最宽内容块」探针：右边界占比按这些块算，才能抓出「容器铺满、内容仍居中/限宽」
const PROBE = {
  home: ['.home-create', '.home-route'],
  video: ['.dl-panel', '.log-card', '.dl-task-table'],
  merge: ['.dl-panel', '.mg-seg', '.mg-outdir', '.mg-run-row'],
  split: ['.dl-panel', '.sp-spec-input', '.sp-outdir', '.sp-run-row'],
  library: ['.lb-card', '.lb-empty'],
  'library-empty': ['.lb-empty'],
  live: ['.lv-section', '.lv-cues'],
  'subtitle-edit': ['.ed-video-col', '.ed-props-panel'],
  pipeline: ['.pp-section', '.pp-card'],
  'pipeline-empty': ['.pp-section'],
  harness: ['.hs-card'],
  automation: ['.au-card'],
  transcribe: ['.engine-stack'],
  translate: ['.engine-stack'],
  calib: ['.engine-stack'],
  'settings-home': ['.stg-entry-grid'],
  'settings-ai': ['.stg-card', '.stg-entry'],
  'settings-asr': ['.stg-card', '.stg-entry'],
  'settings-engine': ['.stg-card', '.stg-entry'],
  'settings-storage': ['.stg-card', '.stg-entry'],
  'settings-appearance': ['.stg-card', '.stg-entry'],
  'settings-about': ['.stg-card', '.stg-entry']
}

// 允许越出窗口的浮层/弹层
const SKIP_OVERFLOW = [
  '.snap-flyout',
  '.modal-mask',
  '.modal',
  '.combo-menu',
  '.infobar-host',
  '.infobar',
  '.page-mask',
  '.page-backdrop',
  '[role="menu"]',
  '[role="dialog"]'
].join(',')

// ---------------------------------------------------------------- 量测脚本
const MEASURE = (extra, formList, probe) => `(() => {
  const extraSel = ${JSON.stringify(extra)};
  const probeSel = ${JSON.stringify(probe)};
  const formList = ${JSON.stringify(formList)};
  const vw = innerWidth, vh = innerHeight;
  const page = document.querySelector('.page.active');
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
  };
  const navEl = document.querySelector('.nav');
  const navR = rect(navEl);
  const out = {
    viewport: { w: vw, h: vh },
    doc: { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight },
    nav: navR,
    titlebar: rect(document.querySelector('.shell-top')),
    statusbar: rect(document.querySelector('.statusbar')),
    tokens: (() => {
      const cs = getComputedStyle(document.documentElement);
      const names = ['--nav-w', '--titlebar-h', '--statusbar-h', '--ctl-h', '--page-pad-x', '--gap-card', '--fs-title'];
      const t = {};
      names.forEach((n) => { t[n] = cs.getPropertyValue(n).trim(); });
      return t;
    })(),
    page: rect(page),
    contentRight: 0,
    frames: {},
    overflow: [],
    buttons: 0,
    cards: 0
  };
  if (!page) return out;

  // 主内容右边界：滚动容器 / 内容栈的直接子块
  const roots = page.querySelectorAll(
    '.page-scroll > *, .tab-scroll > *, .lb-scroll > *, .pp-scroll > *, .au-scroll > *, .hs-scroll > *, .lv-scroll > *, .engine-host > .seg-pane.active, .page-stack > *, .page > .ed-body'
  );
  let maxRight = 0;
  roots.forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    if (r.right > maxRight) maxRight = r.right;
  });
  // 探针：最宽内容块
  probeSel.forEach((sel) => {
    page.querySelectorAll(sel).forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') return;
      if (r.right > maxRight) maxRight = r.right;
    });
  });
  if (!maxRight) {
    const c = page.querySelector('.page-scroll, .lb-scroll, .pp-scroll, .au-scroll, .hs-scroll, .lv-scroll, .tab-scroll, .engine-host');
    if (c) maxRight = c.getBoundingClientRect().right;
  }
  out.contentRight = +maxRight.toFixed(1);
  out.cards = page.querySelectorAll('.card, .lb-card, .au-card, .hs-card, .pp-card').length;
  out.buttons = page.querySelectorAll('button').length;
  // 网格列数（流式验收用）：computed grid-template-columns 对 auto-fit 会原样返回
  // "repeat(auto-fit,minmax(...))"，无法直接数轨道。改用「容器宽 / 子项宽」反算轨道数，
  // 这样卡片数少于轨道数（视频库只有 3 条种子）时也不会误判。
  const gridCols = (gridSel, childSel) => {
    const grid = page.querySelector(gridSel);
    if (!grid) return 0;
    const child = grid.querySelector(childSel);
    if (!child) return 0;
    const gw = grid.getBoundingClientRect().width;
    const cw = child.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(grid).columnGap || '0') || 0;
    if (cw < 1) return 0;
    return Math.max(1, Math.round((gw + gap) / (cw + gap)));
  };
  out.cols = {
    hqGrid: gridCols('.hq-grid', '.hq-btn'),
    lbGrid: gridCols('.lb-grid', '.lb-card'),
    stgEntryGrid: gridCols('.stg-entry-grid', '.stg-entry')
  };

  // 关键帧
  for (const sel of extraSel) {
    const el = page.querySelector(sel);
    if (el) {
      const r = rect(el);
      const cs = getComputedStyle(el);
      r.display = cs.display;
      r.gap = cs.gap;
      out.frames[sel] = r;
    }
  }

  // 元素越界
  const skip = ${JSON.stringify(SKIP_OVERFLOW)};
  const tol = 1;
  const seen = new Set();
  const nodes = page.querySelectorAll('*');
  for (const el of nodes) {
    if (el.closest(skip)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') continue;
    const hOver = r.right > vw + tol || r.left < -tol;
    // 纵向越界：落在可滚动的祖先里就不算（内容本来就要滚）
    let scrollableY = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      if ((pcs.overflowY === 'auto' || pcs.overflowY === 'scroll') && p.getBoundingClientRect().height > 1) { scrollableY = true; break; }
    }
    const vOver = !scrollableY && (r.bottom > vh + tol || r.top < -tol);
    if (!hOver && !vOver) continue;
    const label = el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
    if (seen.has(label)) continue;
    seen.add(label);
    if (out.overflow.length >= 24) continue;
    out.overflow.push({ el: label, right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1), hOver, vOver });
  }
  out.formList = formList;
  return out;
})()`

async function js(win, code) {
  return win.webContents.executeJavaScript(code, true)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
  await sleep(420)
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
  await sleep(420)
  return ok
}

async function openEntry(win, id) {
  await js(
    win,
    `(() => {
      const back = document.querySelector('.stg-back');
      if (back) { back.click(); return true; }
      return false;
    })()`
  )
  await sleep(320)
  const ok = await js(
    win,
    `(() => {
      const node = document.querySelector('.stg-entry[data-entry=' + ${JSON.stringify(JSON.stringify(id))} + ']');
      if (!node) return false;
      node.click();
      return true;
    })()`
  )
  await sleep(520)
  return ok
}

async function runPrep(win, prep) {
  if (prep === 'libraryData' || prep === 'libraryEmpty') {
    const key = prep === 'libraryData' ? 'videos' : 'empty'
    await js(
      win,
      `(() => {
        const dir = window.__VT_SEED__[${JSON.stringify(key)}];
        const input = document.querySelector('#page-library .lb-input');
        if (!input) return 'no-input';
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, dir);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return input.value;
      })()`
    )
    await sleep(120)
    await js(
      win,
      `(() => {
        const btn = Array.from(document.querySelectorAll('#page-library .lb-btn')).find((b) => b.textContent.trim() === '刷新');
        if (btn) btn.click();
        return btn ? 'refresh' : 'no-btn';
      })()`
    )
    await sleep(700)
    return
  }
  if (prep === 'settingsHome') {
    // 设置页会记住上次的二级页（React state），回到入口网格必须先点返回
    await js(
      win,
      `(() => {
        const back = document.querySelector('.stg-back');
        if (back) { back.click(); return true; }
        return false;
      })()`
    )
    await sleep(400)
    return
  }
  if (prep === 'pipelineEmpty') {
    await js(
      win,
      `(() => {
        const btn = Array.from(document.querySelectorAll('#page-pipeline button')).find((b) => b.textContent.trim() === '清空任务进度');
        if (btn && !btn.disabled) btn.click();
        return btn ? 'clear' : 'disabled-or-missing';
      })()`
    )
    await sleep(400)
  }
}

// ---------------------------------------------------------------- 窗口尺寸
// 只改内容区大小、不搬窗口：跨显示器搬运会被 DPI 换算改尺寸（本机主屏 200%、
// 副屏 150%），setContentSize 在小数缩放屏上等同 CSS 像素，四档实测 1:1。
async function fitViewport(win, w, h) {
  let vp = { w: 0, h: 0 }
  for (let round = 0; round < 3; round++) {
    win.setContentSize(w, h)
    await sleep(550)
    for (let i = 0; i < 3; i++) {
      try {
        vp = await js(win, '({ w: innerWidth, h: innerHeight })')
      } catch {
        vp = { w: 0, h: 0 }
      }
      if (Math.abs(vp.w - w) <= 1 && Math.abs(vp.h - h) <= 1) {
        // 再确认一次，避开「渲染帧释放 / 尺寸回落」竞态
        await sleep(180)
        try {
          const again = await js(win, '({ w: innerWidth, h: innerHeight })')
          if (Math.abs(again.w - w) <= 1 && Math.abs(again.h - h) <= 1) return again
          vp = again
        } catch {
          /* 重试 */
        }
      }
      const nextW = Math.max(880, Math.round((w * w) / Math.max(1, vp.w || w)))
      const nextH = Math.max(620, Math.round((h * h) / Math.max(1, vp.h || h)))
      win.setContentSize(nextW, nextH)
      await sleep(450)
    }
  }
  return vp
}

// ---------------------------------------------------------------- 断言
function evaluate(screen, size, m) {
  const [w, h] = size
  const fails = []
  const warns = []
  if (m.doc.w > w + 1) fails.push(`横向溢出 doc.scrollWidth=${m.doc.w} > ${w}`)
  if (m.doc.h > h + 1) fails.push(`纵向溢出 doc.scrollHeight=${m.doc.h} > ${h}`)

  const navRight = m.nav ? m.nav.right : 0
  const avail = w - navRight
  const ratio = avail > 0 ? (m.contentRight - navRight) / avail : 0
  m.ratio = +ratio.toFixed(3)
  if (ratio < 0.75) fails.push(`主内容右边界占比 ${ratio.toFixed(3)} < 0.75（right=${m.contentRight}, avail=${avail}）`)
  else if (FORM_LIST.has(screen.id) && ratio < 0.9) warns.push(`主内容右边界占比 ${ratio.toFixed(3)} < 0.9`)

  if (m.overflow.length) {
    const first = m.overflow.slice(0, 3).map((o) => `${o.el}(r=${o.right},b=${o.bottom})`).join(', ')
    fails.push(`元素越界 ${m.overflow.length} 处：${first}`)
  }

  // 关键帧断言
  const near = (v, target, tol) => typeof v === 'number' && Math.abs(v - target) <= tol
  const f = m.frames
  if (w === 1180 && h === 729) {
    if (!m.nav || !near(m.nav.w, 200, 0.6)) fails.push(`外壳 nav 宽=${m.nav && m.nav.w} 应 200`)
    if (!m.titlebar || !near(m.titlebar.h, 48, 0.6)) fails.push(`标题栏高=${m.titlebar && m.titlebar.h} 应 48`)
    if (!m.statusbar || !near(m.statusbar.h, 26, 0.6)) fails.push(`状态栏高=${m.statusbar && m.statusbar.h} 应 26`)
    if (screen.id === 'home') {
      const body = f['.home-body']
      const route = f['.home-route']
      if (body && route && !near(body.w - route.w - 10, 634, 2)) fails.push(`首页左列=${body.w - route.w - 10} 应 634`)
      if (route && !near(route.w, 292, 2)) fails.push(`首页右栏=${route.w} 应 292`)
    }
    if (screen.id === 'live' && f['.lv-section'] && !near(f['.lv-section'].w, 908, 2)) {
      fails.push(`实时字幕 lv-section 宽=${f['.lv-section'].w} 应 908`)
    }
    if (screen.id === 'subtitle-edit') {
      const hs = f['.ed-hsplit']
      const vc = f['.ed-video-col']
      const pp = f['.ed-props-panel']
      const tl = f['.ed-timeline']
      if (hs && !near(hs.h, 421, 2)) fails.push(`编辑页 hsplit 高=${hs.h} 应 421`)
      if (hs && !near(hs.h + (tl ? tl.h : 0), 421 + 150, 6)) warns.push(`编辑页 hsplit+timeline=${hs.h + (tl ? tl.h : 0)} 期望≈571`)
      if (vc && !near(vc.w, 641, 3)) fails.push(`编辑页 video 宽=${vc.w} 应 641`)
      if (pp && !near(pp.w, 292, 2)) fails.push(`编辑页 props 宽=${pp.w} 应 292`)
    }
  }
  if (screen.id === 'subtitle-edit' && h >= 800) {
    const hs = f['.ed-hsplit']
    if (hs && hs.h < 421 + 20) fails.push(`编辑页 max 化后 hsplit 未吃余高：h=${hs.h}`)
  }
  if (screen.id === 'home' && w > 1440) {
    const route = f['.home-route']
    if (route && route.w <= 292) warns.push(`宽屏首页右栏未放大：${route.w}`)
  }
  // 1180 基线列数
  if (w === 1180 && m.cols) {
    if (screen.id === 'home' && m.cols.hqGrid !== 4) fails.push(`首页常用入口 ${m.cols.hqGrid} 列，应 4`)
    if (screen.id === 'library' && m.cols.lbGrid !== 3) fails.push(`视频库 ${m.cols.lbGrid} 列，应 3`)
    if (screen.id === 'settings-home' && m.cols.stgEntryGrid !== 3) fails.push(`设置入口 ${m.cols.stgEntryGrid} 列，应 3`)
  }
  if (w > 1180 && m.cols) {
    if (screen.id === 'library' && m.cols.lbGrid <= 3) warns.push(`宽屏视频库列数未增加：${m.cols.lbGrid}`)
    if (screen.id === 'settings-home' && w >= 1680 && m.cols.stgEntryGrid <= 3) warns.push(`宽屏设置入口列数未增加：${m.cols.stgEntryGrid}`)
  }
  return { fails, warns }
}

// ---------------------------------------------------------------- 主流程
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

  win.webContents.setZoomFactor(1)
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1500)
  await js(win, `window.__VT_SEED__ = ${JSON.stringify({ videos: SEED_VIDEOS, empty: SEED_EMPTY })}`)

  fs.mkdirSync(OUT, { recursive: true })
  const results = []
  let failed = 0
  let warned = 0

  for (const [w, h] of TARGET_SIZES) {
    const dir = path.join(OUT, `${w}x${h}`)
    fs.mkdirSync(dir, { recursive: true })
    const vp = await fitViewport(win, w, h)
    await sleep(450)
    if (Math.abs(vp.w - w) > 1 || Math.abs(vp.h - h) > 1) {
      console.log(`[size] 请求 ${w}x${h} 实际 ${vp.w}x${vp.h}（系统限制，按实际值判定）`)
    }

    for (const screen of SCREENS) {
      if (ONLY.size && !ONLY.has(screen.id)) continue
      await clickNav(win, '首页')
      const navOk = await clickNav(win, screen.nav)
      if (!navOk) {
        results.push({ size: `${w}x${h}`, id: screen.id, status: 'ERROR', fails: ['导航失败'], warns: [] })
        failed += 1
        continue
      }
      if (screen.seg && !(await clickSeg(win, screen.seg))) {
        results.push({ size: `${w}x${h}`, id: screen.id, status: 'ERROR', fails: ['分段失败'], warns: [] })
        failed += 1
        continue
      }
      if (screen.entry && !(await openEntry(win, screen.entry))) {
        results.push({ size: `${w}x${h}`, id: screen.id, status: 'ERROR', fails: ['二级页失败'], warns: [] })
        failed += 1
        continue
      }
      if (screen.prep) await runPrep(win, screen.prep)
      await sleep(420)
      await js(win, 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))')

      // 尺寸守卫：导航/滚动可能触发窗口状态抖动，尺寸不对就重新拟合一次
      try {
        const now = await js(win, '({ w: innerWidth, h: innerHeight })')
        if (Math.abs(now.w - vp.w) > 1 || Math.abs(now.h - vp.h) > 1) {
          const refit = await fitViewport(win, w, h)
          if (Math.abs(refit.w - vp.w) > 1 || Math.abs(refit.h - vp.h) > 1) {
            console.log(`[size] ${screen.id} 视口 ${refit.w}x${refit.h} 与目标 ${vp.w}x${vp.h} 不一致`)
          }
        }
      } catch {
        /* 尺寸校验失败不阻断，交给下面量测兜底 */
      }

      let m
      try {
        m = await js(win, MEASURE(EXTRA[screen.id] || [], FORM_LIST.has(screen.id), PROBE[screen.id] || []))
      } catch (error) {
        results.push({ size: `${w}x${h}`, id: screen.id, status: 'ERROR', fails: ['量测失败：' + error.message], warns: [] })
        failed += 1
        continue
      }
      const image = await win.webContents.capturePage()
      fs.writeFileSync(path.join(dir, screen.id + '.png'), image.toPNG())
      const { fails, warns } = evaluate(screen, [vp.w, vp.h], m)
      const status = fails.length ? 'FAIL' : warns.length ? 'WARN' : 'PASS'
      if (fails.length) failed += 1
      else if (warns.length) warned += 1
      results.push({ size: `${w}x${h}`, id: screen.id, status, fails, warns, metrics: m })
      const tag = status === 'PASS' ? '  ok' : status === 'WARN' ? 'warn' : 'FAIL'
      const cols = m.cols ? m.cols.hqGrid || m.cols.lbGrid || m.cols.stgEntryGrid : 0
      console.log(
        `${w}x${h} ${screen.id.padEnd(18)} ${tag} right=${m.contentRight} ratio=${m.ratio}` +
          (cols ? ` cols=${cols}` : '') +
          (fails.length ? ' | ' + fails.join('; ') : '') +
          (warns.length ? ' | ' + warns.join('; ') : '')
      )
    }
  }

  const summary = {
    at: new Date().toISOString(),
    sizes: TARGET_SIZES.map(([w, h]) => `${w}x${h}`),
    screens: SCREENS.filter((s) => !ONLY.size || ONLY.has(s.id)).map((s) => s.id),
    total: results.length,
    failed,
    warned,
    results: results.map((r) => ({
      size: r.size,
      id: r.id,
      status: r.status,
      fails: r.fails,
      warns: r.warns,
      ratio: r.metrics ? r.metrics.ratio : null,
      contentRight: r.metrics ? r.metrics.contentRight : null,
      cols: r.metrics ? r.metrics.cols : null,
      doc: r.metrics ? r.metrics.doc : null,
      shell: r.metrics
        ? {
            nav: r.metrics.nav,
            titlebar: r.metrics.titlebar,
            statusbar: r.metrics.statusbar
          }
        : null,
      frames: r.metrics
        ? Object.fromEntries(Object.entries(r.metrics.frames).map(([k, v]) => [k, { x: v.x, y: v.y, w: v.w, h: v.h }]))
        : null,
      tokens: r.metrics ? r.metrics.tokens : null
    }))
  }
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响结果 */
  }
  console.log(`\n响应式审计：${summary.total} 项，FAIL ${failed}，WARN ${warned} → ${path.relative(ROOT, OUT)}\\summary.json`)
  app.exit(failed === 0 ? 0 : 1)
})

app.on('window-all-closed', () => app.quit())
