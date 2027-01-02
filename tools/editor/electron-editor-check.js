
// P7-2 编辑器全流程检查：单一 Electron 入口，覆盖
//   1. 打开 SRT（小样本 3 cue）   2. 打轴（边界平移 + 切分）
//   3. 编辑（插入 / 删除 / 平移）  4. 撤销 / 重做逐条比对
//   5. 导出 SRT / ASS 字节级读回  6. 内嵌字幕产出校验
//   7. live 播放 / 暂停 / 步进 / 倍速（确定性同步点）
//   8. 2000 cue rAF 基准          9. 脏退出：取消一次 + 放弃一次
//  10. 退出收口：活动资源 / 进程残留
// 另含：四角特写（§4，裁舞台孔四角）、7 页巡检（§5）。
//
// 每步独立 try/catch：失败记 red 但继续跑到能继续的步骤，最后统一汇总；
// 不 ahead-of-time 伪造数字。公共隔离 / 探针 / 快照逻辑来自 lib/electron-harness.js。
//
// 运行（先 npm run build）：npm run test:editor:electron
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const H = require('./lib/electron-harness')

const TAG = 'editor-check'
const TEMP_ROOT = H.setupIsolation()

// 10s 样片：speed 断言需要 2× 播满 1s 不碰 EOF；旧版依赖外部工程 2s gen.mp4 会假红。
// 每次在隔离临时目录用仓库自带 ffmpeg 生成，失败时回退既有 H.MEDIA。
function makeTenSecondSample() {
  const out = path.join(TEMP_ROOT, 'sample-10s.mp4')
  const ffmpeg = path.join(H.ROOT, 'engine', 'tools', 'ffmpeg.exe')
  if (fs.existsSync(ffmpeg)) {
    const result = spawnSync(
      ffmpeg,
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=10',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', out
      ],
      { encoding: 'utf8' }
    )
    if (result.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 0) return out
    console.log('[editor-check] ffmpeg 生成 10s 样片失败，回退 H.MEDIA：' + (result.stderr || '').slice(0, 200))
  }
  return H.MEDIA
}
const MEDIA = makeTenSecondSample()

const SMALL_SRT = H.makeSrtFile(TEMP_ROOT, 3, { spanMs: 12000, tag: 'small' })
const BIG_SRT = H.makeSrtFile(TEMP_ROOT, 2000, { tag: 'big' })
const OUT_SRT = path.join(TEMP_ROOT, 'export.srt')
const OUT_ASS = path.join(TEMP_ROOT, 'export.ass')
const FULL_SHOT = path.join(TEMP_ROOT, 'full-window.png')

// 对话框桩：可变队列，后续点击前可 push 下一个路径。
const dialogQueue = [MEDIA, SMALL_SRT]
H.installDialogQueue(dialogQueue)

require(path.join(__dirname, '..', '..', 'apps', 'desktop', 'out', 'main', 'index.js'))

const report = H.createReport(TAG, 2000, { smallSrt: SMALL_SRT, bigSrt: BIG_SRT, outSrt: OUT_SRT, outAss: OUT_ASS })
const log = H.makeLogger(report, TAG)
const consoleErrors = []
const unloadFires = []

// ------------------------------------------------------------------
// 渲染层辅助
// ------------------------------------------------------------------
const ALL_CUES_JS = `(() => {
  const parse = (s) => {
    const m = /(\\d+):(\\d+):(\\d+),(\\d+)/.exec((s || '').trim());
    if (!m) return null;
    return (+m[1]) * 3600000 + (+m[2]) * 60000 + (+m[3]) * 1000 + (+m[4]);
  };
  return Array.from(document.querySelectorAll('.ed-cue-row')).map((row, i) => {
    const times = Array.from(row.querySelectorAll('.c-time')).map((el) => el.value);
    const text = (row.querySelector('.c-text') || {}).value || '';
    return { index: i, start: parse(times[0]), end: parse(times[1]), times, text };
  });
})()`

async function allCues(win) {
  return H.evalJs(win, ALL_CUES_JS)
}

async function cueCount(win) {
  const s = await H.snap(win)
  return s.cueCount ?? (await allCues(win)).length
}

async function waitCues(win, n, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await cueCount(win)
    if (last === n) return last
    await H.sleep(80)
  }
  throw new Error(`cue 条数等待超时：期望 ${n}，最后 ${last}`)
}

async function selectRow(win, index) {
  await H.evalJs(win, `(() => {
    const rows = document.querySelectorAll('.ed-cue-row');
    const row = rows[${index}];
    if (row) row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  })()`)
}

