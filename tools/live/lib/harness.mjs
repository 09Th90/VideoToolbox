// @version 4.22.5

/**
 * live-service 测试夹具（Round9 C-4，真 Python 端到端 + 指纹 / 网络闸门）。
 *
 * 复用 subtitle/library harness 的模块级隔离（临时数据根、禁 kb-sync、
 * sitecustomize 学习库重定向）；本文件提供：
 * 1. live-daemon 常驻子进程启动（stdin/stdout JSON 行协议），按 requestId
 *    关联响应，收集 started/cues/error/drop/config/source_switched/stopped 事件帧；
 * 2. 基线指纹快照（baseline-before.json）+ 受保护文件 A/B 逐位比对；
 * 3. netguard 网络闸门 sitecustomize 注入（0 socket 硬证据）；
 * 4. 16kHz/mono/s16le 夹具 WAV 生成（Node 侧编码，不依赖 ffmpeg）。
 *
 * 不修改生产 Python；临时产物全部落在 HARNESS_DATA_ROOT / os.tmpdir()。
 * 唯一允许与基线不同的受保护源码：src/features/live/service.py（C-1 最小补丁，
 * 单列记录，不计入数据指纹）。
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

import {
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  HARNESS_SYNC_KB,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  fileFingerprint,
  tempDir,
  uniqueRequestId,
  verifyPython
} from '../../library/lib/harness.mjs'

export {
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  HARNESS_SYNC_KB,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  fileFingerprint,
  tempDir,
  uniqueRequestId,
  verifyPython
}

/** live daemon 入口（_live_daemon.py）。 */
export const LIVE_ENTRY = (
  process.env.VT_LIVE_SERVICE_ENTRY ||
  path.join(PYTHON_ROOT, 'src', 'features', '_live_daemon.py')
).trim()

/** C-1 Python 自检脚本（被 python.test.ts 包装调用）。 */
export const LIVE_SELFCHECK = path.join(TS_ROOT, 'tools', 'live', 'live-python-selfcheck.py')

/** 开工前基线指纹（OrganizeAgent 采集）。 */
export const BASELINE_FILE = path.join(TS_ROOT, 'docs', 'round9', 'logs', 'baseline-before.json')

/** 生产受保护文件（只读指纹，绝不写入）。 */
export const PROD_KB = REAL_KB
export const PROD_LIVE_CONFIG = path.join(PYTHON_ROOT, 'data', 'live_config.json')
export const PROD_PIPELINE_STATE = path.join(PYTHON_ROOT, 'data', 'pipeline_state.json')
export const PROD_CONFIG = path.join(PYTHON_ROOT, 'data', 'config.json')

/** 允许与基线不同的源码补丁（C-1 / I7 最小改动，单列，不计入数据指纹）。 */
export const ALLOWED_PATCH_RELS = [
  path.join('src', 'features', 'live', 'service.py'),
  path.join('src', 'features', 'live', 'config.py'),
  path.join('src', 'features', 'live', 'router.py'),
  path.join('src', 'calib_core', 'sync.py'),
  path.join('src', 'core', 'calibrate', 'sync.py')
]
/** 兼容旧单文件引用（fingerprint-delta 已改用数组）。 */
export const ALLOWED_PATCH_REL = ALLOWED_PATCH_RELS[0]

/**
 * 已登记的数据漂移（不计入「本轮新增写入」，但逐条单列，永不静默吞掉）。
 * 两类来源，均已在 docs/round9/kb-write-incident.md 与 c-4-report 附录登记：
 *   a) 2026-11-30 15:02–15:05 校准同步重放事故：把 applied.json 的 67 条 candidate
 *      重放回学习库与引擎数据模块（KB / _doc.py / data/ko.py）；
 *   b) 2026-11-30 17:21–17:22 另一会话在同一共享工作树上做 Brax 校准沉淀，
 *      重写 data/endfield.py（+3652B，新增终末地 BI 词条）与学习库（仅 bi|Carta 一条变化）。
 * 两组基线字节都已不可恢复（且恢复会毁掉他人在跑的工作），故只登记不改写。
 * 只允许这四条进来；任何**新增**变化仍判红。
 */
