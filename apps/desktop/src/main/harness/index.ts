/**
 * 外部 DeepSeek Harness（dsh）管理器。
 *
 * 设计口径与 engine/src/features/harness/harness_bridge.py 一致：
 * - harness 目录严格只读，零写入；运行期配置与凭据全部落在 $DSH_HOME（默认 <dataDir>/harness-home）；
 * - 自动探测优先级：VT_HARNESS_DIR > data/harness_config.json > <appRoot>/harness > <appRoot>/../视频工具箱/harness；
 * - 控制台走 `dsh web --no-open --host 127.0.0.1 --port <port>`，从 stdout / 日志捕获带令牌 URL；
 * - 一次性任务走 `dsh --profile headless <prompt>`，流式推送 stderr reasoning 到前端日志面板。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { app, shell } from 'electron'
import { currentSecrets, readSettingsStore } from '../services/settings-store'
import type {
  HarnessCommand,
  HarnessCommandResult,
  HarnessLogEvent,
  HarnessLogTone,
  HarnessState,
  HarnessStatus
} from '../../shared/harness-contract'

const DEFAULT_PORT = 3080
const DEFAULT_TIMEOUT_SEC = 180
const ROUTE_NAME = 'videotoolbox'
const ROUTE_NAME_VISION = 'videotoolbox-vision'
const CRED_REF = 'VT_LLM_API_KEY'
const CRED_REF_VISION = 'VT_VISION_API_KEY'
const DEFAULT_PERMISSION_MODE = 'danger-full-access'

const PROMPT_PREFIX_DEFAULT = [
  '【运行环境说明 · 由视频工具箱自动附加】',
  '你在「视频工具箱」的程序根目录中工作（当前工作目录即程序根）。',
  '- 你可读写本工作区文件并执行命令来完成用户任务；处理音视频、字幕、下载、校准等优先复用程序已有能力。',
  '- 思考过程（reasoning）与最终汇报一律使用简体中文。',
  '- 完成后用简体中文汇报：做了什么、关键产物路径、失败原因（如有）。',
  '',
  '【用户任务】',
  ''
].join('\n')

interface HarnessConfig {
  enabled: boolean
  dir: string
  port: number
  dshHome: string
  timeoutSec: number
  promptPrefix: string
}

interface ResolvedDir {
  dir: string
  source: HarnessStatus['source']
}

interface ProbeInfo {
  state: HarnessState
  detail: string
  dir: string
  source: HarnessStatus['source']
  launcher: string[]
  useElectronAsNode: boolean
}

let webProc: ChildProcess | null = null
let taskProc: ChildProcess | null = null
let webToken = ''
let lastError: string | null = null
let statusListener: ((status: HarnessStatus) => void) | null = null
let logListener: ((event: HarnessLogEvent) => void) | null = null

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function emitLog(text: string, tone: HarnessLogTone = 'info'): void {
  logListener?.({ at: nowTime(), tone, text })
}

function isHarnessDir(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, 'package.json'))
  } catch {
    return false
  }
}

/** 解析程序根目录（与主进程/开发态布局对齐）。 */
function resolveAppRoot(): string {
  if (app.isPackaged) {
    return path.dirname(process.execPath)
  }
  const appPath = app.getAppPath()
  // 开发态 appPath 通常是 <repo>/apps/desktop，上溯两级到仓库根
  const candidate = path.resolve(appPath, '..', '..')
  if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
  return process.cwd()
}

function resolveDataRoot(): string {
  const env = (process.env.VT_DATA_ROOT || '').trim().replace(/^"|"$/g, '')
  if (env) return path.resolve(env)
  const appRoot = resolveAppRoot()
  const pointer = path.join(appRoot, 'data_dir.txt')
  try {
    if (fs.existsSync(pointer)) {
      const value = fs.readFileSync(pointer, 'utf8').replace(/^\uFEFF/, '').trim().replace(/^"|"$/g, '')
      if (value) return path.resolve(value)
    }
  } catch {
    /* ignore */
  }
  return appRoot
}

function dataDir(): string {
  return path.join(resolveDataRoot(), 'data')
}