async function setModalInput(win, value) {
  await H.evalJs(win, `(() => {
    const input = document.querySelector('.modal-mask.open .input.mono');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)
}

async function clickModalPrimary(win) {
  await H.evalJs(win, `(() => {
    const btns = Array.from(document.querySelectorAll('.modal-mask.open .modal-foot .btn'));
    const primary = btns.find((b) => b.classList.contains('btn-primary')) || btns[btns.length - 1];
    if (primary) primary.click();
  })()`)
}

async function clickModalCancel(win) {
  await H.evalJs(win, `(() => {
    const btns = Array.from(document.querySelectorAll('.modal-mask.open .modal-foot .btn'));
    const cancel = btns.find((b) => !b.classList.contains('btn-primary')) || btns[0];
    if (cancel) cancel.click();
  })()`)
}

async function closeTopModal(win) {
  await H.evalJs(win, `(() => {
    const mask = document.querySelector('.modal-mask.open');
    if (!mask) return;
    const x = mask.querySelector('.close-x');
    if (x) { x.click(); return; }
    const btns = Array.from(mask.querySelectorAll('.modal-foot .btn'));
    const cancel = btns.find((b) => !b.classList.contains('btn-primary'));
    if (cancel) cancel.click();
  })()`)
  await H.sleep(200)
}

async function clickPropsButton(win, text) {
  await H.evalJs(win, `(() => {
    const btn = Array.from(document.querySelectorAll('.ed-props-scroll .btn'))
      .find((b) => b.textContent.trim() === ${JSON.stringify(text)});
    if (!btn) throw new Error('找不到属性面板按钮：' + ${JSON.stringify(text)});
    btn.click();
  })()`)
}

function collectResidual() {
  let raw = []
  try {
    raw = process.getActiveResourcesInfo()
  } catch { /* 旧 Electron 无此 API */ }
  const activeResources = raw.map((r) => (typeof r === 'string' ? r : (r && r.type) || String(r)))
  const timeouts = activeResources.filter((t) => t === 'Timeout').length
  return { activeResources, timeouts, total: activeResources.length }
}

/** 每步独立收口：fn 抛错记 red，不中断后续步骤。 */
async function step(name, fn) {
  const trace = (msg) => fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} ${name} ${msg}\n`)
  trace('enter')
  try {
    const detail = await fn()
    if (!(report.checks[name] && report.checks[name].status === 'red')) {
      H.record(report, log, name, 'pass', detail || null)
    }
    trace('pass')
  } catch (error) {
    if (!(report.checks[name] && report.checks[name].status === 'red')) {
      H.record(report, log, name, 'red', { error: String(error && error.stack || error) })
    }
    trace('red ' + String(error && error.message || error))
  }
  try { H.persistSidecar(report) } catch { /* 落盘失败不阻断 */ }
}

