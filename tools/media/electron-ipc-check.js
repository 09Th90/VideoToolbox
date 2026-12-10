// @version 4.22.5

/**
 * test:media:electron —— 真实 Electron / preload / IPC → Python media-service。
 *
 * 只验证四件事（照 tools/subtitle/electron-ipc-check.js 模板）：
 * 1. preload 白名单 30 个 invoke 方法 + onLog / onProgress 2 个事件方法全部在 window.api 上
 *    （32 键口径，含媒体 5 + 编辑 4 + 播放器命令 playerCommand）；
 * 2. 媒体端到端（全部经渲染层 window.api 发起）：
 *    - merge-run 手动一对（ffmpeg lavfi 造短视频 + m4a）成功且产物存在；
 *    - split-run copy 两段（-g 30 控制 GOP）；
 *    - download-probe 本地 HLS mock 成功；直链 no-quality 负例；
 *    - download-start 直链 mock 终态 resolve（成品落盘）+ progress / log 事件
 *      （scope=download、label 带 [jobId] 前缀）到达渲染层；
 *    - download-cancel 幂等（未知 jobId → not-running；已终态任务 → completed）；
 *    - merge 一成一败 → partial 不当成功（ok:false、error.code='partial'、partialOutput:true）。
 * 3. 不注入 VT_MEDIA_SERVICE_ENTRY：验证生产默认入口解析
 *    （<VT_PYTHON_ROOT>/src/features/_media_cli.py，I3 口径）。
 * 4. 学习库隔离：临时 userData + 临时 VT_DATA_ROOT + 全套 VT_NO_SYNC /
 *    VT_NO_CALIB_SYNC / VT_SYNC_DIR / VT_SYNC_ROOT / VT_SYNC_KB 指向临时根。
 *
 * 不请求真实外网：所有下载 / 探测目标都是 127.0.0.1 本地 mock（直链经本地正向代理）。
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(ROOT, '..', '视频工具箱')).trim()
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
const FFMPEG = path.join(PYTHON_ROOT, 'tools', 'ffmpeg.exe')

const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-media-ipc-'))
app.setPath('userData', path.join(TEMP_ROOT, 'userData'))
// I3 口径：显式清掉入口覆盖，验生产默认入口解析。
delete process.env.VT_MEDIA_SERVICE_ENTRY
process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE
process.env.VT_DATA_ROOT = TEMP_ROOT
// 学习库隔离全套：kb-sync 关闭，同步目录 / 目标 KB 全部指到临时根。
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP_ROOT, 'data', 'calib_sync')
process.env.VT_SYNC_ROOT = path.join(TEMP_ROOT, 'data', 'calib_sync_remote')
process.env.VT_SYNC_KB = path.join(TEMP_ROOT, 'subtitle_learned_kb.json')

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

const consoleErrors = []
let finished = false
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function finish(code, info) {
  if (finished) return
  finished = true
  console.log('\n=== MEDIA ELECTRON IPC ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (info) console.log(info)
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

const watchdog = setTimeout(() => finish(5, '媒体 Electron IPC 检查超时（240s）'), 240000)
watchdog.unref?.()

/** preload 白名单 30 个 invoke 方法（32 键 = 30 invoke + onLog/onProgress）。 */
const METHODS = [
  'configGet', 'configSet', 'ffmpegCheck', 'calibModes',
  'pickVideos', 'probe', 'pickSrt', 'saveSrt', 'writeSrt',
  'calibRun', 'translateRun', 'transcribeRun', 'composeRun',
  'settingsGet', 'settingsPatch', 'settingsTest', 'pickDirectory',
  'statusGet', 'infoProbe', 'pickMedia',
  'downloadProbe', 'downloadStart', 'downloadCancel', 'mergeRun', 'splitRun',
  'editLoad', 'editSave', 'editTransform', 'editWaveform', 'playerCommand'
]

/* ------------------------------------------------------------------ */
/* ffmpeg 夹具（与 tools/media/python.test.ts 同口径）                 */
/* ------------------------------------------------------------------ */

function runFfmpeg(args, label) {
  const result = spawnSync(FFMPEG, args, { encoding: 'utf8', windowsHide: true, timeout: 120000 })
  if (result.status !== 0) {
    throw new Error(`ffmpeg ${label} 失败：${(result.stderr || '').slice(-400)}`)
  }
}