function loadConfig(): HarnessConfig {
  const cfg: HarnessConfig = {
    enabled: true,
    dir: '',
    port: DEFAULT_PORT,
    dshHome: '',
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    promptPrefix: ''
  }
  const cfgPath = path.join(dataDir(), 'harness_config.json')
  try {
    if (fs.existsSync(cfgPath)) {
      const disk = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
      if (typeof disk.enabled === 'boolean') cfg.enabled = disk.enabled
      if (typeof disk.dir === 'string') cfg.dir = disk.dir
      if (Number.isFinite(Number(disk.port)) && Number(disk.port) > 0) cfg.port = Number(disk.port)
      if (typeof disk.dsh_home === 'string') cfg.dshHome = disk.dsh_home
      if (Number.isFinite(Number(disk.timeout_sec))) cfg.timeoutSec = Math.max(30, Number(disk.timeout_sec))
      if (typeof disk.prompt_prefix === 'string') cfg.promptPrefix = disk.prompt_prefix
    }
  } catch {
    /* ignore broken config */
  }
  const envDir = (process.env.VT_HARNESS_DIR || '').trim().replace(/^"|"$/g, '')
  if (envDir) cfg.dir = envDir
  const envPort = (process.env.VT_HARNESS_PORT || '').trim()
  if (/^\d+$/.test(envPort)) cfg.port = Number(envPort)
  const envHome = (process.env.VT_HARNESS_DSH_HOME || '').trim().replace(/^"|"$/g, '')
  if (envHome) cfg.dshHome = envHome
  if ((process.env.VT_HARNESS_DISABLED || '').trim() === '1') cfg.enabled = false
  return cfg
}

function resolveHarnessDir(cfg: HarnessConfig): ResolvedDir {
  const appRoot = resolveAppRoot()
  const envDir = (process.env.VT_HARNESS_DIR || '').trim().replace(/^"|"$/g, '')
  if (envDir) {
    const abs = path.resolve(envDir)
    return { dir: abs, source: isHarnessDir(abs) ? 'env' : 'missing' }
  }
  const cfgDir = cfg.dir.trim().replace(/^"|"$/g, '')
  if (cfgDir) {
    const abs = path.resolve(cfgDir)
    return { dir: abs, source: isHarnessDir(abs) ? 'config' : 'missing' }
  }
  // 默认优先自动链接软件目录下的 harness 文件夹
  const inAppRoot = path.join(appRoot, 'harness')
  if (isHarnessDir(inAppRoot)) return { dir: inAppRoot, source: 'appRoot' }
  // 兼容同级老仓库目录（例如 D:\Agent Work\软件开发\视频工具箱\harness）
  const sibling = path.resolve(appRoot, '..', '视频工具箱', 'harness')
  if (isHarnessDir(sibling)) return { dir: sibling, source: 'sibling' }
  return { dir: inAppRoot, source: 'missing' }
}

function resolveDshHome(cfg: HarnessConfig): string {
  const raw = cfg.dshHome.trim().replace(/^"|"$/g, '')
  return raw ? path.resolve(raw) : path.join(dataDir(), 'harness-home')
}

function findNodeExecutable(harnessDir: string): { exe: string; useElectronAsNode: boolean } {
  const appRoot = resolveAppRoot()
  const candidates: string[] = [
    path.join(appRoot, 'engine', 'tools', 'node.exe'),
    path.join(appRoot, 'tools', 'node.exe'),
    path.join(appRoot, 'tools', 'node', 'node.exe'),
    path.join(harnessDir, 'node.exe'),
    path.join(harnessDir, 'runtime', 'node.exe'),
    path.resolve(harnessDir, '..', 'tools', 'node.exe')
  ]
  // 自动扫描 <appRoot>/.tools/node-*/node.exe（开发态内置独立 Node）
  try {
    const dotTools = path.join(appRoot, '.tools')
    if (fs.existsSync(dotTools)) {
      for (const name of fs.readdirSync(dotTools)) {
        if (/^node/i.test(name)) {
          candidates.push(path.join(dotTools, name, 'node.exe'))
        }
      }
    }
  } catch {
    /* ignore */
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return { exe: candidate, useElectronAsNode: false }
  }
  // 其次查找系统 PATH 中的独立 node（避免回落到 Electron 运行时）
  try {
    const checker = process.platform === 'win32' ? 'where' : 'which'
    const res = spawnSync(checker, ['node'], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
    if (res.status === 0 && res.stdout) {
      const first = res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => Boolean(line) && fs.existsSync(line) && !/electron/i.test(line))
      if (first) return { exe: first, useElectronAsNode: false }
    }
  } catch {
    /* ignore */
  }
  // 注意：不可回落到 process.execPath（ELECTRON_RUN_AS_NODE=1），
  // dsh 的原生扩展 node-addon-require-builtin 会拒绝不支持的 Electron 运行时指纹。
  return { exe: '', useElectronAsNode: false }
}

