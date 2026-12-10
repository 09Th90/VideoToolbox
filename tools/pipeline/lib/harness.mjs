// @version 4.22.5

/**
 * pipeline-daemon 测试夹具（Round8 B-1，真 Python 端到端）。
 *
 * 复用 subtitle/library harness 的模块级隔离（临时数据根、禁 kb-sync、
 * sitecustomize 学习库重定向）；本文件提供：
 * 1. pipeline-daemon 常驻子进程启动（stdin/stdout JSON 行协议），按 requestId
 *    关联响应，收集 pipeline:state / pipeline:log 事件帧；
 * 2. 生产状态文件 + 真实学习库 + calib_core 全量指纹，run-delta A/B 比对；
 * 3. 拒绝用例：fake-stages × 生产状态路径 → 非零退出且不动生产文件。
 *
 * 不修改生产 Python；临时产物全部落在 HARNESS_DATA_ROOT / os.tmpdir()。
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import {
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  fileFingerprint,
  realKbAndCalibFingerprints,
  tempDir,
  uniqueRequestId,
  verifyPython
} from '../../library/lib/harness.mjs'

export {
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  fileFingerprint,
  realKbAndCalibFingerprints,
  tempDir,
  uniqueRequestId,
  verifyPython
}

/** pipeline daemon 入口（_pipeline_daemon.py）。 */
export const PIPELINE_ENTRY = (
  process.env.VT_PIPELINE_SERVICE_ENTRY ||
  path.join(PYTHON_ROOT, 'src', 'features', '_pipeline_daemon.py')
).trim()

/** 真实生产状态文件（开发态数据根为 TS 仓根；只读指纹，绝不写入）。 */
export const PROD_STATE = (
  process.env.VT_PIPELINE_PROD_STATE || path.join(TS_ROOT, 'data', 'pipeline_state.json')
).trim()

export function verifyPipeline() {
  for (const file of [PYTHON_EXE, PIPELINE_ENTRY]) {
    if (!fs.existsSync(file)) throw new Error(`缺少 pipeline 测试依赖：${file}`)
  }
}

function isolatedEnv({ dataRoot, extraEnv = {}, keepDataRoot = true } = {}) {
  const env = {
    ...process.env,
    VT_PYTHON_ROOT: PYTHON_ROOT,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    VT_NO_SYNC: '1',
    VT_NO_CALIB_SYNC: '1',
    VT_SYNC_DIR: HARNESS_SYNC_DIR,
    VT_SYNC_ROOT: HARNESS_SYNC_ROOT,
    VT_SYNC_KB: HARNESS_SYNC_KB,
    VT_TEST_KB_PATH: HARNESS_SYNC_KB,
    VT_TEST_DATA_ROOT: HARNESS_DATA_ROOT,
    VT_TEST_REAL_KB: REAL_KB,
    PYTHONPATH: HARNESS_PYTHONPATH,
    ...extraEnv
  }
  if (keepDataRoot) {
    env.VT_DATA_ROOT = dataRoot || HARNESS_DATA_ROOT
  } else {
    delete env.VT_DATA_ROOT
  }
  return env
}

/**
 * 启动 pipeline daemon 常驻子进程。
 *
 * 返回 { child, ready, send, request, events, stateEvents, logEvents, byePromise, close }。
 * - ready: Promise<readyFrame>，握手帧到达才 resolve；
 * - send(req): 写一行 JSON 请求；
 * - request(req): send + 按 requestId 等响应信封；
 * - events: 全部事件帧（state/log/bye）；
 * - close(): 终止进程树（兜底；正常路径走 quit op）。
 */
export function startPipelineDaemon(options = {}) {
  verifyPython()
  verifyPipeline()
  const {
    dataRoot = HARNESS_DATA_ROOT,
    stateFile = '',
    fakeStages = true,
    allowProdState = false,
    extraEnv = {},
    keepDataRoot = true,
    args = [],
    timeoutMs = 120000,
    cwd = ''
  } = options

  const argv = [PIPELINE_ENTRY]
  if (dataRoot) argv.push('--data-root', dataRoot)
  if (stateFile) argv.push('--state-file', stateFile)
  if (fakeStages) argv.push('--fake-stages')
  if (allowProdState) argv.push('--allow-prod-state')
  argv.push(...args)

  const child = spawn(PYTHON_EXE, argv, {
    cwd: cwd || (dataRoot && keepDataRoot ? dataRoot : PYTHON_ROOT),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: isolatedEnv({ dataRoot, extraEnv, keepDataRoot })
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
    readyReject(new Error(`pipeline-daemon 握手超时（${timeoutMs}ms）`))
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
    if (obj.event === 'ready') {
      events.push(obj)
      readyResolve(obj)
      return
    }
    if (obj.event === 'bye') {
      events.push(obj)
      return
    }
    if (obj.type === 'pipeline:state' || obj.type === 'pipeline:log') {
      events.push(obj)
      return
    }
    // 响应信封
    if (obj.version) {
      events.push(obj)
      const rid = obj.requestId
      const resolver = pending.get(rid)
      if (resolver) {
        pending.delete(rid)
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

  function request(req, { timeoutMs: waitMs = 15000 } = {}) {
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

  function close() {
    killTree(child.pid)
  }

  return {
    child,
    ready,
    send,
    request,
    events,
    stateEvents: () => events.filter((e) => e.type === 'pipeline:state'),
    logEvents: () => events.filter((e) => e.type === 'pipeline:log'),
    byePromise,
    close,
    stderr: () => stderrText
  }
}

/** 一次性拒绝用例：spawn 后不等 ready，直接取退出码 + stderr。 */
export function runRejectedDaemon({ stateFile, extraEnv = {}, keepDataRoot = false } = {}) {
  verifyPython()
  verifyPipeline()
  const argv = [PIPELINE_ENTRY, '--fake-stages']
  if (stateFile) argv.push('--state-file', stateFile)
  const result = spawnSync(PYTHON_EXE, argv, {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    env: isolatedEnv({ extraEnv, keepDataRoot })
  })
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' }
}

/** 生产状态 + 学习库 + calib_core 指纹快照。 */
export function protectedFingerprints() {
  const out = realKbAndCalibFingerprints()
  if (fs.existsSync(PROD_STATE)) out.prodState = fileFingerprint(PROD_STATE)
  return out
}

/** 断言两组指纹逐字段一致（全程零写入）。 */
export function assertProtectedUnchanged(before, after) {
  for (const key of Object.keys(before)) {
    const b = before[key]
    const a = after[key]
    if (!a) throw new Error(`受保护文件 ${key} 在测试期间消失：${b.path}`)
    for (const field of ['sha256', 'size', 'mtimeNs']) {
      if (b[field] !== a[field]) {
        throw new Error(`受保护文件 ${key} 被改写：${b.path} ${field} ${b[field]} -> ${a[field]}`)
      }
    }
  }
}
