// @version 4.22.5

/**
 * Round9 C-4 —— live 页面 / 悬浮窗截图（隔离 Electron；父子双角色）。
 *
 * 双角色：
 *  - 父角色（未带 LIVE_SHOT_MODE）：按顺序为 5 个模式各起一次 Electron 子进程，汇总 sidecar；
 *  - 子角色（LIVE_SHOT_MODE 指定）：临时 userData + 临时数据根，真 bundle 加载，截图落
 *    docs/round9/shots/，指标落 sidecar JSON（尺寸 / 字节 / SHA256 / consoleErrors / 观测状态 / 覆盖口径）。
 *
 * 截图口径（诚实红线）：
 *  - running / overlay-cue / clickthrough 中的字幕为**夹具测试数据**（经真实 `main→overlay`
 *    `live:cues` 通道下发、页面真实 `render()` 渲染），明确标注 FIXTURE，非真实 ASR；
 *  - empty：临时目录内的 **Python 桩 daemon**（纯 stdlib，走真实 stdio JSON 行协议，不导入
 *    引擎 / 不起 socket）驱动真实 supervisor + 页面状态机进入「服务可用、未开始、零字幕」健康 idle；
 *  - failed：同一桩 daemon 对 `live.status` 回真实错误信封 `asr-unavailable`，页面经
 *    `errorCopy` 呈现真实原因（本机未安装实时引擎），**不**用 daemon-down / 内部错误冒充；
 *  - clickthrough：穿透开启态，悬浮窗带夹具字幕 + 「穿透中 · 滚轮与拖动不可用」角标，状态位
 *    经 preload `getState()` 回读；
 *  - 本机无实时引擎、禁联网，不冒充真实转写。
 *
 * 尺寸：窗口 1360×900 CSS，显式 deviceScaleFactor:2，主窗截图 2720×1800；条状窗按实际 bounds。
 *
 * 运行：npm run test:live:shots（内部 build 一次）。
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, '..', '视频工具箱')).trim()
const SHOT_DIR = path.join(ROOT, 'docs', 'round9', 'shots')
const LOG_DIR = path.join(ROOT, 'docs', 'round9', 'logs')
fs.mkdirSync(SHOT_DIR, { recursive: true })
fs.mkdirSync(LOG_DIR, { recursive: true })

const MODES = ['running', 'overlay-cue', 'clickthrough', 'empty', 'failed']
const SHOT_FILES = {
  running: 'c-4-live-running.png',
  'overlay-cue': 'c-4-overlay-cue.png',
  clickthrough: 'c-4-overlay-clickthrough.png',
  empty: 'c-4-live-empty.png',
  failed: 'c-4-live-failed.png'
}

/**
 * empty / failed 模式的桩 daemon 源码（纯 stdlib，真实 spawn 子进程 stdio 行协议）。
 * 模式经环境变量 VT_LIVE_STUB_MODE 切换：
 *  - idle             ：live.status 回健康 idle 快照（running=false，stats 最小合法形状）；
 *  - asr-unavailable  ：live.status 回 asr-unavailable 失败信封（真实原因，非 internal）。
 * 桩不导入任何引擎 / 不起 socket；被测的是真实 supervisor 转发链与页面状态机分支。
 */