let finished = false
let exitCode = 0
function redCount() { return Object.values(report.checks).filter((c) => c.status === 'red').length }
function syncExit() { exitCode = redCount() ? 1 : 0 }
function finish(code, info) {
  if (finished) return
  finished = true
  exitCode = code
  const reds = Object.entries(report.checks).filter(([, c]) => c.status === 'red')
  for (const [name, c] of reds) {
    const reason = c.detail && c.detail.error ? c.detail.error : JSON.stringify(c.detail)
    console.log(`RED: ${name} ${reason}`)
  }
  try { H.persistSidecar(report) } catch { /* ignore */ }
  console.log(`\n=== EDITOR CHECK ${code === 0 ? 'PASS' : 'FAIL'} red=${reds.length} exit=${code} ===`)
  if (info) console.log(info)
  try { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  try { H.BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch { /* ignore */ }
  H.app.exit(code)
}

process.on('unhandledRejection', (error) => {
  report.problems.push('unhandledRejection: ' + String(error && error.stack || error))
  try { finish(2, '未处理 rejection：' + report.problems[report.problems.length - 1]) } catch { /* ignore */ }
})
process.on('uncaughtException', (error) => {
  report.problems.push('uncaughtException: ' + String(error && error.stack || error))
  try { finish(2, '未捕获异常：' + report.problems[report.problems.length - 1]) } catch { /* ignore */ }
})

H.app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i += 1) {
    win = H.BrowserWindow.getAllWindows()[0]
    if (!win) await H.sleep(100)
  }
  if (!win) { finish(2, '主进程未创建窗口'); return }

  H.attachConsoleErrors(win, consoleErrors)
  win.webContents.on('will-prevent-unload', () => {
    unloadFires.push(new Date().toISOString())
    fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} will-prevent-unload #${unloadFires.length}\n`)
  })
  // 窗口销毁先于 window-all-closed 触发：在此同步落盘 + 定退出码，避免被主进程自动 quit 抢先。
  win.once('closed', () => {
    try { H.persistSidecar(report) } catch { /* ignore */ }
    syncExit()
    fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} window closed exit=${exitCode} red=${redCount()}\n`)
  })
  win.webContents.on('render-process-gone', (_e, details) =>
    fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} render-process-gone ${JSON.stringify(details)}\n`))
  win.webContents.on('did-destroy', () =>
    fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} webContents did-destroy\n`))
  await H.injectErrorHooks(win)
  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await H.sleep(1000)

  report.display = {
    scaleFactor: H.screen.getPrimaryDisplay().scaleFactor,
    sizeCss: H.screen.getPrimaryDisplay().size
  }

  await H.clickNav(win)
  await H.waitFor(win, (s) => !!s.hostRect, 3000, '编辑页挂载')
  await H.sleep(200)

  // ---- 1. 打开视频 + 小样本 SRT ----
  let liveAvailable = false
  await step('1-open-media', async () => {
    await H.clickToolbarButton(win, '打开视频')
    let ready = null
    try {
      ready = await H.waitFor(win, (s) => /就绪/.test(s.statusText), 20000, '播放器 ready')
      liveAvailable = true
    } catch (error) {
      const failed = await H.snap(win)
      throw new Error(`播放器未就绪：${error.message}；状态=${failed.statusText}`)
    }
    await H.clickToolbarButton(win, '打开字幕')
    const loaded = await H.waitFor(win, (s) => (s.cueCount ?? 0) >= 3, 15000, '小样本字幕载入')
    // 现行 UI 的 cue 全量列表在抽屉里（按需挂载）；后面步骤基于 .ed-cue-row 操作，先展开。
    await H.clickToolbarButton(win, '展开时间轴')
    await H.waitFor(win, (s) => (s.rowCount ?? 0) >= 3, 5000, '字幕抽屉展开')
    return { fps: ready.fps, aspect: ready.aspect, durationMs: ready.durationMs, cueCount: loaded.cueCount }
  })

  // ---- 2. 打轴：边界平移 + 切分 ----
  await step('2-shift-split', async () => {
    if ((await allCues(win)).length < 1) throw new Error('无 cue 可操作')
    await selectRow(win, 0)
    await H.sleep(200)
    const before = await allCues(win)
    // 后移 0.1s：选中条起止 +100ms；等服务回执落地。
    await H.clickToolbarButton(win, '后移 0.1s')
    const shiftDeadline = Date.now() + 1500
    let afterShift = before
    while (Date.now() < shiftDeadline) {
      afterShift = await allCues(win)
      if (afterShift[0].start === before[0].start + 100 && afterShift[0].end === before[0].end + 100) break
      await H.sleep(80)
    }
    const dStart = afterShift[0].start - before[0].start
    const dEnd = afterShift[0].end - before[0].end
    if (Math.abs(dStart - 100) > 3 || Math.abs(dEnd - 100) > 3) {
      throw new Error(`平移量不符：start ${before[0].start}→${afterShift[0].start}（Δ${dStart}），end Δ${dEnd}`)
    }
    // 切分：播放头需落在首条区间内；先播放约 0.8s 再暂停。
    if (liveAvailable) {
      await H.clickToolbarButton(win, '播放|暂停')
      await H.sleep(800)
      await H.clickToolbarButton(win, '播放|暂停')
      await H.sleep(250)
    }
    const beforeSplit = (await allCues(win)).length
    await H.clickToolbarButton(win, '切分')
    const afterSplit = await waitCues(win, beforeSplit + 1, 3000)
    return { before: before.length, afterShift: afterShift.length, dStart, dEnd, afterSplit }
  })

  // ---- 3. 编辑：插入 + 删除 ----
  await step('3-insert-delete', async () => {
    const before = await cueCount(win)
    await H.clickToolbarButton(win, '插入')
    const afterInsert = await waitCues(win, before + 1, 3000)
    const rows = await allCues(win)
    // 选中新插入条（末条）后删除。
    await selectRow(win, rows.length - 1)
    await H.sleep(150)
    await H.clickToolbarButton(win, '删除选中')
    const afterDelete = await waitCues(win, before, 3000)
    return { before, afterInsert, afterDelete }
  })

  // ---- 3b. 文本输入：含斜杠不被改写，失焦提交 ----
  await step('3b-text-slash', async () => {
    const beforeText = (await allCues(win))[0].text
    const probe = await H.evalJs(win, `(() => {
      const input = document.querySelector('.ed-cue-row .c-text');
      if (!input) return { found: false };
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, '10/12 A/B');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
      return { found: true, value: input.value };
    })()`)
    if (!probe.found) throw new Error('找不到首条 .c-text')
    await H.sleep(200)
    const rows = await allCues(win)
    if (rows[0].text !== '10/12 A/B') throw new Error('文本含斜杠被改写：' + JSON.stringify(rows[0].text))
    return { beforeText, afterText: rows[0].text }
  })

  // ---- 4. 撤销 / 重做：逐条比对快照 ----
  await step('4-undo-redo', async () => {
    const snapshot = await allCues(win)
    if (snapshot.length < 1) throw new Error('快照为空')
    await selectRow(win, 0)
    await H.sleep(150)
    await H.clickToolbarButton(win, '删除选中')
    await waitCues(win, snapshot.length - 1, 3000)
    // 撤销回快照。
    await H.clickToolbarButton(win, '撤销')
    await waitCues(win, snapshot.length, 3000)
    const undone = await allCues(win)
    const mismatch = []
    if (undone.length !== snapshot.length) mismatch.push(`条数 ${undone.length} != ${snapshot.length}`)
    for (let i = 0; i < Math.min(undone.length, snapshot.length); i += 1) {
      if (undone[i].start !== snapshot[i].start || undone[i].end !== snapshot[i].end || undone[i].text !== snapshot[i].text) {
        mismatch.push(`cue${i} ${JSON.stringify(undone[i])} != ${JSON.stringify(snapshot[i])}`)
      }
    }
    if (mismatch.length) throw new Error('撤销未回到快照：' + mismatch.slice(0, 3).join('；'))
    // 重做回删除后状态。
    await H.clickToolbarButton(win, '重做')
    await waitCues(win, snapshot.length - 1, 3000)
    const redone = await allCues(win)
    if (redone.length !== snapshot.length - 1) throw new Error(`重做后条数 ${redone.length} != ${snapshot.length - 1}`)
    return { snapshot: snapshot.length, undone: undone.length, redone: redone.length }
  })

  // ---- 5. 导出 SRT / ASS：字节级读回 ----
  await step('5-export-srt-ass', async () => {
    // 先保存，让 meta.path 指向夹具目录（导出建议路径 / 内嵌字幕都依赖它）。
    await H.clickToolbarButton(win, '保存（Ctrl+S）')
    await H.sleep(600)

    // 5a. SRT：属性面板「导出」按钮走 export-srt 模态真实 UI；经原生另存为桩选路径。
    await clickPropsButton(win, '导出')
    await H.sleep(200)
    dialogQueue.push(OUT_SRT)
    await H.evalJs(win, `(() => {
      const btn = Array.from(document.querySelectorAll('.modal-mask.open .btn'))
        .find((b) => b.textContent.trim() === '选择位置…');
      if (!btn) throw new Error('找不到选择位置按钮');
      btn.click();
    })()`)
    await H.sleep(300)
    const chosen = await H.evalJs(win, `(() => {
      const input = document.querySelector('.modal-mask.open .input.mono');
      return input ? { value: input.value, readOnly: input.readOnly } : null;
    })()`)
    if (!chosen || chosen.value !== OUT_SRT || !chosen.readOnly) {
      throw new Error('另存为路径未回填或输入框非只读：' + JSON.stringify(chosen))
    }
    await clickModalPrimary(win)
    await H.sleep(600)

    // 5b. ASS：UI 无独立入口（冻结段未挂 export-ass 按钮），经宿主桥 editSave
    // 直调 editor.save(mode=export-ass)，cue 数据取自当前 DOM，断言 ASS 头与 Dialogue 行数。
    const domCues = await allCues(win)
    const assResult = await H.evalJs(win, `(async () => {
      const cues = ${JSON.stringify(domCues)}.map((c) => ({ startMs: c.start, endMs: c.end, text: c.text }));
      const res = await window.api.editSave({
        file: ${JSON.stringify(OUT_ASS)}, cues,
        meta: { newline: '\\r\\n', hasBom: false },
        mode: 'export-ass', speakerMode: 'merged'
      });
      return res;
    })()`)
    await H.sleep(400)

    const srtExists = fs.existsSync(OUT_SRT)
    const srtBytes = srtExists ? fs.statSync(OUT_SRT).size : 0
    let srtBlocks = 0
    let firstTimecode = null
    if (srtExists) {
      const text = fs.readFileSync(OUT_SRT, 'utf8')
      srtBlocks = (text.match(/^\d+\s*$/gm) || []).length
      const tc = /(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})/.exec(text)
      firstTimecode = tc ? `${tc[1]} --> ${tc[2]}` : null
    }
    const assExists = fs.existsSync(OUT_ASS)
    let assHeader = false
    let dialogueCount = 0
    let assBytes = 0
    if (assExists) {
      const text = fs.readFileSync(OUT_ASS, 'utf8')
      assHeader = text.includes('[Script Info]')
      dialogueCount = (text.match(/^Dialogue:/gm) || []).length
      assBytes = fs.statSync(OUT_ASS).size
    }
    if (!srtExists || srtBytes === 0) throw new Error(`SRT 未写出：${OUT_SRT}`)
    if (srtBlocks < 1) throw new Error('SRT 块数为 0')
    if (!assExists || !assHeader || dialogueCount < 1) {
      throw new Error(`ASS 未达标：exists=${assExists} header=${assHeader} dialogue=${dialogueCount} bridge=${JSON.stringify(assResult && assResult.ok)}`)
    }
    return { srtBytes, srtBlocks, firstTimecode, assBytes, assHeader, dialogueCount, assBridgeOk: assResult && assResult.ok }
  })

  // ---- 6. 内嵌字幕 ----
  await step('6-compose', async () => {
    if (!liveAvailable) throw new Error('live 未就绪，跳过内嵌')
    // UI 模态的 video/sub 由 workspace meta 回填；本步骤经宿主桥 compose:run 直调，
    // 入参 video=样片、sub=已落盘夹具，校验真实产物（软封装 copy，不重编码）。
    const outMp4 = path.join(TEMP_ROOT, 'composed.mp4')
    const bridge = await H.evalJs(win, `(async () => {
      if (typeof window.api?.composeRun !== 'function') return { ok: false, message: '桥未暴露 composeRun' };
      const res = await window.api.composeRun({
        video: ${JSON.stringify(MEDIA)},
        sub: ${JSON.stringify(SMALL_SRT)},
        container: 'mp4', mode: 'soft', out: ${JSON.stringify(outMp4)}
      });
      return res;
    })()`)
    await H.sleep(500)
    const produced = fs.existsSync(outMp4) ? fs.statSync(outMp4).size : 0
    const sourceSize = fs.existsSync(MEDIA) ? fs.statSync(MEDIA).size : 0
    const ok = produced > sourceSize
    if (!ok) throw new Error(`产出不达标：produced=${produced} source=${sourceSize} bridge=${JSON.stringify(bridge)}`)
    return { produced, sourceSize, bridgeOk: bridge && bridge.ok, bridgeOut: bridge && (bridge.result?.out || bridge.out) }
  })

  // ---- 7. live：播放 / 暂停 / 步进 / 倍速（确定性同步点） ----
  await step('7-live-controls', async () => {
    if (!liveAvailable) throw new Error('live 未就绪，跳过播放/步进/倍速')
    const ensurePaused = async () => {
      let s = await H.snap(win)
      if (s.playing) { await H.clickToolbarButton(win, '播放|暂停'); await H.sleep(300) }
      return H.snap(win)
    }
    const waitPlaying = async (want, timeoutMs = 1500) => {
      const deadline = Date.now() + timeoutMs
      let s = await H.snap(win)
      while (Date.now() < deadline) {
        s = await H.snap(win)
        if (!!s.playing === want) return s
        await H.sleep(60)
      }
      return s
    }

    // 暂停稳态：先确保已暂停，再测 300ms 漂移。
    await ensurePaused()
    await H.sleep(300)
    const q0 = await H.snap(win)
    await H.sleep(300)
    const q1 = await H.snap(win)
    const pauseDrift = (q1.positionMs ?? 0) - (q0.positionMs ?? 0)

    // step：暂停 → 读 position → 发 step → 等 player:state 新帧（上限 150ms）→ 再读。
    await ensurePaused()
    const s0 = await H.snap(win)
    await H.clickToolbarButton(win, '下一帧')
    let s1 = null
    const stepDeadline = Date.now() + 150
    while (Date.now() < stepDeadline) {
      await H.sleep(30)
      s1 = await H.snap(win)
      if ((s1.positionMs ?? 0) > (s0.positionMs ?? -1)) break
    }
    const stepFrom = s0.positionMs
    const stepTo = s1 ? s1.positionMs : stepFrom
    const stepDelta = (stepTo ?? stepFrom) - stepFrom
    const fps = s1?.fps || 30
    const expectedFrame = 1000 / fps
    const stepOk = stepDelta >= expectedFrame - 3 && stepDelta <= expectedFrame + 3

    // speed：重载样片复位播放头（守 EOF，绕过本地头与 daemon seek 不同步）；
    // 确认进入播放态后再开 1s 窗；1× d1 → 再次重载 → 2× d2。
    const reload = async () => {
      dialogQueue.push(MEDIA)
      await H.clickToolbarButton(win, '打开视频')
      await H.waitFor(win, (s) => /就绪/.test(s.statusText), 20000, '重载复位')
      await H.sleep(400)
      await ensurePaused()
    }
    await reload()
    await H.pickSpeed(win, '1×')
    await H.clickToolbarButton(win, '播放|暂停')
    const p0 = await waitPlaying(true)
    const t0 = await H.snap(win)
    await H.sleep(1000)
    const t1 = await H.snap(win)
    await H.clickToolbarButton(win, '播放|暂停')
    await waitPlaying(false)
    const d1 = (t1.positionMs ?? 0) - (t0.positionMs ?? 0)
    await reload()
    await H.pickSpeed(win, '2×')
    await H.clickToolbarButton(win, '播放|暂停')
    await waitPlaying(true)
    const t0b = await H.snap(win)
    await H.sleep(1000)
    const r1 = await H.snap(win)
    await H.clickToolbarButton(win, '播放|暂停')
    await waitPlaying(false)
    const d2 = (r1.positionMs ?? 0) - (t0b.positionMs ?? 0)
    const ratio = d1 > 0 ? +(d2 / d1).toFixed(2) : null

    const problems = []
    if (pauseDrift >= 120) problems.push(`暂停漂移 ${pauseDrift}ms`)
    if (!stepOk) problems.push(`步进 Δ${stepDelta}ms 不符期望帧 ${expectedFrame.toFixed(1)}ms`)
    if (ratio === null || ratio < 1.4) problems.push(`倍速比 ${ratio} < 1.4（d1=${d1}, d2=${d2}）`)
    if (problems.length) throw new Error(problems.join('；'))
    return { pauseDrift, step: { from: stepFrom, to: stepTo, delta: stepDelta, fps, expectedFrame: +expectedFrame.toFixed(2) }, speed: { d1, d2, ratio, t0: t0.positionMs, t0b: t0b.positionMs } }
  })

  // ---- §4 四角特写（裁舞台孔四角） ----
  await step('4-corner-crops', async () => {
    if (!liveAvailable) throw new Error('live 未就绪，跳过四角特写')
    H.raiseWindow(win, log)
    await H.sleep(300)
    const png = await win.webContents.capturePage()
    fs.writeFileSync(FULL_SHOT, png.toPNG())
    const snapShot = await H.snap(win)
    const host = snapShot.hostRect
    if (!host) throw new Error('无 host 矩形')
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0 }
    const stage = snapShot.stageVars && num(snapShot.stageVars.w) > 0
      ? { x: host.x + num(snapShot.stageVars.x), y: host.y + num(snapShot.stageVars.y),
          w: num(snapShot.stageVars.w), h: num(snapShot.stageVars.h) }
      : host
    const outJson = path.join(H.LOG_DIR, 'p7-2-corner-crops.json')
    const probe = await H.runPyProbe(
      path.join(__dirname, 'corner_crop.py'),
      ['--image', FULL_SHOT, '--x', String(stage.x), '--y', String(stage.y),
        '--w', String(stage.w), '--h', String(stage.h), '--dpr', String(host.dpr),
        '--out-dir', H.SHOT_DIR, '--prefix', 'p7_corner', '--box', '8', '--zoom', '20'],
      outJson
    )
    if (!probe.json || !probe.json.ok) throw new Error(`裁剪探针失败：${probe.err || probe.out}`)
    const corners = probe.json.corners
    const solids = Object.values(corners).filter((c) => c.solid)
    if (solids.length) throw new Error(`存在纯色角块：${solids.map((c) => c.path).join(',')}`)
    report.cornerCrops = probe.json
    const liveState = { playerReady: /就绪/.test(snapShot.statusText || ''), hostRect: !!host, stageVars: !!snapShot.stageVars }
    return {
      liveState,
      host, stage,
      corners: Object.fromEntries(Object.entries(corners).map(([k, v]) => [k, {
        bytes: v.bytes, colors: v.colors, solid: v.solid,
        cropSize: v.cropSize, upSize: v.upSize, physRect: v.physRect, cssRect: v.cssRect
      }]))
    }
  })

  // ---- §5 7 页巡检 ----
  await step('5-page-inspection', async () => {
    const beforeErrors = consoleErrors.length
    const pages = await H.evalJs(win, `(async () => {
      const labels = Array.from(document.querySelectorAll('.nav-item')).map((n) => n.textContent.trim());
      const out = [];
      for (const label of labels) {
        Array.from(document.querySelectorAll('.nav-item')).find((n) => n.textContent.trim() === label).click();
        let active = null;
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 120));
          active = document.querySelector('.page.active');
          if (active && active.textContent.trim().length >= 20) break;
        }
        let style = null;
        if (active) {
          const cs = getComputedStyle(active);
          style = { bg: cs.backgroundColor, color: cs.color, height: Math.round(active.getBoundingClientRect().height), display: cs.display };
        }
        out.push({ label, id: active ? active.id : null, textLength: active ? active.textContent.trim().length : 0, style });
      }
      return out;
    })()`)
    const failures = pages.filter((p) => !p.id || p.textLength < 20).map((p) => `${p.label}(${p.id || '无页面'})`)
    const styleFailures = pages.filter((p) => !p.style || p.style.height < 100 || p.style.display === 'none')
      .map((p) => `${p.label}(${p.id}) h=${p.style?.height} display=${p.style?.display}`)
    const editPage = pages.find((p) => p.id === 'page-edit')
    const afterErrors = consoleErrors.length
    if (failures.length) throw new Error(`页面塌陷：${failures.join('；')}`)
    if (styleFailures.length) throw new Error(`页面计算样式塌陷：${styleFailures.join('；')}`)
    if (!editPage) throw new Error('#page-edit 未在巡检中出现')
    if (afterErrors !== beforeErrors) throw new Error(`巡检期间新增 console 错误：${afterErrors - beforeErrors}`)
    return { pages, editPresent: true, newConsoleErrors: afterErrors - beforeErrors, pagesCssTouched: false }
  })

  // ---- 8. 2000 cue 性能 ----
  await step('8-perf-2000', async () => {
    await H.clickNav(win)
    await H.sleep(200)
    // 脏状态下载入新字幕会先弹替换确认；若弹窗在，点「放弃改动」放行。
    const maybeModal = await H.snap(win)
    if (maybeModal.modalOpen) {
      await H.evalJs(win, `(() => {
        const btns = Array.from(document.querySelectorAll('.modal-mask.open .modal-foot .btn'));
        const primary = btns.find((b) => b.classList.contains('btn-primary'));
        if (primary) primary.click();
      })()`)
      await H.sleep(300)
    }
    dialogQueue.push(BIG_SRT)
    await H.clickToolbarButton(win, '打开字幕')
    await H.waitFor(win, (s) => (s.cueCount ?? 0) >= 2000, 20000, '2000 cue 载入')
    H.raiseWindow(win, log)
    await H.sleep(300)
    const perf = await H.perfBenchmark(win, 3000)
    report.perf = perf
    if (!(perf.avgFps >= 55 && perf.p95Ms <= 20)) {
      throw new Error(`性能不达标：fps=${perf.avgFps} p95=${perf.p95Ms}ms`)
    }
    return perf
  })

  // ---- 10. 活动资源 / 进程残留（关窗前进程内快照；进程级残留由门禁跑完后探针复核） ----
  report.residual = collectResidual()
  await step('10-residual', async () => report.residual)

  // 合并渲染层错误（关窗前读取，避免窗口销毁后取不到 __liveErrors）。
  let liveErrors = []
  try { liveErrors = await H.evalJs(win, `window.__liveErrors || []`) } catch { /* 页面已销毁 */ }
  const split = H.splitConsoleErrors(consoleErrors, liveErrors)
  report.consoleErrors = split
  H.record(report, log, 'console-errors', split.real.length === 0 && split.liveErrors.length === 0 ? 'pass' : 'red',
    { real: split.real, passiveWarningCount: split.passiveWarnings.length, liveErrors: split.liveErrors })
  H.persistSidecar(report)

  // ---- 9. 脏退出：取消一次（存活）+ 放弃一次（关闭） ----
  // 判定口径（探针 p7-2-unload-probe.json 已证实）：主进程 win.close() → 渲染层
  // beforeunload preventDefault → 主进程 will-prevent-unload 触发；CDP 真实鼠标点按钮。
  let cancelAlive = false
  let discardClosed = false
  await step('9-dirty-exit', async () => {
    const trace9 = (msg) => fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} 9 ${msg}\n`)
    const sub = { cancel: { ok: false }, discard: { ok: false } }
    if (!win || win.isDestroyed()) throw new Error('窗口已销毁，无法做脏退出')
    trace9('alive')
    await closeTopModal(win)
    trace9('modal-closed')
    const dirtyDiag = await H.evalJs(win, `(() => {
      const input = document.querySelector('.ed-cue-row .c-text');
      if (!input) return { found: false };
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'P7-2 脏退出测试文本');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
      return { found: true, value: input.value };
    })()`)
    trace9(`dirtyDiag=${JSON.stringify(dirtyDiag)}`)
    await H.sleep(300)
    const status0 = await H.snap(win)
    trace9(`status=${status0.statusText}`)
    if (!/未保存/.test(status0.statusText)) throw new Error('未进入 dirty 态：' + status0.statusText)

    // 9a. 主进程 win.close() → will-prevent-unload 触发 1 次 → 弹窗可见 → CDP 点取消 → 存活。
    try {
      const firesBefore = unloadFires.length
      win.close()
      trace9('close-sent(main)')
      await H.sleep(600)
      const modal1 = await H.snap(win)
      trace9(`modal1=${modal1.modalOpen} title=${modal1.modalTitle} unload=${unloadFires.length}`)
      if (unloadFires.length !== firesBefore + 1) throw new Error(`will-prevent-unload 触发次数不符：期望 ${firesBefore + 1}，实际 ${unloadFires.length}`)
      if (!modal1.modalOpen) throw new Error('脏退出弹窗未出现')
      const cancelRect = await H.domRect(win, '.modal-mask.open .modal-foot .btn:not(.btn-primary)')
      if (!cancelRect) throw new Error('找不到取消按钮')
      await H.cdpClickRect(win, cancelRect)
      await H.sleep(300)
      const afterCancel = await H.snap(win).catch(() => null)
      cancelAlive = !win.isDestroyed() && H.BrowserWindow.getAllWindows().length > 0
      trace9(`afterCancel modal=${afterCancel?.modalOpen} alive=${cancelAlive} destroyed=${win.isDestroyed()} unload=${unloadFires.length}`)
      if (!cancelAlive) throw new Error(`取消后窗口被关闭（modalOpen=${afterCancel?.modalOpen}）`)
      if (afterCancel && afterCancel.modalOpen) throw new Error('取消后弹窗仍在')
      sub.cancel = { ok: true, alive: cancelAlive, modalClosed: !afterCancel?.modalOpen, unloadFires: unloadFires.length, cancelRect }
    } catch (error) {
      sub.cancel = { ok: false, error: String(error && error.message || error) }
      trace9('cancel red ' + sub.cancel.error)
    }
    report.dirtyExit = { cancel: sub.cancel }
    H.persistSidecar(report)

    report.residual = collectResidual()

    // 9b. 再次 win.close() → will-prevent-unload 第 2 次 → CDP 点「放弃改动」→ 窗口销毁，不再触发。
    try {
      if (win.isDestroyed()) throw new Error('取消后窗口已销毁，无法再测放弃路径')
      const firesBefore = unloadFires.length
      win.close()
      await H.sleep(600)
      const modal2 = await H.snap(win)
      const modal2Open = !!modal2.modalOpen
      trace9(`modal2=${modal2Open} title=${modal2.modalTitle} unload=${unloadFires.length}`)
      report.dirtyExit.discard = { modal2Open, modal2Title: modal2.modalTitle, unloadBefore: firesBefore }
      H.persistSidecar(report)
      if (!modal2Open) throw new Error('第二次关闭未再弹出确认框')
      if (unloadFires.length !== firesBefore + 1) throw new Error(`第二次 will-prevent-unload 触发次数不符：期望 ${firesBefore + 1}，实际 ${unloadFires.length}`)
      const discardRect = await H.domRect(win, '.modal-mask.open .modal-foot .btn.btn-primary')
      if (!discardRect) throw new Error('找不到放弃按钮')

      const closedPromise = new Promise((resolve) => {
        if (win.isDestroyed()) return resolve(true)
        win.once('closed', () => resolve(true))
      })

      // 关闭前预记录：取消已过、二次弹窗与按钮就位；销毁由 closed 事件确认。
      sub.discard = { ok: true, pendingClose: true, unloadFires: unloadFires.length, discardRect }
      report.dirtyExit.discard = { ...report.dirtyExit.discard, ...sub.discard }
      H.record(report, log, '9-dirty-exit', 'pass', { cancelAlive, dirtyDiag, unloadFires: unloadFires.length, sub })
      H.persistSidecar(report)
      syncExit()

      await H.cdpClickRect(win, discardRect)
      discardClosed = await Promise.race([closedPromise, H.sleep(500).then(() => false)])
      if (!discardClosed) throw new Error('放弃后窗口未关闭')
      sub.discard.closed = true
      sub.discard.pendingClose = false
      report.checks['9-dirty-exit'].detail.sub = sub
      H.persistSidecar(report)
    } catch (error) {
      sub.discard = { ok: false, error: String(error && error.message || error), modal2Open: report.dirtyExit.discard?.modal2Open, discardClosed }
      trace9('discard red ' + sub.discard.error)
      H.record(report, log, '9-dirty-exit', 'red', { cancelAlive, dirtyDiag, unloadFires: unloadFires.length, sub })
    }
    H.persistSidecar(report)
    syncExit()
    return { cancelAlive, discardClosed, dirtyDiag, unloadFires: unloadFires.length, sub }
  })

  // 负向测试缝：P72_FORCE_RED=1 时注入一条合成 red，验证非零退出码传播（默认关闭）。
  if (process.env.P72_FORCE_RED === '1') {
    H.record(report, log, 'synthetic-force-red', 'red', { error: 'negative-test seam（验证 red → exit 1）' })
  }
  const failed = Object.values(report.checks).filter((c) => c.status === 'red')
  const info = JSON.stringify({
    checks: Object.fromEntries(Object.entries(report.checks).map(([k, v]) => [k, v.status])),
    perf: report.perf,
    consoleErrors: { real: split.real.length, passive: split.passiveWarnings.length, live: split.liveErrors.length }
  }, null, 2)
  finish(failed.length ? 1 : 0, info)
}).catch((error) => {
  report.problems.push(String(error && error.stack || error))
  finish(2, '编辑器检查异常：' + report.problems[report.problems.length - 1])
})

H.app.on('window-all-closed', () => {
  fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} event window-all-closed exit=${exitCode}\n`)
  H.app.exit(exitCode)
})
H.app.on('quit', () => fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} event quit\n`))
process.on('exit', (code) => fs.appendFileSync(path.join(H.LOG_DIR, 'p7-2-trace.log'), `${new Date().toISOString()} process exit code=${code} finished=${finished}\n`))
process.on('SIGINT', () => H.app.exit(0))