function findCliEntry(harnessDir: string): string {
  const built = path.join(harnessDir, 'apps', 'cli', 'lib', 'bin.js')
  if (fs.existsSync(built)) return built
  const src = path.join(harnessDir, 'apps', 'cli', 'src', 'bin.ts')
  if (fs.existsSync(src)) return src
  return ''
}

function probeInternal(): ProbeInfo {
  const cfg = loadConfig()
  const resolved = resolveHarnessDir(cfg)
  if (!cfg.enabled) {
    return {
      state: 'disabled',
      detail: '已在配置中关闭 AI 托管接入',
      dir: resolved.dir,
      source: resolved.source,
      launcher: [],
      useElectronAsNode: false
    }
  }
  if (!isHarnessDir(resolved.dir)) {
    return {
      state: 'missing',
      detail: `未找到 harness 部署目录：${resolved.dir}`,
      dir: resolved.dir,
      source: 'missing',
      launcher: [],
      useElectronAsNode: false
    }
  }
  const nodeInfo = findNodeExecutable(resolved.dir)
  if (!nodeInfo.exe) {
    return {
      state: 'no_node',
      detail: '未找到 node 运行时（harness 需要 Node.js >= 22.19）',
      dir: resolved.dir,
      source: resolved.source,
      launcher: [],
      useElectronAsNode: false
    }
  }
  const entry = findCliEntry(resolved.dir)
  if (entry.endsWith('.js')) {
    return {
      state: 'ready',
      detail: `harness 就绪（${path.basename(entry)}）`,
      dir: resolved.dir,
      source: resolved.source,
      launcher: [nodeInfo.exe, entry],
      useElectronAsNode: nodeInfo.useElectronAsNode
    }
  }
  if (entry.endsWith('.ts') && fs.existsSync(path.join(resolved.dir, 'node_modules', 'tsx'))) {
    return {
      state: 'ready',
      detail: 'harness 就绪（源码 tsx 模式）',
      dir: resolved.dir,
      source: resolved.source,
      launcher: [nodeInfo.exe, '--import', 'tsx/esm', entry],
      useElectronAsNode: nodeInfo.useElectronAsNode
    }
  }
  if (!fs.existsSync(path.join(resolved.dir, 'node_modules'))) {
    return {
      state: 'not_installed',
      detail: `harness 依赖未安装（${path.join(resolved.dir, 'node_modules')} 不存在）`,
      dir: resolved.dir,
      source: resolved.source,
      launcher: [],
      useElectronAsNode: false
    }
  }
  return {
    state: 'no_launcher',
    detail: 'harness 未构建且无 tsx（需 pnpm run build）',
    dir: resolved.dir,
    source: resolved.source,
    launcher: [],
    useElectronAsNode: false
  }
}

function webLogPath(): string {
  return path.join(resolveDataRoot(), 'logs', 'harness-web.log')
}

function readTokenFromLog(): string {
  try {
    const file = webLogPath()
    if (!fs.existsSync(file)) return ''
    const content = fs.readFileSync(file, 'utf8')
    let token = ''
    for (const line of content.split(/\r?\n/)) {
      const idx = line.indexOf('token=')
      if (idx !== -1) {
        token = line.slice(idx + 'token='.length).trim().split('&')[0].split('?')[0].split(/\s+/)[0]
      }
    }
    return token
  } catch {
    return ''
  }
}

function buildWebUrl(port: number, token = ''): string {
  const base = `http://127.0.0.1:${port}/`
  const effectiveToken = token || webToken || readTokenFromLog()
  return effectiveToken ? `${base}?token=${effectiveToken}` : base
}

/** 绕过系统代理直接探测本机 127.0.0.1；任何 HTTP 应答（含 401）都算活着。 */
function checkWebAlive(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/', method: 'GET', timeout: 2000 },
      (res) => {
        res.resume()
        resolve((res.statusCode ?? 500) < 500)
      }
    )
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.on('error', () => resolve(false))
    req.end()
  })
}