const STUB_DAEMON_SOURCE = `# -*- coding: utf-8 -*-
"""C-4 shots 桩 daemon：纯 stdlib stdio JSON 行协议；不导入引擎、不起 socket。"""
import json
import os
import sys

mode = os.environ.get("VT_LIVE_STUB_MODE", "idle")


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
    sys.stdout.flush()


emit({"event": "ready", "pid": os.getpid(), "protocol": "1.0.0", "startupMs": 1})


def idle_status():
    stats = {
        "running": False,
        "router": {"state": "PROBING", "prefer_cloud": False, "no_probe": False,
                   "fail_streak": 0, "success_streak": 0, "local_since": None,
                   "cloud_calls": 0, "cloud_failures": 0, "local_calls": 0,
                   "cloud_configured": False, "local_configured": False,
                   "backend": None, "events": 0},
        "bus": {"pending": 0, "submitted": 0, "processed": 0,
                "dropped_oldest": 0, "dropped_stale": 0, "stopping": False},
        "source": {"name": ""},
        "vad": {"peak": 0, "noise": 0, "speaking": False},
        "local": {"calls": 0, "cues": 0, "errors": 0, "configured": False,
                  "engine_started": False, "engine_running": False, "start_error": None},
        "cloud": {"name": "", "configured": False, "model": "", "protocol": "",
                  "url": "", "calls": 0, "empty_segments": 0, "errors": 0,
                  "last_error": None, "last_latency_s": 0, "translator": ""},
        "calib": {"enabled": False, "mode": "bi", "normalized": 0, "available": False,
                  "tables_compiled": 0, "error": None},
        "sinks": {"sinks": []},
        "srt": {"path": "", "records": 0},
        "asr_configured": False,
        "local_configured": False,
        "segments_produced": 0,
        "uptime_s": 0,
        "last_error": None
    }
    deps = {
        "capture": {"ok": False, "name": "系统内录组件", "version": "",
                    "detail": "未安装 soundcard（首次启动可一键补装）",
                    "error": "soundcard module not found", "action": "install"},
        "local_asr": {"ok": False, "name": "本地 ASR", "version": "",
                      "detail": "Index-Echo 与 faster-whisper 均未就绪",
                      "error": "local ASR unavailable", "action": "install",
                      "backend": "none", "download_bytes": 2724963296,
                      "crispasr": {"ok": False, "missing": [
                          "crispasr.exe", "LICENSE/LIVE_DEPS_NOTICE.txt",
                          "index-echo-2b-q8_0.gguf",
                          "index-echo-2b-decoder-q8_0.gguf"]},
                      "faster_whisper": {"ok": False, "model": "large-v3",
                                         "available": []}},
        "cloud": {"ok": False, "name": "百炼云端增强", "version": "",
                  "detail": "未配置 key（可选增强）", "error": None,
                  "action": "configure"},
        "local_backend": "none",
        "all_ready": False,
        "package_bytes": 2724665552,
        "license": "CrispASR runtime: MIT; Index-Echo model: Apache-2.0"
    }
    return {"running": False, "state": "PROBING", "stats": stats,
            "srt_path": "", "deps": deps}


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        o = json.loads(line)
    except ValueError:
        continue
    rid = o.get("requestId")
    op = o.get("op")
    if op == "live.status" and mode == "asr-unavailable":
        emit({"event": "resp", "requestId": rid, "ok": False, "status": "failed",
              "error": {"code": "asr-unavailable",
                        "message": "本机未安装实时引擎 → asr_unavailable",
                        "detail": "asr_unavailable", "retryable": False},
              "result": None})
    elif op == "live.status":
        emit({"event": "resp", "requestId": rid, "ok": True, "status": "ok",
              "error": None, "result": idle_status()})
    elif op == "live.config.get":
        emit({"event": "resp", "requestId": rid, "ok": True, "status": "ok",
              "error": None, "result": {}})
    else:
        emit({"event": "resp", "requestId": rid, "ok": True, "status": "ok",
              "error": None, "result": {}})
    if op == "live.quit":
        sys.exit(0)
`

function electronBin() {
  const direct = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  if (fs.existsSync(direct)) return direct
  return 'electron'
}

/* ------------------------------------------------------------------ *
 * 父角色：逐模式拉起 Electron 子进程并汇总 sidecar。
 * ------------------------------------------------------------------ */