function makeVideo(dir, name, opts = {}) {
  const { dur = 3.0, size = '320x240', gop = null } = opts
  const target = path.join(dir, name)
  fs.mkdirSync(dir, { recursive: true })
  const args = ['-y', '-f', 'lavfi', '-i', `color=c=blue:s=${size}:r=30:d=${dur}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p']
  if (gop) args.push('-g', String(gop))
  args.push('-c:a', 'aac', '-shortest', target)
  runFfmpeg(args, `生成 ${name}`)
  return target
}

function makeM4a(dir, name, dur = 3.0) {
  const target = path.join(dir, name)
  fs.mkdirSync(dir, { recursive: true })
  runFfmpeg(['-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`, '-c:a', 'aac', target],
    `生成 ${name}`)
  return target
}

/** 本地 HLS mock 素材：1280x720 短片 → index.m3u8 + master.m3u8（720p）。 */
function makeHls(dir, dur = 2.0) {
  const src = makeVideo(dir, 'hls_src.mp4', { dur, size: '1280x720' })
  const hlsDir = path.join(dir, 'hls')
  fs.mkdirSync(hlsDir, { recursive: true })
  runFfmpeg(['-y', '-i', src, '-c', 'copy', '-f', 'hls',
    '-hls_time', '1', '-hls_list_size', '0',
    '-hls_segment_filename', path.join(hlsDir, 'seg%02d.ts'),
    path.join(hlsDir, 'index.m3u8')], '生成 HLS')
  fs.writeFileSync(path.join(hlsDir, 'master.m3u8'), [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.42c01f,mp4a.40.2"',
    'index.m3u8',
    ''
  ].join('\n'), 'utf8')
  return hlsDir
}

/* ------------------------------------------------------------------ */
/* 本地 mock（与 tools/media/lib/harness.mjs 同口径，只监听 127.0.0.1） */
/* ------------------------------------------------------------------ */

/** 静态文件 mock：routes 为 { [路径]: { file, contentType } }，未命中 404。 */
function startStaticMock(routes) {
  const server = http.createServer((req, res) => {
    res.on('error', () => { /* 客户端断开，忽略 */ })
    req.on('error', () => {})
    const pathname = (req.url || '').split('?')[0]
    const route = req.method === 'GET' ? routes[pathname] : undefined
    if (!route || !fs.existsSync(route.file)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const data = fs.readFileSync(route.file)
    res.writeHead(200, {
      'content-type': route.contentType || 'application/octet-stream',
      'content-length': String(data.length)
    })
    res.end(data)
  })
  server.on('clientError', (err, socket) => {
    try { socket.destroy() } catch { /* 已断开 */ }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({ port, url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) })
    })
  })
}

/**
 * 本地正向代理 mock（测试专用，harness 同口径）：
 * 配合 VT_YTDLP_PROXY=<本地址> 跳过系统代理探测与内置 mihomo 引导；
 * 只允许转发 127.0.0.1 目标，非本机 host / CONNECT 一律 403（硬性不出网）。
 */