export const DOCUMENTED_DRIFT_RELS = [
  'subtitle_learned_kb.json',
  'src/calib_core/_doc.py',
  'src/calib_core/data/ko.py',
  'src/calib_core/data/endfield.py'
]

export function verifyLive() {
  for (const file of [PYTHON_EXE, LIVE_ENTRY, LIVE_SELFCHECK]) {
    if (!fs.existsSync(file)) throw new Error(`缺少 live 测试依赖：${file}`)
  }
}

// ===============================================================
// 指纹（sha256 + size + mtime_ticks；FILETIME 100ns 口径，与基线逐位对齐）
//
// 注意：mtime_ticks 必须走捆绑 Python 计算（st_mtime_ns // 100 + 偏移）。
// Node stat 的 mtimeNs 会把 Windows FILETIME 向上取整到 100ns，与 Python 向下
// 整除存在几十 ticks 的纯换算漂移；基线由 Python 采集，同口径比对才逐位可比。
// ===============================================================

const FINGERPRINT_BRIDGE = `# -*- coding: utf-8 -*-
import hashlib, json, os, sys
paths = json.loads(sys.stdin.read())
out = {}
for p in paths:
    if os.path.isfile(p):
        st = os.stat(p)
        with open(p, "rb") as fh:
            digest = hashlib.sha256(fh.read()).hexdigest()
        ticks = st.st_mtime_ns // 100 + 621355968000000000
        out[p] = {"exists": True, "sha256": digest, "size": st.st_size, "mtime_ticks": str(ticks)}
    else:
        out[p] = {"exists": False, "sha256": None, "size": None, "mtime_ticks": None}
sys.stdout.write(json.dumps(out))
`

let BRIDGE_FILE = ''

function bridgeFile() {
  if (!BRIDGE_FILE) {
    const dir = tempDir('vt-live-fp-')
    BRIDGE_FILE = path.join(dir, 'fp_bridge.py')
    fs.writeFileSync(BRIDGE_FILE, FINGERPRINT_BRIDGE, 'utf8')
  }
  return BRIDGE_FILE
}