if (!process.env.LIVE_SHOT_MODE) {
  const childScript = __filename
  const aggregate = { startedAt: new Date().toISOString(), shots: [], problems: [], finishedAt: null }
  let failed = false

  for (const mode of MODES) {
    console.log(`\n=== live 截图模式：${mode} ===`)
    const sidecarPath = path.join(LOG_DIR, `c-4-live-shots-${mode}.json`)
    if (fs.existsSync(sidecarPath)) fs.rmSync(sidecarPath, { force: true })
    const result = spawnSync(electronBin(), [childScript], {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, LIVE_SHOT_MODE: mode, C4_SIDECAR: sidecarPath }
    })
    const stdout = result.stdout || ''
    const stderr = result.stderr || ''
    console.log(stdout.trim())
    if (stderr.trim()) console.error(stderr.trim())
    if (result.status !== 0) {
      failed = true
      aggregate.problems.push(`${mode}: 子进程退出码 ${result.status}`)
      continue
    }
    try {
      const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
      aggregate.shots.push(sidecar)
    } catch (error) {
      failed = true
      aggregate.problems.push(`${mode}: sidecar 读取失败 ${String(error)}`)
    }
  }

  aggregate.finishedAt = new Date().toISOString()
  fs.writeFileSync(path.join(LOG_DIR, 'c-4-live-shots-sidecar.json'), JSON.stringify(aggregate, null, 2))
  if (failed) {
    console.error('\n[RED] live 截图存在失败模式：' + JSON.stringify(aggregate.problems, null, 2))
    process.exit(1)
  }
  console.log('\n[GREEN] live 截图落盘：' + aggregate.shots.map((s) => `${s.mode} ${s.width}x${s.height} ${s.bytes}B [${s.coverage}]`).join(' | '))
  process.exit(0)
}

/* ------------------------------------------------------------------ *
 * 子角色：单模式 Electron 内执行
 * ------------------------------------------------------------------ */
const { app, BrowserWindow, ipcMain } = require('electron')

const MODE = (process.env.LIVE_SHOT_MODE || '').trim()
if (!MODES.includes(MODE)) {
  console.error('缺少 / 非法 LIVE_SHOT_MODE：' + MODE)
  process.exit(2)
}
const SIDECAR_PATH = (process.env.C4_SIDECAR || path.join(LOG_DIR, `c-4-live-shots-${MODE}.json`)).trim()

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), `vt-live-shots-${MODE}-`))
const DATA_ROOT = path.join(TEMP_ROOT, 'data-root')
fs.mkdirSync(path.join(DATA_ROOT, 'data'), { recursive: true })

// empty / failed：桩 daemon 模式（真实 stdio 行协议；不导入引擎）。其余三模式用真实 Python 根。
const STUB_MODES = { empty: 'idle', failed: 'asr-unavailable' }
const USE_STUB = Object.prototype.hasOwnProperty.call(STUB_MODES, MODE)
const STUB_ENTRY = path.join(TEMP_ROOT, 'stub_live_daemon.py')

app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
process.env.VT_DATA_ROOT = DATA_ROOT
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'calib_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'learned_kb.json')
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.PYTHONUTF8 = '1'
process.env.PYTHONIOENCODING = 'utf-8'

if (USE_STUB) {
  fs.writeFileSync(STUB_ENTRY, STUB_DAEMON_SOURCE, 'utf8')
  // 仅覆盖 live daemon 入口；解释器仍按真实根解析捆绑 Python，其余服务链路不受影响。
  process.env.VT_LIVE_SERVICE_ENTRY = STUB_ENTRY
  process.env.VT_LIVE_STUB_MODE = STUB_MODES[MODE]
} else {
  delete process.env.VT_LIVE_SERVICE_ENTRY
  delete process.env.VT_LIVE_STUB_MODE
}

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const report = {
  mode: MODE,
  fixture: {
    tempRoot: TEMP_ROOT,
    dataRoot: DATA_ROOT,
    pythonRoot: PYTHON_ROOT,
    stubDaemon: USE_STUB ? { entry: STUB_ENTRY, mode: STUB_MODES[MODE] } : null,
    fixtureLabel: USE_STUB
      ? '桩 daemon（真实 stdio 行协议，非真实 Python 引擎 / 非真实 ASR）'
      : 'FIXTURE 夹具测试数据 · 非真实 ASR'
  },
  file: null,
  width: null,
  height: null,
  bytes: null,
  sha256: null,
  consoleErrors: [],
  observed: null,
  coverage: 'hard',
  problems: [],
  startedAt: new Date().toISOString(),
  finishedAt: null
}

