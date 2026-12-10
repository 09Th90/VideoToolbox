// @version 4.22.5

/**
 * 字幕服务测试共用夹具：真实 Python 路径解析、stdin 信封调用、直接引擎调用、
 * 本地 HTTP mock、短媒体生成与 SRT 结构断言工具。
 *
 * 不修改生产 Python，不写死供应商地址；所有 mock 只监听 127.0.0.1。
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const TS_ROOT = path.resolve(HERE, '..', '..', '..')
export const PYTHON_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(TS_ROOT, 'engine')).trim()
export const PYTHON_EXE = (process.env.VT_PYTHON_EXE || path.join(PYTHON_ROOT, 'tools', 'python', 'python.exe')).trim()
export const SERVICE_ENTRY = (
  process.env.VT_SUBTITLE_SERVICE_ENTRY || path.join(PYTHON_ROOT, 'src', 'features', '_subtitle_cli.py')
).trim()
export const AGENT_CLI = path.join(PYTHON_ROOT, 'src', 'agent_cli.py')
const kbCandidates = [
  process.env.VT_CALIB_KB,
  path.join(TS_ROOT, 'subtitle_learned_kb.json'),
  path.join(PYTHON_ROOT, 'subtitle_learned_kb.json')
].filter(Boolean)
export const REAL_KB = kbCandidates.find((candidate) => fs.existsSync(candidate)) ?? kbCandidates[kbCandidates.length - 1]
export const FFMPEG = path.join(PYTHON_ROOT, 'tools', 'ffmpeg.exe')
export const FFPROBE = path.join(PYTHON_ROOT, 'tools', 'ffprobe.exe')

export function verifyPython() {
  for (const file of [PYTHON_EXE, SERVICE_ENTRY, AGENT_CLI]) {
    if (!fs.existsSync(file)) throw new Error(`缺少 Python 依赖：${file}`)
  }
}

export function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

/**
 * 字幕测试的隔离数据根（模块级单例，整个测试进程共用一个临时目录）。
 *
 * 必须隔离的原因：Python 服务以 PYTHON_ROOT 为 cwd 启动，真实用户学习库
 * 在 `<数据根>/subtitle_learned_kb.json`；若不给 VT_DATA_ROOT，服务会读到
 * 真实库，kb-sync / 学习书签会改写它（历史上已发生两次，仅有 .bak 兜底）。
 * 测试配置写进 `<HARNESS_DATA_ROOT>/data/ai_config.json`，与生产数据根彻底分开。
 */
export const HARNESS_DATA_ROOT = tempDir('vt-harness-data-')
export const HARNESS_SYNC_DIR = path.join(HARNESS_DATA_ROOT, 'data', 'calib_sync')
export const HARNESS_SYNC_ROOT = path.join(HARNESS_DATA_ROOT, 'data', 'calib_sync_remote')
export const HARNESS_SYNC_KB = path.join(HARNESS_DATA_ROOT, 'subtitle_learned_kb.json')
export const HARNESS_SHIM_DIR = path.join(HARNESS_DATA_ROOT, 'py-shim')
fs.mkdirSync(HARNESS_SHIM_DIR, { recursive: true })
fs.writeFileSync(
  path.join(HARNESS_SHIM_DIR, 'sitecustomize.py'),
  [
    'import os',
    '_kb = (os.environ.get("VT_TEST_KB_PATH") or "").strip()',
    '_root = (os.environ.get("VT_TEST_DATA_ROOT") or "").strip()',
    '_real = (os.environ.get("VT_TEST_REAL_KB") or "").strip()',
    'if _kb:',
    '    try:',
    '        import calib_core.learn as _l',
    '        import calib_core.sync as _s',
    '        _l.LEARNED_KB_DEFAULT = _kb',
    '        _s.CALIB_KB_PATH = _kb',
    '        if _root:',
    '            _s.APP_DIR = _root',
    '        _root_abs = os.path.abspath(_root) + os.sep if _root else ""',
    '        _real_abs = os.path.abspath(_real) if _real else ""',
    '        def _map(p):',
    '            try:',
    '                ap = os.path.abspath(p)',
    '            except Exception:',
    '                return p',
    '            if _real_abs and ap.lower() == _real_abs.lower():',
    '                return _kb',
    '            if os.path.basename(ap).lower() == "subtitle_learned_kb.json" and _root_abs and not ap.startswith(_root_abs):',
    '                return _kb',
    '            return p',
    '        _orig_save = _l._save_learned_kb',
    '        def _save(kb, p):',
    '            return _orig_save(kb, _map(p))',
    '        _l._save_learned_kb = _save',
    '        _s._save_learned_kb = _save',
    '        _orig_bak = _s._learned_kb_backup',
    '        def _bak(p, *a, **kw):',
    '            return _orig_bak(_map(p), *a, **kw)',
    '        _s._learned_kb_backup = _bak',
    '    except Exception:',
    '        pass',
    ''
  ].join('\n'),
  'utf8'
)
export const HARNESS_PYTHONPATH = [
  path.join(PYTHON_ROOT, 'src'),
  HARNESS_SHIM_DIR,
  process.env.PYTHONPATH || ''
].filter(Boolean).join(path.delimiter)