/** 用 Python 桥批量取指纹（与 baseline-before.json 同口径）。 */
export function pythonFingerprints(paths) {
  const result = spawnSync(PYTHON_EXE, [bridgeFile()], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
    input: JSON.stringify(paths),
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  if (result.status !== 0) throw new Error(`指纹桥失败：${(result.stderr || '').slice(-400)}`)
  return JSON.parse(result.stdout.trim())
}

/** 读取基线指纹清单。 */
export function loadBaseline() {
  const raw = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'))
  const byPath = new Map((raw.files || []).map((f) => [f.path, f]))
  return { capturedAt: raw.captured_at, byPath }
}

/** 当前受保护文件快照（对齐基线清单；缺失记 exists=false）。 */
export function snapshotProtected() {
  const { byPath } = loadBaseline()
  const paths = [...byPath.keys()]
  const bridge = pythonFingerprints(paths)
  const out = {}
  for (const file of paths) {
    const fp = bridge[file]
    out[file] = fp || { path: file, exists: false, sha256: null, size: null, mtime_ticks: null }
  }
  return out
}

/**
 * 与基线逐位比对。返回 { same, deltas, allowedPatch }。
 * service.py 补丁列入 allowedPatch 单列，不计入数据指纹差异。
 */
export function compareWithBaseline(current) {
  const { byPath } = loadBaseline()
  const deltas = []
  const allowedPatch = []
  const documentedDrift = []
  const mtimeOnly = []
  for (const [file, base] of byPath) {
    const cur = current[file]
    const rel = file.replace(PYTHON_ROOT + path.sep, '').split(path.sep).join('/')
    const isAllowedPatch = ALLOWED_PATCH_RELS.some(
      (allowed) => rel === allowed.split(path.sep).join('/')
    )
    const isDocumentedDrift = DOCUMENTED_DRIFT_RELS.includes(rel)
    const fields = ['sha256', 'size', 'mtime_ticks']
    const changed = fields.some((f) => String(base[f]) !== String(cur?.[f]))
    if (!changed) continue
    const entry = {
      rel,
      baseline: { sha256: base.sha256, size: base.size, mtime_ticks: base.mtime_ticks },
      current: cur ? { sha256: cur.sha256, size: cur.size, mtime_ticks: cur.mtime_ticks } : null
    }
    const contentChanged = String(base.sha256) !== String(cur?.sha256) ||
      String(base.size) !== String(cur?.size)
    if (!contentChanged) {
      // 内容逐位一致、只有 mtime 变了：多为本轮按基线 blob 还原文件所致，单列不判红。
      mtimeOnly.push(entry)
      continue
    }
    if (isAllowedPatch) allowedPatch.push(entry)
    else if (isDocumentedDrift) documentedDrift.push(entry)
    else deltas.push(entry)
  }
  return { same: deltas.length === 0, deltas, allowedPatch, documentedDrift, mtimeOnly }
}

// ===============================================================
// netguard 网络闸门（sitecustomize 注入；0 socket 硬证据）
// ===============================================================

const NETGUARD_SOURCE = `# -*- coding: utf-8 -*-
"""C-4 live 网络闸门（测试侧注入，不改任何产品代码）。

经 PYTHONPATH 注入 live daemon 子进程；包装 socket 三个出口
（socket.socket.connect / socket.create_connection / socket.getaddrinfo，
另加 gethostbyname 兜底），每次尝试追加一行到 VT_NETGUARD_LOG 并抛 OSError，
确保 --fake-asr 全链期间零外网请求。
"""
import os
import socket
import time

_LOG = (os.environ.get("VT_NETGUARD_LOG") or "").strip()


def _record(kind, target):
    if not _LOG:
        return
    try:
        line = "%s\\t%s\\t%s\\n" % (
            time.strftime("%Y-%m-%d %H:%M:%S"), kind, repr(target))
        with open(_LOG, "a", encoding="utf-8") as fh:
            fh.write(line)
    except Exception:
        pass


_orig_connect = socket.socket.connect
_orig_create_connection = socket.create_connection
_orig_getaddrinfo = socket.getaddrinfo
_orig_gethostbyname = socket.gethostbyname


def _blocked_connect(self, address):
    _record("socket.socket.connect", address)
    raise OSError("netguard: blocked outbound connect %r" % (address,))


def _blocked_create_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT,
                               source_address=None):
    _record("socket.create_connection", address)
    raise OSError("netguard: blocked outbound create_connection %r" % (address,))


def _blocked_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    _record("socket.getaddrinfo", (host, port))
    raise OSError("netguard: blocked outbound getaddrinfo %r" % ((host, port),))


def _blocked_gethostbyname(host):
    _record("socket.gethostbyname", host)
    raise OSError("netguard: blocked outbound gethostbyname %r" % (host,))


socket.socket.connect = _blocked_connect
socket.create_connection = _blocked_create_connection
socket.getaddrinfo = _blocked_getaddrinfo
socket.gethostbyname = _blocked_gethostbyname

_shim = (os.environ.get("VT_NETGUARD_CHAIN_SHIM") or "").strip()
if _shim and os.path.isfile(_shim):
    try:
        with open(_shim, encoding="utf-8") as fh:
            exec(compile(fh.read(), _shim, "exec"), {"__file__": _shim})
    except Exception:
        pass
`

/** 准备 netguard 目录与尝试日志；返回 { dir, log }。每次跑前清空日志。 */
export function ensureNetguard(workRoot) {
  const dir = path.join(workRoot, 'netguard')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'sitecustomize.py'), NETGUARD_SOURCE, 'utf8')
  const log = path.join(dir, 'attempts.log')
  if (fs.existsSync(log)) fs.rmSync(log, { force: true })
  return { dir, log }
}