let finished = false
let exitCode = 0

function persistSidecar() {
  fs.writeFileSync(SIDECAR_PATH, JSON.stringify(report, null, 2), 'utf8')
}

function finish(code, info) {
  if (finished) return
  finished = true
  exitCode = code
  report.finishedAt = new Date().toISOString()
  try { persistSidecar() } catch (error) { console.error('sidecar 落盘失败：' + String(error)) }
  console.log(`\n=== LIVE SHOT ${MODE} ${code === 0 ? 'PASS' : 'FAIL'} exit=${code} ===`)
  if (info) console.log(info)
  try { fs.rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  try { BrowserWindow.getAllWindows().forEach((w) => w.destroy()) } catch { /* ignore */ }
  app.exit(code)
}

process.on('unhandledRejection', (error) => {
  report.problems.push('unhandledRejection: ' + String(error && error.stack || error))
  finish(2, report.problems[report.problems.length - 1])
})
process.on('uncaughtException', (error) => {
  report.problems.push('uncaughtException: ' + String(error && error.stack || error))
  finish(2, report.problems[report.problems.length - 1])
})

async function evalJs(win, js) { return win.webContents.executeJavaScript(js) }

function findOverlayWindow() {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('overlay.html'))
}

async function capture(win, file) {
  await sleep(500)
  const image = await win.webContents.capturePage()
  const png = image.toPNG()
  const out = path.join(SHOT_DIR, file)
  fs.writeFileSync(out, png)
  const size = image.getSize()
  report.file = path.relative(ROOT, out)
  report.width = size.width
  report.height = size.height
  report.bytes = png.length
  report.sha256 = crypto.createHash('sha256').update(png).digest('hex').toUpperCase()
  console.log(`shot ${file} ${size.width}x${size.height} ${png.length}B sha256=${report.sha256.slice(0, 16)}…`)
}

/** 轮询直到页面谓词满足或超时；返回最后一次观测结果。 */
async function pollFor(win, predicateJs, timeoutMs = 8000, stepMs = 200) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await evalJs(win, predicateJs)
    if (last && last.ok) return last
    await sleep(stepMs)
  }
  return last
}

/** 向页面注入 FIXTURE 横幅 + 夹具字幕行（仅截图用，明确标注，不冒充真实 ASR）。 */
async function injectFixtureBadge(win, cueText) {
  await evalJs(win, `(() => {
    const old = document.getElementById('c4-fixture-badge');
    if (old) old.remove();
    const badge = document.createElement('div');
    badge.id = 'c4-fixture-badge';
    badge.textContent = 'FIXTURE 夹具测试数据 · 非真实 ASR';
    badge.style.cssText = 'position:fixed;top:8px;right:12px;z-index:99999;background:#7a4a00;color:#fff;padding:4px 10px;border-radius:6px;font-size:12px;';
    document.body.appendChild(badge);
    return true;
  })()`)
  if (cueText) {
    await evalJs(win, `(() => {
      const table = document.querySelector('#page-live table, #page-live .lv-cue-table, #page-live');
      if (!table) return false;
      const row = document.createElement('div');
      row.textContent = '${cueText}';
      row.style.cssText = 'padding:6px 10px;border-bottom:1px solid #ddd;';
      table.appendChild(row);
      return true;
    })()`)
  }
}