// 进程级兜底：有些测试走 IPC 适配器（python-cli 直接继承 process.env），
// 不经过 runSubtitleService/runDirectCalibrate 的显式 env。这里在 harness
// 加载时就把测试进程钉到临时数据根并禁止两种同步，避免任何子进程读到真实库。
// VT_SYNC_DIR / VT_SYNC_ROOT / VT_SYNC_KB 也要指到临时目录：calib_core 的
// _sync_inject_all / _sync_apply_learned_batch 会无条件回写学习库，
// 只有把同步状态目录与目标 KB 全部换掉才能挡住。
// sitecustomize 再把 calib_core.sync.CALIB_KB_PATH / learn.LEARNED_KB_DEFAULT
// 钉到临时 KB，覆盖 GitHub 整文件通道这类不走 VT_SYNC_KB 的路径。
process.env.VT_DATA_ROOT = HARNESS_DATA_ROOT
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = HARNESS_SYNC_DIR
process.env.VT_SYNC_ROOT = HARNESS_SYNC_ROOT
process.env.VT_SYNC_KB = HARNESS_SYNC_KB
process.env.VT_TEST_KB_PATH = HARNESS_SYNC_KB
process.env.VT_TEST_DATA_ROOT = HARNESS_DATA_ROOT
process.env.VT_TEST_REAL_KB = REAL_KB
process.env.PYTHONPATH = HARNESS_PYTHONPATH

export function readText(file) {
  return fs.readFileSync(file, 'utf8')
}

export function readBytes(file) {
  return fs.readFileSync(file)
}

export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  return file
}

export function uniqueRequestId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
}

