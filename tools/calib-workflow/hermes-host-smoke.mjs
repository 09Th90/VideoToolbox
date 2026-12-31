/**
 * agent-host `calib.start` 真实链路烟测（Hermes 后端正向 + 取消 + 回收验证）。
 *
 * 用法：
 *   node tools/calib-workflow/hermes-host-smoke.mjs --mode normal|env|param [--source <srt>]
 *     [--concurrency N] [--cancel-after <ms>] [--timeout <ms>]
 *
 * - mode=normal：不设开关（应走默认 agent 后端；仅打印事件，不要求模型结果）；
 * - mode=env：环境变量 VT_CALIB_PROPOSER_BACKEND=hermes；
 * - mode=param：params.proposer.backend='hermes'（不设环境变量）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DATA_DIR = process.env.VT_DATA_ROOT || path.join(ROOT, 'userData')
const SETTINGS = path.join(DATA_DIR, 'settings.json')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PY_ROOT = process.env.VT_PYTHON_ROOT || path.join(path.dirname(ROOT), '视频工具箱')
const HOST_BUNDLE = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')

const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : fallback
}
const mode = option('mode', 'env')
const sourcePath = path.resolve(option('source', 'G:\\hermes-calib-test\\data\\samples\\sample12.srt'))
const stamp = Date.now()
const workDir = path.resolve(option('workdir', `G:\\hermes-calib-test\\.runtime\\baseline\\host-${mode}-${stamp}`))
const outPath = path.join(workDir, 'out.calib.srt')
const timeoutMs = Number(option('timeout', '180000'))
const cancelAfter = option('cancel-after') ? Number(option('cancel-after')) : null
const concurrency = Math.max(1, Number(option('concurrency', '1')))
const maxCues = Number(option('max-cues', '400'))
const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))
const ai = settings.ai ?? {}
const baseUrl = (process.env.VT_CALIB_LLM_BASE_URL || ai.baseUrl || '').trim().replace(/\/+$/, '')
const model = (process.env.VT_CALIB_LLM_MODEL || ai.textModel || '').trim()
const apiKey = (process.env.VT_CALIB_LLM_API_KEY || ai.secret || '').trim()
if (!fs.existsSync(HOST_BUNDLE)) throw new Error(`agent-host bundle 不存在：${HOST_BUNDLE}`)
fs.mkdirSync(workDir, { recursive: true })

const hostEnv = {
  ...process.env,
  VT_CALIB_WORK_ROOT: path.dirname(workDir),
  ...(mode === 'env' ? { VT_CALIB_PROPOSER_BACKEND: 'hermes' } : {}),
  ...(process.env.VT_CALIB_HERMES_EXE || process.env.VT_HERMES_EXE
    ? {}
    : { VT_CALIB_HERMES_EXE: 'G:\\hermes-calib-test\\.runtime\\hermes-venv\\Scripts\\hermes.exe' })
}
if (mode !== 'env') delete hostEnv.VT_CALIB_PROPOSER_BACKEND

const pythonEnv = {
  VT_PYTHON_ROOT: PY_ROOT,
  VT_CALIB_ENGINE_ROOT: PY_ROOT,
  VT_CALIB_DATA_DIR: DATA_DIR
}
const kb = [path.join(DATA_DIR, 'subtitle_learned_kb.json'), path.join(PY_ROOT, 'subtitle_learned_kb.json')].find((p) => fs.existsSync(p))
if (kb) pythonEnv.VT_CALIB_KB = kb

const params = {
  sourcePath,
  mode: 'bi',
  workDir,
  outPath,
  maxCues,
  maxChars: 60000,
  chunkConcurrency: concurrency,
  engine: 'delegate',
  sessionStyle: 'rewrite',
  roundNo: 1,
  workRoot: path.dirname(workDir),
  python: { exe: 'py', argsPrefix: ['-3.12'], serverPath: SERVER, cwd: ROOT, env: pythonEnv },
  proposer: {
    kind: 'agent',
    ...(mode === 'param' ? { backend: 'hermes' } : {}),
    style: 'rewrite',
    ai: {
      roles: {
        proposer: { baseUrl, apiKey, model, temperature: 0.2, maxTokens: 32768, timeoutMs: 180000, reasoningEffort: 'medium' }
      }
    },
    contextTokens: 128000,
    evidenceTools: ['kb_lookup', 'web_search', 'web_fetch', 'calib_check_candidate', 'srt_context'],
    ...(mode !== 'normal'
      ? { hermes: { hermesExe: hostEnv.VT_CALIB_HERMES_EXE, presetDir: path.join(ROOT, 'hermes-preset', 'vt-calib'), reasoningEffort: 'medium' } }
      : {})
  }
}

const startedAt = Date.now()
const child = spawn(process.execPath, [HOST_BUNDLE], { cwd: ROOT, env: hostEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
const hostLog = fs.createWriteStream(path.join(workDir, 'host-stderr.log'))
child.stderr.on('data', (chunk) => hostLog.write(chunk))

let nextId = 1
const pending = new Map()
const send = (method, requestParams) => {
  const id = `smoke-${nextId++}`
  child.stdin.write(`${JSON.stringify({ id, method, params: requestParams })}\n`)
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

const summary = { mode, sourcePath, workDir, events: [], stageChanges: 0, commits: 0, done: null }
const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
rl.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.id && pending.has(message.id)) {
    const item = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) item.reject(new Error(message.error.message || JSON.stringify(message.error)))
    else item.resolve(message.result ?? {})
    return
  }
  if (message.method === 'calib.event' && message.params) {
    const event = message.params
    if (event.type === 'stage' || event.type === 'step') {
      summary.stageChanges += 1
      summary.events.push({ t: Date.now() - startedAt, type: event.type, state: event.state, chunkId: event.chunkId })
      process.stdout.write(`[event] +${Date.now() - startedAt}ms ${event.type} ${event.state ?? ''} ${event.chunkId ?? ''}\n`)
    } else if (event.type === 'commit') {
      summary.commits += 1
      process.stdout.write(`[event] +${Date.now() - startedAt}ms commit ${event.chunkId ?? ''}\n`)
    } else if (event.type === 'job.done' || event.type === 'job.failed' || event.type === 'job.cancelled') {
      summary.done = { type: event.type, data: event.data }
      process.stdout.write(`[event] +${Date.now() - startedAt}ms ${event.type}\n`)
    }
  }
})

const finish = async (code) => {
  hostLog.end()
  const totalMs = Date.now() - startedAt
  const report = { ...summary, totalMs, exitCode: code, reportFile: null }
  const reportPath = path.join(workDir, 'smoke-result.json')
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify({
    event: 'smoke.result',
    mode,
    done: summary.done?.type ?? null,
    commits: summary.commits,
    totalMs,
    exitCode: code,
    workDir,
    outPath,
    outExists: fs.existsSync(outPath),
    reportPath
  }, null, 2))
}

const main = async () => {
  const timer = setTimeout(() => {
    console.error(`SMOKE_TIMEOUT after ${timeoutMs}ms`)
    child.kill()
  }, timeoutMs)
  let cancelTimer = null
  try {
    const capabilities = await send('host.capabilities', {})
    console.log(`[host] ready protocol=${capabilities.protocol} methods=${(capabilities.methods ?? []).length}`)
    const started = await send('calib.start', params)
    const jobId = started.jobId
    console.log(`[host] started job=${jobId} state=${started.state}`)
    if (cancelAfter !== null) {
      cancelTimer = setTimeout(() => {
        console.log(`[host] cancel after ${cancelAfter}ms`)
        send('calib.cancel', { jobId }).catch((error) => console.error('cancel error', error.message))
      }, cancelAfter)
    }
    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (summary.done) {
          clearInterval(check)
          resolve()
        }
      }, 100)
    })
    clearTimeout(timer)
    if (cancelTimer) clearTimeout(cancelTimer)
    // 给宿主一点时间跑 finally（dispose/shutdown）
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await send('host.shutdown', {}).catch(() => undefined)
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve()
      else {
        child.once('exit', resolve)
        setTimeout(() => { try { child.kill() } catch {} ; resolve() }, 5000)
      }
    })
    await finish(child.exitCode)
  } catch (error) {
    clearTimeout(timer)
    if (cancelTimer) clearTimeout(cancelTimer)
    console.error('SMOKE_FAILED:', error.message)
    try { child.kill() } catch {}
    process.exitCode = 1
  }
}
void main()