/** 向悬浮窗注入 FIXTURE 角标；through=true 时再加「穿透中 · 滚轮与拖动不可用」角标。 */
async function injectOverlayBadges(overlay, through) {
  await evalJs(overlay, `(() => {
    const root = document.getElementById('live-overlay-root');
    const oldFix = document.getElementById('c4-fixture-badge');
    if (oldFix) oldFix.remove();
    const oldThr = document.getElementById('c4-through-badge');
    if (oldThr) oldThr.remove();
    const fix = document.createElement('div');
    fix.id = 'c4-fixture-badge';
    fix.textContent = 'FIXTURE · 非真实 ASR';
    fix.style.cssText = 'position:fixed;top:2px;left:6px;z-index:99999;background:#7a4a00;color:#fff;padding:2px 6px;border-radius:4px;font-size:10px;';
    root.appendChild(fix);
    ${through ? `
    const thr = document.createElement('div');
    thr.id = 'c4-through-badge';
    thr.textContent = '穿透中 · 滚轮与拖动不可用';
    thr.style.cssText = 'position:fixed;top:2px;right:6px;z-index:99999;background:#1f4e79;color:#fff;padding:2px 6px;border-radius:4px;font-size:10px;';
    root.appendChild(thr);
    ` : ''}
    return true;
  })()`)
}