/** 调用真实 subtitle-service；请求只经 stdin。 */
export function runSubtitleService(request, options = {}) {
  verifyPython()
  const {
    dataRoot = HARNESS_DATA_ROOT,
    timeoutMs = 180000,
    env = {},
    extraEnv = {},
    entry = SERVICE_ENTRY,
    exe = PYTHON_EXE
  } = options
  const isolatedRoot = dataRoot || HARNESS_DATA_ROOT
  const childEnv = {
    ...process.env,
    VT_PYTHON_ROOT: PYTHON_ROOT,
    VT_SUBTITLE_SERVICE_ENTRY: SERVICE_ENTRY,
    VT_ASR_DIRECT: '1',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    ...env,
    ...extraEnv,
    // 最后钉死隔离口径：测试期间禁止 kb-sync，且数据根只能是临时目录。
    // 放在 extraEnv 之后，任何调用方都不能把测试重新指回真实用户库。
    VT_DATA_ROOT: isolatedRoot,
    VT_NO_SYNC: '1',
    VT_NO_CALIB_SYNC: '1',
    VT_SYNC_DIR: HARNESS_SYNC_DIR,
    VT_SYNC_ROOT: HARNESS_SYNC_ROOT,
    VT_SYNC_KB: HARNESS_SYNC_KB,
    VT_TEST_KB_PATH: HARNESS_SYNC_KB,
    VT_TEST_DATA_ROOT: HARNESS_DATA_ROOT,
    VT_TEST_REAL_KB: REAL_KB,
    PYTHONPATH: HARNESS_PYTHONPATH
  }

  return new Promise((resolve, reject) => {
    const child = spawn(exe, [entry], {
      cwd: PYTHON_ROOT,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv
    })
    let stdout = ''
    let stderr = ''
    let finished = false
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } else {
        child.kill('SIGKILL')
      }
      reject(new Error(`subtitle-service 超时（${timeoutMs}ms）`))
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      let envelope = null
      try {
        envelope = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
      } catch {
        /* 调用方会看到 raw stdout */
      }
      resolve({ code, stdout, stderr, envelope })
    })
    child.stdin.end(JSON.stringify(request))
  })
}

/** 直接调用 Python 引擎 CLI（不是 TS 适配器，也不是旧 TS 引擎）。 */
export function runDirectCalibrate({
  src,
  out,
  report,
  mode = 'bi',
  fixEn = false,
  dataRoot = HARNESS_DATA_ROOT,
  timeoutMs = 180000
}) {
  verifyPython()
  const isolatedRoot = dataRoot || HARNESS_DATA_ROOT
  const syncDir = path.join(isolatedRoot, 'data', 'calib_sync')
  const syncRoot = path.join(isolatedRoot, 'data', 'calib_sync_remote')
  const syncKb = path.join(isolatedRoot, 'subtitle_learned_kb.json')
  const args = ['calibrate', src, '--out', out, '--report', report]
  if (mode) args.push('--mode', mode)
  if (fixEn) args.push('--fix-en')
  // 显式 --kb：不让 agent_cli 按 cwd 自动加载真实用户学习库；
  // 临时根没有库时就是“无学习规则”基线，与服务侧 _learned_kb 同口径。
  args.push('--kb', syncKb)
  const result = spawnSync(PYTHON_EXE, [AGENT_CLI, ...args], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      VT_DATA_ROOT: isolatedRoot,
      VT_NO_SYNC: '1',
      VT_NO_CALIB_SYNC: '1',
      VT_SYNC_DIR: syncDir,
      VT_SYNC_ROOT: syncRoot,
      VT_SYNC_KB: syncKb,
      VT_TEST_KB_PATH: syncKb,
      VT_TEST_DATA_ROOT: isolatedRoot,
      VT_TEST_REAL_KB: REAL_KB,
      PYTHONPATH: HARNESS_PYTHONPATH
    }
  })
  if (result.error) throw result.error
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' }
}

function eolOf(text) {
  const crlf = (text.match(/\r\n/g) || []).length
  const lf = (text.match(/(?<!\r)\n/g) || []).length
  if (crlf && !lf) return 'crlf'
  if (lf && !crlf) return 'lf'
  if (!crlf && !lf) return 'none'
  return 'mixed'
}

/** 解析 SRT 的骨架：BOM / 换行 / cue 序号 / 时间轴。 */
export function srtStructure(text) {
  const bom = text.startsWith('\uFEFF')
  const body = bom ? text.slice(1) : text
  const cues = []
  const blocks = body.replace(/\r\n?/g, '\n').split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n')
    const noLine = lines[0] || ''
    const timeLine = lines[1] || ''
    if (!/^\d+$/.test(noLine.trim()) || !timeLine.includes('-->')) continue
    const textLines = lines.slice(2)
    while (textLines.length && textLines[textLines.length - 1].trim() === '') textLines.pop()
    cues.push({ no: Number(noLine.trim()), time: timeLine.trim(), text: textLines.join('\n') })
  }
  return { bom, eol: eolOf(body), cueCount: cues.length, cues }
}