function childEnv(cfg: HarnessConfig, useElectronAsNode: boolean): NodeJS.ProcessEnv {
  const home = resolveDshHome(cfg)
  try {
    fs.mkdirSync(home, { recursive: true })
  } catch {
    /* ignore */
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: home,
    DSH_RESOURCE_CACHE: path.join(home, '.resource-cache'),
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    COREPACK_ENABLE_STRICT: '0',
    LEFTHOOK: '0',
    CI: process.env.CI || '1',
    DSH_PERMISSION_MODE: (process.env.VT_HARNESS_PERMISSION_MODE || '').trim() || DEFAULT_PERMISSION_MODE
  }
  const ai = readToolboxAi()
  if (ai.api_key) {
    env[CRED_REF] = ai.api_key
  }
  if (ai.vision_api_key || ai.api_key) {
    env[CRED_REF_VISION] = ai.vision_api_key || ai.api_key
  }
  if (useElectronAsNode) {
    env.ELECTRON_RUN_AS_NODE = '1'
  }
  return env
}

function stripCompletions(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
}

/**
 * 读取工具箱当前生效的 AI 配置与密钥：
 * 与 calib-ai-config.ts / ai-discover.ts 同口径，单源优先取原生 settings-store
 * （readSettingsStore().ai + currentSecrets().ai）；仅当原生设置为空时才回退旧版
 * data/ai_config.json 与 data/credentials.json。
 */
function readToolboxAi(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const ai = readSettingsStore().ai
    const secrets = currentSecrets()
    const baseUrl = typeof ai.baseUrl === 'string' ? stripCompletions(ai.baseUrl) : ''
    const model = typeof ai.textModel === 'string' ? ai.textModel.trim() : ''
    const apiKey = (typeof ai.secret === 'string' && ai.secret.trim()) || (secrets.ai || '').trim()
    const visionModel = typeof ai.visionModel === 'string' ? ai.visionModel.trim() : ''
    if (baseUrl) out.base_url = baseUrl
    if (model) out.model = model
    if (apiKey) out.api_key = apiKey
    if (visionModel) out.vision_model = visionModel
  } catch {
    /* settings-store 不可用时回退磁盘文件 */
  }
  if (out.base_url && out.model && out.api_key) {
    return out
  }
  const candidates = [
    path.join(dataDir(), 'ai_config.json'),
    path.join(resolveAppRoot(), 'data', 'ai_config.json')
  ]
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
      if (!out.base_url && typeof parsed.base_url === 'string' && parsed.base_url.trim()) {
        out.base_url = stripCompletions(parsed.base_url)
      }
      if (!out.model && typeof parsed.model === 'string' && parsed.model.trim()) {
        out.model = parsed.model.trim()
      }
      if (!out.vision_base_url && typeof parsed.vision_base_url === 'string' && parsed.vision_base_url.trim()) {
        out.vision_base_url = stripCompletions(parsed.vision_base_url)
      }
      if (!out.vision_model && typeof parsed.vision_model === 'string' && parsed.vision_model.trim()) {
        out.vision_model = parsed.vision_model.trim()
      }
      if (!out.api_key && typeof parsed.api_key === 'string' && parsed.api_key.trim()) {
        out.api_key = parsed.api_key.trim()
      }
      break
    } catch {
      continue
    }
  }
  if (!out.api_key) {
    const credCandidates = [
      path.join(dataDir(), 'credentials.json'),
      path.join(resolveAppRoot(), 'data', 'credentials.json')
    ]
    for (const file of credCandidates) {
      try {
        if (!fs.existsSync(file)) continue
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
        if (typeof parsed.api_key === 'string' && parsed.api_key.trim()) out.api_key = parsed.api_key.trim()
        if (!out.vision_api_key && typeof parsed.vision_api_key === 'string' && parsed.vision_api_key.trim()) {
          out.vision_api_key = parsed.vision_api_key.trim()
        }
        break
      } catch {
        continue
      }
    }
  }
  return out
}

function yamlScalar(value: string): string {
  return JSON.stringify(value)
}