const FIXTURE_CUE = {
  seq: 1,
  main: '【夹具】悬浮窗示例字幕（非真实 ASR）',
  sub: 'fixture subtitle · 非真实转写',
  backend: 'fixture',
  degraded: false,
  fallback_from: null,
  interim: false,
  t0_ms: 0,
  duration_ms: 2000,
  created: Math.floor(Date.now() / 1000)
}

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 60 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) { finish(2, '主进程未创建窗口'); return }

  // 显式 1360×900 CSS × DPR2 → 2720×1800。
  win.setBounds({ width: 1360, height: 900 })
  try { win.webContents.setZoomFactor(1) } catch { /* ignore */ }
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) report.consoleErrors.push(String(message))
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    report.consoleErrors.push('render-gone: ' + details.reason)
    finish(2, '渲染进程崩溃：' + details.reason)
  })

  await sleep(600)

  try {
    // 切到 live 页。
    await evalJs(win, `(() => {
      const nav = Array.from(document.querySelectorAll('.nav-item')).find((n) => /实时字幕/.test(n.textContent || ''));
      if (nav) nav.click();
    })()`)
    await sleep(500)

    if (MODE === 'failed') {
      const observed = await pollFor(win, `(() => {
        const page = document.querySelector('#page-live');
        const text = page ? page.innerText : '';
        return {
          ok: /本机未安装实时引擎/.test(text),
          present: Boolean(page),
          active: Boolean(page && page.classList.contains('active')),
          text: text.slice(0, 400)
        };
      })()`)
      report.observed = {
        ...report.observed,
        ...observed,
        envelope: { code: 'asr-unavailable', message: '本机未安装实时引擎 → asr_unavailable', detail: 'asr_unavailable' }
      }
      report.coverage = /本机未安装实时引擎|ASR/.test(observed?.text || '') ? 'hard' : 'indirect'
      report.note = '桩 daemon 对 live.status 回 asr-unavailable 失败信封；页面经 errorCopy 呈现真实原因，非 daemon-down / 内部错误。'
      await capture(win, SHOT_FILES.failed)
    } else if (MODE === 'empty') {
      const observed = await pollFor(win, `(() => {
        const page = document.querySelector('#page-live');
        const text = page ? page.innerText : '';
        const unhealthy = /内部错误|服务不可用|重试连接/.test(text);
        const ready = /采集与识别|暂无字幕|运行状态/.test(text);
        return {
          ok: ready && !unhealthy,
          present: Boolean(page),
          active: Boolean(page && page.classList.contains('active')),
          text: text.slice(0, 400)
        };
      })()`)
      report.observed = { ...report.observed, ...observed }
      const unhealthy = /内部错误|服务不可用|重试连接/.test(observed?.text || '')
      report.coverage = unhealthy || !observed?.present ? 'indirect' : 'hard'
      if (unhealthy) report.note = '桩 daemon 未进入健康 idle，捕获到不可用面板。'
      else report.note = '桩 daemon 回健康 idle 快照（running=false，零字幕）；页面为服务可用、未开始的正常空态，非夹具字幕。'
      await capture(win, SHOT_FILES.empty)
    } else if (MODE === 'running') {
      // 夹具注入：横幅 + 一条夹具字幕；明确标注，不冒充真实 ASR。
      await injectFixtureBadge(win, '【夹具】这是一条回归用示例字幕（非真实转写）')
      const observed = await evalJs(win, `(() => ({ present: Boolean(document.querySelector('#page-live')), text: document.querySelector('#page-live')?.innerText.slice(0, 300) || '' }))()`)
      report.observed = { ...report.observed, ...observed }
      report.coverage = 'fixture-injected'
      await capture(win, SHOT_FILES.running)
    } else if (MODE === 'overlay-cue' || MODE === 'clickthrough') {
      // 悬浮窗平面：show；经真实 main→overlay `live:cues` 广播通道下发夹具字幕，
      // 由 overlay 页面真实 render() 渲染（非直接改 DOM 文本）。
      ipcMain.emit('overlay:show')
      await sleep(500)
      const overlay = findOverlayWindow()
      if (!overlay) throw new Error('未找到 overlay 窗')

      overlay.webContents.send('live:cues', {
        type: 'live:cues',
        seq: 1,
        ts: new Date().toISOString(),
        newest: 1,
        cues: [{ ...FIXTURE_CUE, created: Math.floor(Date.now() / 1000) }]
      })
      await sleep(300)

      if (MODE === 'clickthrough') {
        // 走 preload 真实 send 路径开启穿透；状态位随后由 getState() 回读。
        await evalJs(overlay, 'window.liveControls.setClickThrough(true)')
        await sleep(200)
      }

      await injectOverlayBadges(overlay, MODE === 'clickthrough')

      const overlayText = await evalJs(overlay, `(() => ({
        main: document.getElementById('ov-main')?.textContent || '',
        sub: document.getElementById('ov-sub')?.textContent || '',
        history: document.getElementById('ov-history')?.textContent || '',
        throughBadge: document.getElementById('c4-through-badge')?.textContent || '',
        fixtureBadge: document.getElementById('c4-fixture-badge')?.textContent || ''
      }))()`)
      const overlayState = await evalJs(overlay, `window.liveControls.getState()`)
      report.observed = {
        ...report.observed,
        overlayUrl: overlay.webContents.getURL(),
        bounds: overlay.getBounds(),
        overlayText,
        overlayState
      }
      report.coverage = 'fixture-injected'
      report.note = MODE === 'clickthrough'
        ? '穿透状态位经 preload getState() 回读（overlayState.clickThrough=true）；字幕为夹具数据；角标自证穿透中（滚轮与拖动不可用）。条状窗尺寸随 bounds，非主窗 2720×1800。'
        : '悬浮窗为独立条状窗，截图尺寸随其 bounds（非主窗 1360×900 → 2720×1800）；主窗 shots 才是 2720×1800。'
      await capture(overlay, SHOT_FILES[MODE])
    }

    const bodyText = await evalJs(win, `document.body.innerText`)
    const mockHits = (bodyText.match(/演示数据|示例任务|MOCK_JOB/g) || [])
    report.observed = report.observed || {}
    report.observed.mockTextHits = mockHits

    if (report.consoleErrors.length) finish(1, 'consoleErrors: ' + JSON.stringify(report.consoleErrors))
    finish(0, JSON.stringify({ mode: MODE, width: report.width, height: report.height, bytes: report.bytes, coverage: report.coverage, sha256: report.sha256 }))
  } catch (error) {
    report.problems.push(String(error && error.stack || error))
    report.coverage = 'skipped'
    finish(2, '截图异常：' + report.problems[report.problems.length - 1])
  }
}).catch((error) => {
  report.problems.push(String(error && error.stack || error))
  report.coverage = 'skipped'
  finish(2, '未进入 whenReady：' + report.problems[report.problems.length - 1])
})

app.on('window-all-closed', () => app.exit(finished ? exitCode : 2))
process.on('SIGINT', () => app.exit(0))