/** 逐 cue 对比序号与时间轴（忽略文字）。 */
export function assertTimelineUnchanged(beforeText, afterText) {
  const before = srtStructure(beforeText)
    const after = srtStructure(afterText)
  if (before.bom !== after.bom) throw new Error(`BOM 漂移：${before.bom} -> ${after.bom}`)
  if (before.eol !== after.eol) throw new Error(`换行漂移：${before.eol} -> ${after.eol}`)
  if (before.cueCount !== after.cueCount) throw new Error(`cue 数漂移：${before.cueCount} -> ${after.cueCount}`)
  for (let i = 0; i < before.cues.length; i += 1) {
    if (before.cues[i].no !== after.cues[i].no) throw new Error(`序号漂移 @${i}: ${before.cues[i].no} -> ${after.cues[i].no}`)
    if (before.cues[i].time !== after.cues[i].time) throw new Error(`时间轴漂移 @${i}: ${before.cues[i].time} -> ${after.cues[i].time}`)
  }
}

/** 本地 HTTP mock：只监听 127.0.0.1，记录每次请求。 */
export async function startHttpMock(handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const record = {
        method: req.method || '',
        url: req.url || '',
        headers: req.headers,
        body,
        text: body.toString('utf8')
      }
      requests.push(record)
      try {
        const reply = handler(record)
        const status = reply?.status || 200
        const headers = { 'content-type': 'application/json; charset=utf-8', ...(reply?.headers || {}) }
        res.writeHead(status, headers)
        res.end(typeof reply?.body === 'string' || Buffer.isBuffer(reply?.body)
          ? reply.body
          : JSON.stringify(reply?.json ?? {}))
      } catch (error) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(String(error?.stack || error))
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

/** 生成 1 秒短媒体，供 compose / ASR 使用。 */
export function makeShortMedia(file, { seconds = 1, size = '320x180', frequency = 440 } = {}) {
  if (!fs.existsSync(FFMPEG)) throw new Error(`缺少 ffmpeg：${FFMPEG}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const result = spawnSync(FFMPEG, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=${size}:d=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${seconds}`,
    '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    file
  ], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
  if (result.status !== 0) throw new Error(`ffmpeg 生成短媒体失败：${(result.stderr || '').slice(-400)}`)
  return file
}

export function probeMedia(file) {
  const result = spawnSync(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000
  })
  if (result.status !== 0) throw new Error(`ffprobe 失败：${(result.stderr || '').slice(-400)}`)
  return JSON.parse(result.stdout || '{}')
}

/** 在临时数据根写 ai_config.json（ASR Service / AI fake 前置）。 */
export function writeAiConfig(dataRoot, overrides = {}) {
  const dataDir = path.join(dataRoot, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const config = {
    enabled: true,
    base_url: 'http://127.0.0.1:9/v1',
    api_key: 'sk-test-fake',
    model: 'fake-chat',
    asr_mode: 'service',
    asr_base_url: 'http://127.0.0.1:9/v1',
    asr_api_key: 'sk-test-fake',
    asr_model: 'whisper-1',
    asr_protocol: 'openai',
    asr_prompt: '',
    ...overrides
  }
  const file = path.join(dataDir, 'ai_config.json')
  fs.writeFileSync(file, JSON.stringify(config, null, 2), 'utf8')
  return file
}

export function listResidualTempFiles(root) {
  const found = []
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (/^\.vt_(calib|calib_ai|translate|transcribe|compose)_/.test(entry.name)) found.push(full)
        else if (/^\.tmpaudio/.test(entry.name)) found.push(full)
        else walk(full)
      } else if (/^(?:.*\.)?tmpaudio\.(m4a|wav|mp3)$/.test(entry.name) || /\.tmpaudio\./.test(entry.name)) {
        found.push(full)
      }
    }
  }
  walk(root)
  return found
}