/** 同步工具箱 AI 配置到 DSH_HOME（不写 harness 目录），保证与设置页实时一致。 */
function syncProviderConfig(cfg: HarnessConfig): { ok: boolean; detail: string } {
  const ai = readToolboxAi()
  const baseUrl = ai.base_url || ''
  const apiKey = ai.api_key || ''
  const model = ai.model || ''
  if (!baseUrl || !apiKey || !model) {
    return { ok: false, detail: '请先在「设置」页配置 AI（接口地址 / 密钥 / 模型）' }
  }
  const visionBase = ai.vision_base_url || baseUrl
  const visionModel = ai.vision_model || model
  const visionKey = ai.vision_api_key || apiKey
  const home = resolveDshHome(cfg)
  try {
    fs.mkdirSync(home, { recursive: true })
  } catch (error) {
    return { ok: false, detail: `无法创建 DSH_HOME：${error instanceof Error ? error.message : String(error)}` }
  }

  const credLines = ['version: 1', 'refs:', `  ${CRED_REF}: ${yamlScalar(apiKey)}`]
  if (visionBase !== baseUrl || visionModel !== model) {
    credLines.push(`  ${CRED_REF_VISION}: ${yamlScalar(visionKey)}`)
  }
  const credText = credLines.join('\n') + '\n'

  const retryLines = [
    '        retryPolicy:',
    '          mode: normal',
    '          maxRetries: 8',
    '          retryableCodes:',
    '            - RATE_LIMIT',
    '            - SERVER',
    '            - TIMEOUT',
    '            - TRANSPORT',
    '            - EMPTY_RESPONSE',
    '          backoff:',
    '            initialDelayMs: 2000',
    '            maxDelayMs: 60000',
    '            jitterRatio: 0.2'
  ]
  const patchLines = [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    `      ${ROUTE_NAME}:`,
    '        displayName: 视频工具箱（设置页配置）',
    `        apiKeyEnv: ${CRED_REF}`,
    '        api: openai-completions',
    `        baseURL: ${yamlScalar(baseUrl)}`,
    '        models:',
    `          - id: ${yamlScalar(model)}`,
    '            input:',
    '              - text'
  ]
  if (visionModel !== model) {
    patchLines.push(
      `          - id: ${yamlScalar(visionModel)}`,
      '            input:',
      '              - text',
      '              - image'
    )
  }
  patchLines.push(...retryLines)
  if (visionBase !== baseUrl) {
    patchLines.push(
      `      ${ROUTE_NAME_VISION}:`,
      '        displayName: 视频工具箱（设置页·视觉）',
      `        apiKeyEnv: ${CRED_REF_VISION}`,
      '        api: openai-completions',
      `        baseURL: ${yamlScalar(visionBase)}`,
      '        models:',
      `          - id: ${yamlScalar(visionModel)}`,
      '            input:',
      '              - text',
      '              - image',
      ...retryLines
    )
  }
  patchLines.push(
    '- id: agent-default-model',
    '  config:',
    `    provider: ${ROUTE_NAME}`,
    `    model: ${yamlScalar(model)}`,
    '- id: session-title-llm',
    '  disabled: true',
    '- id: web-search-deepseek',
    '  disabled: true',
    '- id: tool-fs-search',
    '  config:',
    '    sampleOverCapGlobResults: false',
    '    timeoutMs: 120000',
    ''
  )
  const patchText = patchLines.join('\n')

  try {
    const credPath = path.join(home, '.credentials.yaml')
    if (!fs.existsSync(credPath) || fs.readFileSync(credPath, 'utf8') !== credText) {
      fs.writeFileSync(credPath, credText, { encoding: 'utf8', mode: 0o600 })
    }
    const patchPath = path.join(home, 'cordis.patch.yml')
    if (!fs.existsSync(patchPath) || fs.readFileSync(patchPath, 'utf8') !== patchText) {
      fs.writeFileSync(patchPath, patchText, 'utf8')
    }
    return { ok: true, detail: 'AI 配置已同步到 DSH_HOME' }
  } catch (error) {
    return { ok: false, detail: `同步配置失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

function killProcessTree(proc: ChildProcess | null): void {
  if (!proc || proc.exitCode !== null || !proc.pid) return
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { windowsHide: true, timeout: 8000 })
    } else {
      proc.kill('SIGTERM')
    }
  } catch {
    try {
      proc.kill()
    } catch {
      /* ignore */
    }
  }
}

export function setHarnessEmitters(
  onStatus: (status: HarnessStatus) => void,
  onLog: (event: HarnessLogEvent) => void
): void {
  statusListener = onStatus
  logListener = onLog
}

export async function getHarnessStatus(): Promise<HarnessStatus> {
  const cfg = loadConfig()
  const info = probeInternal()
  const alive = await checkWebAlive(cfg.port)
  const url = alive ? buildWebUrl(cfg.port) : ''
  return {
    state: info.state,
    detail: info.detail,
    dir: info.dir,
    source: info.source,
    launcher: info.launcher,
    webAlive: alive,
    webUrl: url,
    webPid: webProc && webProc.exitCode === null ? (webProc.pid ?? null) : null,
    runningTask: taskProc !== null && taskProc.exitCode === null,
    lastError
  }
}

async function broadcastStatus(): Promise<HarnessStatus> {
  const status = await getHarnessStatus()
  statusListener?.(status)
  return status
}

async function startWebInternal(waitSec = 180): Promise<HarnessCommandResult> {
  const cfg = loadConfig()
  if (await checkWebAlive(cfg.port)) {
    const url = buildWebUrl(cfg.port)
    lastError = null
    emitLog(`控制台已在运行：${url}`, 'ok')
    return { ok: true, status: await broadcastStatus(), url, detail: '控制台已在运行' }
  }
  const info = probeInternal()
  if (info.state !== 'ready') {
    lastError = info.detail
    emitLog(`无法启动控制台：${info.detail}`, 'err')
    return { ok: false, status: await broadcastStatus(), error: info.detail }
  }
  const sync = syncProviderConfig(cfg)
  if (!sync.ok) {
    emitLog(`配置同步提示：${sync.detail}（继续尝试启动控制台）`, 'warn')
  }

  const logFile = webLogPath()
  fs.mkdirSync(path.dirname(logFile), { recursive: true })
  const logStream = fs.createWriteStream(logFile, { flags: 'a' })

  const args = [...info.launcher.slice(1), 'web', '--no-open', '--host', '127.0.0.1', '--port', String(cfg.port)]
  emitLog(`正在启动 dsh web（端口 ${cfg.port}），冷启动可能需要 1～3 分钟…`, 'info')

  const proc = spawn(info.launcher[0], args, {
    cwd: resolveAppRoot(),
    env: childEnv(cfg, info.useElectronAsNode),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  webProc = proc
  lastError = null

  const captureLine = (chunk: Buffer, isErr: boolean): void => {
    const text = chunk.toString('utf8')
    logStream.write(text)
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const idx = trimmed.indexOf('token=')
      if (idx !== -1) {
        webToken = trimmed.slice(idx + 'token='.length).trim().split('&')[0].split('?')[0].split(/\s+/)[0]
      }
      if (trimmed.includes('dsh web:')) {
        emitLog(trimmed, 'ok')
      } else if (isErr && /error|failed/i.test(trimmed)) {
        emitLog(trimmed, 'warn')
      }
    }
  }
  proc.stdout?.on('data', (chunk: Buffer) => captureLine(chunk, false))
  proc.stderr?.on('data', (chunk: Buffer) => captureLine(chunk, true))
  proc.on('exit', (code) => {
    logStream.end()
    if (webProc === proc) {
      webProc = null
      webToken = ''
      emitLog(`dsh web 进程已退出（code=${code ?? 'null'}）`, code === 0 ? 'dim' : 'warn')
      void broadcastStatus()
    }
  })

  const deadline = Date.now() + Math.max(10, waitSec) * 1000
  while (Date.now() < deadline) {
    if (await checkWebAlive(cfg.port)) {
      const url = buildWebUrl(cfg.port)
      emitLog(`交互控制台已就绪：${url}`, 'ok')
      return { ok: true, status: await broadcastStatus(), url, detail: '控制台已启动' }
    }
    if (proc.exitCode !== null) {
      const msg = `控制台进程提前退出（code=${proc.exitCode}），详情见 logs/harness-web.log`
      lastError = msg
      emitLog(msg, 'err')
      return { ok: false, status: await broadcastStatus(), error: msg }
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
  const msg = `控制台启动超时（${waitSec}s），详情见 logs/harness-web.log`
  lastError = msg
  emitLog(msg, 'err')
  return { ok: false, status: await broadcastStatus(), error: msg }
}

async function runTaskInternal(rawTask: string, timeoutSec?: number): Promise<HarnessCommandResult> {
  const task = rawTask.trim()
  if (!task) {
    return { ok: false, status: await getHarnessStatus(), error: '任务文本不能为空' }
  }
  if (taskProc && taskProc.exitCode === null) {
    return { ok: false, status: await getHarnessStatus(), error: '已有任务正在运行中，请先等待或停止' }
  }
  const info = probeInternal()
  if (info.state !== 'ready') {
    lastError = info.detail
    emitLog(`harness 不可用：${info.detail}`, 'err')
    return { ok: false, status: await broadcastStatus(), error: info.detail }
  }
  const cfg = loadConfig()
  const sync = syncProviderConfig(cfg)
  if (!sync.ok) {
    lastError = sync.detail
    emitLog(sync.detail, 'err')
    return { ok: false, status: await broadcastStatus(), error: sync.detail }
  }

  const limitSec = Math.max(30, timeoutSec ?? cfg.timeoutSec)
  const prompt = (cfg.promptPrefix || PROMPT_PREFIX_DEFAULT) + task
  const args = [...info.launcher.slice(1), '--profile', 'headless', prompt]

  emitLog(`已提交 harness 任务（超时 ${limitSec}s）…`, 'info')
  const proc = spawn(info.launcher[0], args, {
    cwd: resolveAppRoot(),
    env: childEnv(cfg, info.useElectronAsNode),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  taskProc = proc
  lastError = null
  void broadcastStatus()

  return await new Promise<HarnessCommandResult>((resolve) => {
    const outChunks: Buffer[] = []
    const errLines: string[] = []
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      killProcessTree(proc)
      taskProc = null
      const msg = `任务超时（${limitSec}s）`
      lastError = msg
      emitLog(msg, 'err')
      void broadcastStatus().then((status) => resolve({ ok: false, status, error: msg }))
    }, limitSec * 1000)

    proc.stdout?.on('data', (chunk: Buffer) => outChunks.push(chunk))
    proc.stderr?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        errLines.push(trimmed)
        emitLog(trimmed, 'dim')
      }
    })
    proc.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      taskProc = null
      const msg = `启动 harness 失败：${error.message}`
      lastError = msg
      emitLog(msg, 'err')
      void broadcastStatus().then((status) => resolve({ ok: false, status, error: msg }))
    })
    proc.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      taskProc = null
      const answer = Buffer.concat(outChunks).toString('utf8').trim()
      if (code === 0 && answer) {
        emitLog(`任务完成：\n${answer}`, 'ok')
        void broadcastStatus().then((status) => resolve({ ok: true, status, answer, detail: '任务完成' }))
      } else {
        const firstErr = errLines.find((line) => !line.startsWith('at ') && !/^\s*\d+\s*\|/.test(line)) ?? ''
        const tail = firstErr || errLines.slice(-4).join(' | ')
        const msg = code !== 0 ? `harness 退出码 ${code}${tail ? `：${tail}` : ''}` : 'harness 没有产出最终答复'
        lastError = msg
        emitLog(msg, 'err')
        void broadcastStatus().then((status) => resolve({ ok: false, status, answer, error: msg }))
      }
    })
  })
}

export async function handleHarnessCommand(input: unknown): Promise<HarnessCommandResult> {
  const cmd = (input && typeof input === 'object' ? input : {}) as Partial<HarnessCommand>
  switch (cmd.action) {
    case 'probe': {
      lastError = null
      const status = await broadcastStatus()
      return { ok: status.state === 'ready', status, detail: status.detail }
    }
    case 'startWeb':
      return await startWebInternal()
    case 'openWeb': {
      const res = await startWebInternal()
      if (res.ok && res.url) {
        void shell.openExternal(res.url)
      }
      return res
    }
    case 'stopWeb': {
      if (webProc) {
        killProcessTree(webProc)
        webProc = null
        webToken = ''
        emitLog('已停止本实例启动的 dsh web 控制台', 'info')
      } else {
        emitLog('本实例未托管运行中的控制台进程', 'dim')
      }
      return { ok: true, status: await broadcastStatus(), detail: '控制台已停止' }
    }
    case 'runTask':
      return await runTaskInternal(typeof cmd.task === 'string' ? cmd.task : '', cmd.timeoutSec)
    case 'stopTask': {
      if (taskProc) {
        killProcessTree(taskProc)
        taskProc = null
        emitLog('已终止当前运行中的 harness 任务', 'warn')
      }
      return { ok: true, status: await broadcastStatus(), detail: '任务已停止' }
    }
    default:
      return { ok: false, status: await getHarnessStatus(), error: '未知的 harness 命令' }
  }
}

export function stopAllHarness(): void {
  killProcessTree(taskProc)
  taskProc = null
  killProcessTree(webProc)
  webProc = null
  webToken = ''
}