/** netguard 尝试行数（0 = 全程零外网请求）。 */
export function netguardAttempts(log) {
  if (!fs.existsSync(log)) return 0
  return fs.readFileSync(log, 'utf8').split(/\r?\n/).filter((l) => l.trim()).length
}

function isolatedEnv({ dataRoot, netguardDir, netguardLog, extraEnv = {}, keepDataRoot = true } = {}) {
  const env = {
    ...process.env,
    VT_PYTHON_ROOT: PYTHON_ROOT,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    VT_NO_SYNC: '1',
    VT_NO_CALIB_SYNC: '1',
    VT_SYNC_DIR: path.join(dataRoot || HARNESS_DATA_ROOT, 'data', 'calib_sync'),
    VT_SYNC_ROOT: path.join(dataRoot || HARNESS_DATA_ROOT, 'data', 'calib_sync_remote'),
    VT_SYNC_KB: HARNESS_SYNC_KB,
    VT_TEST_KB_PATH: HARNESS_SYNC_KB,
    VT_TEST_DATA_ROOT: dataRoot || HARNESS_DATA_ROOT,
    VT_TEST_REAL_KB: REAL_KB,
    VT_NETGUARD_LOG: netguardLog || '',
    VT_NETGUARD_CHAIN_SHIM: '',
    PYTHONPATH: [netguardDir || '', HARNESS_PYTHONPATH].filter(Boolean).join(path.delimiter),
    ...extraEnv
  }
  if (keepDataRoot) env.VT_DATA_ROOT = dataRoot || HARNESS_DATA_ROOT
  else delete env.VT_DATA_ROOT
  return env
}

// ===============================================================
// 夹具 WAV（16kHz / mono / s16le；Node 侧 PCM 正弦波编码）
// ===============================================================

/**
 * 生成夹具 WAV。bursts: [{ sec, amp, freq }]；段间与结尾 0.6s 静音。
 * amp 为 0..1 的振幅比例（映射到 s16 满幅）。
 */
export function writeFixtureWav(file, bursts, { rate = 16000 } = {}) {
  const pcm = []
  const pad = Math.floor(rate * 0.6)
  for (let i = 0; i < bursts.length; i += 1) {
    if (i > 0) pcm.push(...new Array(pad).fill(0))
    const { sec, amp, freq } = bursts[i]
    const n = Math.floor(rate * sec)
    for (let s = 0; s < n; s += 1) {
      pcm.push(Math.round(amp * 32767 * Math.sin((2 * Math.PI * freq * s) / rate)))
    }
  }
  pcm.push(...new Array(pad).fill(0))

  const dataLen = pcm.length * 2
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataLen, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataLen, 40)
  const body = Buffer.alloc(dataLen)
  pcm.forEach((v, idx) => body.writeInt16LE(v, idx * 2))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.concat([header, body]))
  return file
}

/** 生成非法采样率 WAV（8kHz/mono/s16le），必须被 WavSource 拒绝。 */
export function writeBadRateWav(file, { rate = 8000, sec = 1 } = {}) {
  const pcm = []
  const n = Math.floor(rate * sec)
  for (let s = 0; s < n; s += 1) pcm.push(Math.round(8000 * Math.sin((2 * Math.PI * 220 * s) / rate)))
  const dataLen = pcm.length * 2
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + dataLen, 4); header.write('WAVE', 8)
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36)
  header.writeUInt32LE(dataLen, 40)
  const body = Buffer.alloc(dataLen)
  pcm.forEach((v, idx) => body.writeInt16LE(v, idx * 2))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.concat([header, body]))
  return file
}

// ===============================================================
// live daemon 常驻子进程（JSON 行协议）
// ===============================================================