function startForwardProxyMock() {
  const server = http.createServer((req, res) => {
    res.on('error', () => {})
    req.on('error', () => {})
    const fail = (code, message) => {
      try {
        res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(message)
      } catch { /* 已断开 */ }
    }
    if ((req.method || '').toUpperCase() === 'CONNECT') {
      fail(403, 'CONNECT is not allowed in media electron checks')
      return
    }
    const match = /^https?:\/\/([^/?#]+)(?:\/[^#]*)?/.exec(req.url || '')
    if (!match) {
      fail(400, 'forward proxy requires absolute-form request target')
      return
    }
    const host = match[1].split(':')[0].toLowerCase()
    if (host !== '127.0.0.1' && host !== 'localhost') {
      fail(403, `non-local host is forbidden in media electron checks: ${host}`)
      return
    }
    const headers = { ...req.headers, host: match[1] }
    delete headers['proxy-connection']
    const upstream = http.get(req.url, { headers }, (up) => {
      const chunks = []
      up.on('data', (chunk) => chunks.push(chunk))
      up.on('end', () => {
        const data = Buffer.concat(chunks)
        if (res.writableEnded || res.destroyed) return
        res.writeHead(up.statusCode || 502, {
          'content-type': up.headers['content-type'] || 'application/octet-stream',
          'content-length': String(data.length)
        })
        res.end(data)
      })
      up.on('error', () => fail(502, 'upstream read error'))
    })
    upstream.on('error', () => fail(502, 'upstream connect error'))
  })
  server.on('clientError', (err, socket) => {
    try { socket.destroy() } catch { /* 已断开 */ }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({ port, url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) })
    })
  })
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
  win.webContents.on('preload-error', (_event, _preloadPath, error) => consoleErrors.push('preload: ' + error))
  win.webContents.on('render-process-gone', (_event, details) => consoleErrors.push('render-gone: ' + details.reason))

  let mock = null
  let proxy = null
  try {
    await waitForLoad(win)
    await sleep(600)

    /* ---------------- 夹具与本地 mock ---------------- */
    const fixDir = path.join(TEMP_ROOT, 'fixtures')
    const mergeDir = path.join(fixDir, 'merge')
    const mergeVideo = makeVideo(mergeDir, 'ep01.mp4', { dur: 3.0 })
    const mergeAudio = makeM4a(mergeDir, 'ep01.m4a', 3.0)
    const mergeOut = path.join(TEMP_ROOT, 'merge_out')

    const splitSrc = makeVideo(path.join(fixDir, 'split'), 'episode.mp4', { dur: 4.0, gop: 30 })
    const splitOut = path.join(TEMP_ROOT, 'split_out')

    const hlsDir = makeHls(path.join(fixDir, 'hlswork'), 2.0)
    const routes = {}
    for (const name of fs.readdirSync(hlsDir)) {
      routes[`/hls/${name}`] = {
        file: path.join(hlsDir, name),
        contentType: name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t'
      }
    }
    const clip = makeVideo(path.join(fixDir, 'direct'), 'clip.mp4', { dur: 2.0 })
    routes['/clip.mp4'] = { file: clip, contentType: 'video/mp4' }
    mock = await startStaticMock(routes)
    proxy = await startForwardProxyMock()
    // download-run 的封闭网络环境（与 python.test.ts 同口径，只影响测试进程 env，
    // 由 python-cli spawn 继承；不改任何生产配置）。
    process.env.VT_PROXY_LOCK = '0'
    process.env.VT_YTDLP_PROXY = proxy.url

    /* ---------------- 渲染层一次性执行全部 IPC 用例 ---------------- */
    const jobId = 'media-ipc-dl-1'
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const expectedMethods = ${JSON.stringify(METHODS)};
      const missing = expectedMethods.filter((name) => typeof window.api?.[name] !== 'function');
      const eventApi = {
        log: typeof window.api?.onLog === 'function',
        progress: typeof window.api?.onProgress === 'function'
      };
      const logs = [];
      const progresses = [];
      let offLog = () => {};
      let offProgress = () => {};
      try {
        offLog = window.api.onLog((payload) => logs.push(payload));
        offProgress = window.api.onProgress((payload) => progresses.push(payload));
      } catch (error) {
        return { missing, eventApi, subscribeError: String(error && error.message || error) };
      }

      const out = { missing, eventApi, subscribeError: null, steps: {}, error: null };
      const record = (name, value) => { out.steps[name] = value; return value; };
      try {
        // 1. merge-run：手动一对（短视频 + m4a）
        const merge = await window.api.mergeRun({
          mode: 'manual',
          pairs: [{ video: ${JSON.stringify(mergeVideo)}, audio: ${JSON.stringify(mergeAudio)}, subtitle: null, subtitleType: null, audioType: 'auto' }],
          outDir: ${JSON.stringify(mergeOut)},
          assMode: 'burn', force: false
        });
        record('merge', {
          ok: merge.ok, status: merge.status, okCount: merge.result ? merge.result.okCount : null,
          output: merge.result && merge.result.items[0] ? merge.result.items[0].output : null
        });

        // 2. split-run：copy 两段
        const split = await window.api.splitRun({
          file: ${JSON.stringify(splitSrc)}, points: '00:00:02', durations: null,
          mode: 'copy', verify: 'quick', out: ${JSON.stringify(splitOut)}
        });
        record('split', {
          ok: split.ok, status: split.status, segments: split.result ? split.result.segments : null,
          outputs: split.result ? split.result.outputs.map((o) => o.path) : []
        });

        // 3. download-probe：本地 HLS mock 成功
        const probe = await window.api.downloadProbe(${JSON.stringify(mock.url + '/hls/master.m3u8')});
        record('probe', {
          ok: probe.ok, title: probe.title || null,
          formats: probe.formats ? probe.formats.length : 0,
          recommendedFormatId: probe.recommendedFormatId || null,
          errorCode: probe.error ? probe.error.code : null
        });

        // 4. download-probe：直链 no-quality 负例
        const probeNoQ = await window.api.downloadProbe(${JSON.stringify(mock.url + '/clip.mp4')});
        record('probeNoQuality', {
          ok: probeNoQ.ok, errorCode: probeNoQ.error ? probeNoQ.error.code : null
        });

        // 5. download-start：直链 mock，终态 resolve（进度事件已在上面的订阅里收集）
        const start = await window.api.downloadStart({
          jobId: ${JSON.stringify(jobId)},
          url: ${JSON.stringify(mock.url + '/clip.mp4')},
          formatId: null, height: null, dir: ${JSON.stringify(path.join(TEMP_ROOT, 'downloads'))},
          withSubs: false
        });
        // 终态事件可能晚于 invoke resolve 一拍，给渲染层事件流留出时间。
        await sleep(800);
        record('download', {
          ok: start.ok, status: start.status, jobId: start.jobId,
          video: start.video || null, dir: start.dir || null, nFiles: start.nFiles,
          errorCode: start.error ? start.error.code : null
        });

        // 6. download-cancel：幂等（未知 jobId → not-running；已终态 → completed）
        const cancelUnknown = await window.api.downloadCancel({ jobId: 'media-ipc-no-such-job', waitMs: 500 });
        const cancelDone = await window.api.downloadCancel({ jobId: ${JSON.stringify(jobId)}, waitMs: 500 });
        record('cancel', {
          unknownOk: cancelUnknown.ok, unknownState: cancelUnknown.state,
          doneOk: cancelDone.ok, doneState: cancelDone.state
        });

        // 7. merge 一成一败 → partial 不当成功
        const partial = await window.api.mergeRun({
          mode: 'manual',
          pairs: [
            { video: ${JSON.stringify(path.join(mergeDir, 'missing.mp4'))}, audio: ${JSON.stringify(mergeAudio)}, subtitle: null, subtitleType: null, audioType: 'auto' },
            { video: ${JSON.stringify(mergeVideo)}, audio: ${JSON.stringify(mergeAudio)}, subtitle: null, subtitleType: null, audioType: 'auto' }
          ],
          outDir: ${JSON.stringify(path.join(TEMP_ROOT, 'merge_partial'))},
          assMode: 'burn', force: false
        });
        record('partial', {
          ok: partial.ok, status: partial.status,
          code: partial.error ? partial.error.code : null,
          partialOutput: partial.error ? partial.error.partialOutput === true : false,
          okCount: partial.result ? partial.result.okCount : null,
          failCount: partial.result ? partial.result.failCount : null
        });
      } catch (error) {
        out.error = String(error && error.stack ? error.stack : error);
      }
      try { offLog(); } catch {}
      try { offProgress(); } catch {}
      out.dlLogs = logs.filter((p) => p.scope === 'download').map((p) => p.text);
      out.dlProgress = progresses.filter((p) => p.scope === 'download').map((p) => p.label);
      out.jobProgress = progresses.filter((p) => p.scope === 'download' && String(p.label || '').startsWith('[${jobId}] '));
      out.apiKeyCount = Object.keys(window.api || {}).length;
      return out;
    })()`)

    /* ---------------- 主进程侧断言 ---------------- */
    const problems = []
    const steps = result.steps || {}
    if (result.subscribeError) problems.push('事件订阅失败：' + result.subscribeError)
    if (result.error) problems.push('渲染层用例异常：' + result.error)
    if (result.missing && result.missing.length) problems.push('preload 缺方法：' + result.missing.join(', '))
    if (!result.eventApi || !result.eventApi.log || !result.eventApi.progress) {
      problems.push('preload 事件订阅缺失：' + JSON.stringify(result.eventApi))
    }

    const merge = steps.merge || {}
    if (!merge.ok || merge.status !== 'ok') problems.push('mergeRun 未成功：' + JSON.stringify(merge))
    if (merge.okCount !== 1) problems.push('merge okCount=' + merge.okCount)
    if (!merge.output || !fs.existsSync(merge.output)) problems.push('merge 产物不存在：' + merge.output)

    const split = steps.split || {}
    if (!split.ok || split.status !== 'ok') problems.push('splitRun 未成功：' + JSON.stringify(split))
    if (split.segments !== 2) problems.push('split segments=' + split.segments + '，期望 2')
    for (const segPath of split.outputs || []) {
      if (!fs.existsSync(segPath)) problems.push('切片产物不存在：' + segPath)
    }

    const probe = steps.probe || {}
    if (!probe.ok) problems.push('downloadProbe(HLS) 未成功：' + JSON.stringify(probe))
    if (probe.ok && !(probe.formats >= 1)) problems.push('HLS probe 无画质档')
    if (probe.ok && !probe.recommendedFormatId) problems.push('HLS probe 缺 recommendedFormatId')
    const probeNoQ = steps.probeNoQuality || {}
    if (probeNoQ.ok !== false || probeNoQ.errorCode !== 'no-quality') {
      problems.push('直链 probe 应为 no-quality 负例：' + JSON.stringify(probeNoQ))
    }

    const dl = steps.download || {}
    if (!dl.ok || dl.status !== 'ok') problems.push('downloadStart 未成功：' + JSON.stringify(dl))
    if (dl.ok && (!dl.video || !fs.existsSync(dl.video))) problems.push('下载成品不存在：' + dl.video)
    if (dl.ok && !(dl.nFiles >= 1)) problems.push('nFiles=' + dl.nFiles)
    if (dl.jobId !== jobId) problems.push('download jobId 回显不符：' + dl.jobId)

    const dlProgress = result.jobProgress || []
    if (!dlProgress.length) {
      problems.push('渲染层未收到 [jobId] 前缀的 download progress 事件（收到 ' +
        (result.dlProgress || []).length + ' 条 download progress）')
    }
    if (!(result.dlLogs || []).length) problems.push('渲染层未收到 scope=download 的 log 事件')

    const cancel = steps.cancel || {}
    if (cancel.unknownOk !== true || cancel.unknownState !== 'not-running') {
      problems.push('downloadCancel 未知任务应为 not-running：' + JSON.stringify(cancel))
    }
    if (cancel.doneOk !== true || cancel.doneState !== 'completed') {
      problems.push('downloadCancel 已终态任务应幂等返回 completed：' + JSON.stringify(cancel))
    }

    const partial = steps.partial || {}
    if (partial.ok !== false || partial.status !== 'partial') {
      problems.push('一成一败 merge 必须是 partial 且不当成功：' + JSON.stringify(partial))
    } else {
      if (partial.code !== 'partial') problems.push('partial error.code=' + partial.code)
      if (partial.partialOutput !== true) problems.push('partial 缺 partialOutput 标记')
      if (partial.okCount !== 1 || partial.failCount !== 1) {
        problems.push('partial okCount/failCount=' + partial.okCount + '/' + partial.failCount)
      }
    }

    if (consoleErrors.length) problems.push('渲染层有 console.error')

    const summary = JSON.stringify({
      apiKeyCount: result.apiKeyCount,
      methods: (result.missing || []).length === 0 ? METHODS.length : METHODS.length - result.missing.length,
      mediaEntry: 'default(未注入 VT_MEDIA_SERVICE_ENTRY)',
      probeFormats: probe.formats || 0,
      mergeOk: merge.ok === true,
      splitSegments: split.segments || 0,
      downloadOk: dl.ok === true,
      downloadNFiles: dl.nFiles || 0,
      downloadProgressEvents: dlProgress.length,
      downloadLogEvents: (result.dlLogs || []).length,
      lastDownloadLogs: (result.dlLogs || []).slice(-10),
      dlJobLogs: (result.dlLogs || []).filter((t) => t.indexOf('[media-ipc-dl-1]') >= 0 || t.indexOf('[失败]') >= 0 || t.indexOf('[下载]') >= 0),
      cancelNotRunning: cancel.unknownState || null,
      cancelCompleted: cancel.doneState || null,
      partialNotSuccess: partial.ok === false && partial.status === 'partial',
      consoleErrors: consoleErrors.length
    }, null, 2)
    finish(problems.length ? 1 : 0, summary + (problems.length ? '\n问题：\n - ' + problems.join('\n - ') : ''))
  } catch (error) {
    finish(2, '媒体 Electron IPC 检查异常：' + (error && error.stack ? error.stack : error))
  } finally {
    try { if (mock) await mock.close() } catch { /* 忽略 */ }
    try { if (proxy) await proxy.close() } catch { /* 忽略 */ }
  }
})

app.on('window-all-closed', () => app.quit())