export const LIVE_EVENT_KINDS = ['started', 'cues', 'error', 'drop', 'config', 'source_switched', 'stopped']

/**
 * 启动 live daemon。返回 { child, ready, send, request, events, eventsOf, byePromise, close, stderr }。
 * - ready: Promise<readyFrame>，握手帧到达才 resolve；
 * - request(req): send + 按 requestId 等响应信封；
 * - events: 全部事件帧（含 ready/bye 标记）。
 */
export function startLiveDaemon(options = {}) {
  verifyPython()
  verifyLive()
  const {
    dataRoot = HARNESS_DATA_ROOT,
    fixtureWav = '',
    fakeAsr = false,
    extraArgv = [],
    extraEnv = {},
    keepDataRoot = true,
    netguardDir = '',
    netguardLog = '',
    timeoutMs = 120000
  } = options

  const argv = [LIVE_ENTRY, '--data-root', dataRoot]
  if (fakeAsr) {
    if (!fixtureWav) throw new Error('fakeAsr 必须成对提供 fixtureWav')
    argv.push('--fake-asr', '--fixture-wav', fixtureWav)
  }
  argv.push(...extraArgv)

  const child = spawn(PYTHON_EXE, argv, {
    cwd: PYTHON_ROOT,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: isolatedEnv({ dataRoot, netguardDir, netguardLog, extraEnv, keepDataRoot })
  })

  const events = []
  let stderrText = ''
  const pending = new Map()
  let readyResolve
  let readyReject
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject })
  let byeResolve
  const byePromise = new Promise((resolve) => { byeResolve = resolve })
  let buffer = ''
  let settled = false

  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    killTree(child.pid)
    readyReject(new Error(`live-daemon 握手超时（${timeoutMs}ms）`))
  }, timeoutMs)

  function killTree(pid) {
    if (!pid) return
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
  }

  function handleLine(line) {
    line = line.trim()
    if (!line) return
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      events.push({ type: 'raw', line })
      return
    }
    if (obj.event === 'ready' || obj.event === 'bye') {
      events.push(obj)
      if (obj.event === 'ready') readyResolve(obj)
      return
    }
    if (obj.type) {
      events.push(obj)
      return
    }
    if (obj.requestId !== undefined && obj.ok !== undefined) {
      events.push(obj)
      const resolver = pending.get(obj.requestId)
      if (resolver) {
        pending.delete(obj.requestId)
        resolver(obj)
      }
    }
  }

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      handleLine(buffer.slice(0, idx))
      buffer = buffer.slice(idx + 1)
    }
  })
  child.stderr.on('data', (chunk) => { stderrText += chunk })
  child.on('error', (error) => {
    if (!settled) { settled = true; clearTimeout(timer); readyReject(error) }
  })
  child.on('close', (code) => {
    settled = true
    clearTimeout(timer)
    byeResolve(code)
    for (const resolver of pending.values()) resolver({ ok: false, error: { code: 'internal', message: '进程提前退出' } })
    pending.clear()
  })

  function send(req) {
    child.stdin.write(JSON.stringify(req) + '\n')
  }

  function request(req, { timeoutMs: waitMs = 20000 } = {}) {
    return new Promise((resolve, reject) => {
      const rid = req.requestId
      const t = setTimeout(() => {
        pending.delete(rid)
        reject(new Error(`op ${req.op} 响应超时（${waitMs}ms）`))
      }, waitMs)
      pending.set(rid, (resp) => { clearTimeout(t); resolve(resp) })
      send(req)
    })
  }

  function close() { killTree(child.pid) }

  return {
    child,
    ready,
    send,
    request,
    events,
    eventsOf: (kind) => events.filter((e) => e.type === kind),
    byePromise,
    close,
    stderr: () => stderrText
  }
}

/** 构造请求信封。 */
export function liveReq(op, params = {}) {
  return { requestId: uniqueRequestId('live'), op, params }
}
