
import { app } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CalibHostMediaConfig, CalibHostProposerParams } from '@vt/shared'
import { MarkerProposer, NoopProposer } from '@vt/calib/workflow'
import { resolveRequestedEffort } from '@vt/shared'
import { IPC_EVENTS } from '../../shared/ipc-contract'
import type {
  CalibAgentCommand,
  CalibAgentCommandResult,
  CalibLineageView,
  CalibSummaryView
} from '../../shared/contracts/calib'
import { emitToRenderer } from '../ipc/runtime'
import { configureAgentHost, onAgentHostEvent } from '../agent'
import { CalibJobService } from '../services/calib-job'
import { CalibHostClient } from '../services/calib-host-client'
import {
  readCalibAiRoles,
  readCalibContextTokens,
  readCustomReasoningEffort,
  resolveCalibMaxOutputTokens
} from '../services/calib-ai-config'
import {
  clampCalibClusterConcurrency,
  findCompanionMediaPath,
  parseCalibClusterMembers
} from '../services/calib-cluster-config'
import { getSettings } from '../services/settings'
import { readSettingsStore } from '../services/settings-store'
import { getConfig } from '../services/config'
import { createCalibProposer, resolveCalibLlmSettings, setCalibReasoningSink } from './calib-llm'
import { resolveCalibRuntime, verifyCalibRuntime } from './calib-runtime'
import { discoverPythonRoot } from './python-runtime'
import { programRoot } from './portable-paths'
import { pushInBackground } from './sync-runtime'

/** 校准作业事件里"这一轮真的出结果了"的统一判定（v2 job.done / v3 谱系轮次收尾）。 */
function noteCalibEvent(event: { type?: string }): void {
  const type = typeof event?.type === 'string' ? event.type : ''
  if (!type) return
  if (type === 'job.done' || type.endsWith('.finished') || type.endsWith('.done')) {
    pushInBackground('calib', '校准作业收尾')
  }
}

let service: CalibJobService | null = null
let hostClient: CalibHostClient | null = null
let settingsV3 = false

/** v3 flag：设置 calib.agentV3 或环境变量 VT_CALIB_AGENT_V3=1；缺省关（v2 行为不变）。 */
export async function refreshCalibV3Flag(): Promise<void> {
  try {
    const result = await getSettings()
    settingsV3 = result.ok && result.snapshot ? result.snapshot.calib?.agentV3 === true : false
  } catch {
    settingsV3 = false
  }
}
void refreshCalibV3Flag()

function hostEnabled(): boolean {
  // 正确率优先：AI 校准默认走 Host（带 kb/web 证据工具），只有显式关闭才退回本地单发。
  return (process.env.VT_CALIB_HOST ?? '').trim() !== '0'
}

/** v3 谱系面板仍由 calib.agentV3 控制（与作业执行解耦，避免面板突然冒出来）。 */
function lineageUiEnabled(): boolean {
  return (process.env.VT_CALIB_AGENT_V3 ?? '').trim() === '1' || settingsV3
}
let lastFlagPrime = 0

/**
 * 校准的「思考模式 / 思考强度」以设置页 settings.json 为准：
 * 旧 config.json 的 calib 段同样是迁移残留，读它等于读出厂默认值。
 */
export function readCalibThinkingPrefs(): { thinking: boolean; effort: string } {
  const fallback = (() => {
    try {
      const dir = process.env.VT_CALIB_LLM_DATA_DIR || ''
      const file = dir ? path.join(dir, 'ai_config.json') : ''
      if (file && fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { calib_thinking?: boolean; calib_reasoning_effort?: string }
        return {
          thinking: raw.calib_thinking !== false,
          effort: typeof raw.calib_reasoning_effort === 'string' ? raw.calib_reasoning_effort : 'medium'
        }
      }
    } catch {
      // 读不到就走设置页
    }
    return { thinking: true, effort: 'medium' }
  })()
  try {
    const file = path.join(app.getPath('userData'), 'settings.json')
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        calib?: { thinking?: boolean; reasoningEffort?: string }
      }
      const thinking = typeof raw.calib?.thinking === 'boolean' ? raw.calib.thinking : fallback.thinking
      const effort = typeof raw.calib?.reasoningEffort === 'string' ? raw.calib.reasoningEffort : fallback.effort
      return { thinking, effort }
    }
  } catch {
    // 设置不可读时用 Python 侧配置
  }
  return fallback
}

/**
 * 校准 LLM 调用的进程环境：单次输出上限按「手动覆盖 > 自动匹配当前文本模型最大输出」解析
 * （VT_CALIB_LLM_MAX_TOKENS 环境变量仍可作门禁覆盖口），上限 512–1048576。
 */
function calibLlmEnv(): NodeJS.ProcessEnv {
  let maxTokens = 16_384
  try {
    maxTokens = resolveCalibMaxOutputTokens({ env: process.env })
  } catch {
    // 配置读不到时用兜底默认值，不伪造用户设置
  }
  const prefs = readCalibThinkingPrefs()
  let effort = prefs.effort
  try {
    const ai = readSettingsStore().ai
    // 按当前文本模型官方文档（或自定义规则）映射成 API 真正接受的 reasoning_effort，避免旧 Python 链路丢档位或被端点拒绝。
    effort = resolveRequestedEffort(ai.textModel, prefs.effort, ai.baseUrl, readCustomReasoningEffort()) ?? ''
  } catch {
    // 读不到模型配置时沿用原始设置值，由 Python 侧按支持集合决定是否下发
  }
  return {
    ...process.env,
    VT_CALIB_LLM_MAX_TOKENS: String(maxTokens),
    // 旧名保留兼容，同时写入 readCalibAiRoles 读取的新名，避免桌面设置“写了不生效”。
    VT_CALIB_LLM_THINKING: prefs.thinking ? '1' : '0',
    VT_CALIB_LLM_EFFORT: effort,
    VT_CALIB_THINKING: prefs.thinking ? '1' : '0',
    VT_CALIB_REASONING_EFFORT: effort
  }
}

/** 命令入口先确保 flag 新鲜（设置补丁后无需重启；TTL 5s 节流）。 */
async function ensureFlagFresh(): Promise<void> {
  if (Date.now() - lastFlagPrime > 5000) {
    lastFlagPrime = Date.now()
    await refreshCalibV3Flag()
  }
}

function ensureHostClient(): CalibHostClient | null {
  if (!hostEnabled()) return null
  if (hostClient) return hostClient
  const supervisor = configureAgentHost()
  if (!supervisor) return null
  hostClient = new CalibHostClient(
    {
      requestRpc: (method, params, timeoutMs) => supervisor.requestRpc(method, params, timeoutMs),
      subscribe: onAgentHostEvent
    },
    (event) => {
      service?.applyHostEvent(event)
      noteCalibEvent(event as { type?: string })
      emitToRenderer(IPC_EVENTS.calibAgentEvent, event)
    }
  )
  return hostClient
}

function envPositiveInt(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** 从 userData/settings.json 读取分块默认值，回落到 80/12000（不再硬编码 40/6000）。 */
function readCalibChunkDefaults(): { chunkCues: number; maxChars: number } {
  try {
    const file = path.join(app.getPath('userData'), 'settings.json')
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        calib?: { chunkCues?: number; maxChars?: number }
      }
      const chunkCues = Number(raw.calib?.chunkCues)
      const maxChars = Number(raw.calib?.maxChars)
      return {
        chunkCues: Number.isFinite(chunkCues) && chunkCues >= 20 ? Math.min(1000, Math.round(chunkCues)) : 80,
        maxChars: Number.isFinite(maxChars) && maxChars >= 1000 ? Math.min(200000, Math.round(maxChars)) : 12000
      }
    }
  } catch {
    // 读不到时使用优化默认值
  }
  return { chunkCues: 80, maxChars: 12000 }
}

export { findCompanionMediaPath, parseCalibClusterMembers }

export function readCalibClusterConfig(): {
  enabled: boolean
  rounds: number
  subModel: string
  maxConcurrency: number
  members: Array<{ role: string; name: string; baseUrl: string; apiKey: string; model: string }>
} {
  try {
    const advanced = getConfig().calibAdvanced
    const enabled = Boolean(advanced?.clusterEnabled)
    const rounds = Math.max(0, Math.min(5, Number(advanced?.clusterRounds) || 0))
    const subModel = String(advanced?.clusterSubModel ?? '').trim()
    const maxConcurrency = clampCalibClusterConcurrency(advanced?.clusterMaxConcurrency)
    return {
      enabled,
      rounds,
      subModel,
      maxConcurrency,
      members: parseCalibClusterMembers(String(advanced?.clusterMembers ?? ''))
    }
  } catch {
    return { enabled: false, rounds: 0, subModel: '', maxConcurrency: 0, members: [] }
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** 读取设置页当前 ASR/视觉后端（含密钥，仅内存传给 Host，由 Host 注入 Python env，不落报告）。 */
export function readHostMediaBackendConfig(): CalibHostMediaConfig | undefined {
  try {
    const file = path.join(app.getPath('userData'), 'settings.json')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      ai?: Record<string, unknown>
      asr?: Record<string, unknown>
    }
    const ai = raw.ai ?? {}
    const asr = raw.asr ?? {}
    const config: CalibHostMediaConfig = {}
    const asrConfig: NonNullable<CalibHostMediaConfig['asr']> = {}
    for (const key of ['mode', 'baseUrl', 'model', 'protocol', 'language', 'prompt', 'localModel', 'localModelDir'] as const) {
      const value = typeof asr[key] === 'string' ? asr[key].trim() : ''
      if (value) asrConfig[key] = value
    }
    const asrSecret = typeof asr.secret === 'string' ? asr.secret.trim() : ''
    const aiSecret = typeof ai.secret === 'string' ? ai.secret.trim() : ''
    const asrBase = typeof asr.baseUrl === 'string' ? asr.baseUrl.trim() : ''
    const aiBase = typeof ai.baseUrl === 'string' ? ai.baseUrl.trim() : ''
    if (asrSecret) asrConfig.secret = asrSecret
    else if (aiSecret && (!asrBase || hostOf(asrBase) === hostOf(aiBase))) asrConfig.secret = aiSecret
    if (Object.keys(asrConfig).length) config.asr = asrConfig
    const visionConfig: NonNullable<CalibHostMediaConfig['vision']> = {}
    const aiBaseUrl = aiBase
    const visionModel = typeof ai.visionModel === 'string' ? ai.visionModel.trim() : ''
    if (aiBaseUrl) visionConfig.baseUrl = aiBaseUrl
    if (visionModel) visionConfig.model = visionModel
    if (aiSecret) visionConfig.secret = aiSecret
    if (Object.keys(visionConfig).length) config.vision = visionConfig
    return Object.keys(config).length ? config : undefined
  } catch {
    return undefined
  }
}

export function readCalibMediaConfig(sourcePath: string): {
  mediaEnabled: boolean
  mediaPath?: string
  mediaConfig?: CalibHostMediaConfig
} {
  try {
    const enabled = Boolean(getConfig().calibAdvanced?.mediaEnabled)
    if (!enabled) return { mediaEnabled: false }
    const mediaPath = findCompanionMediaPath(sourcePath)
    const mediaConfig = readHostMediaBackendConfig()
    return { mediaEnabled: true, ...(mediaPath ? { mediaPath } : {}), ...(mediaConfig ? { mediaConfig } : {}) }
  } catch {
    return { mediaEnabled: false }
  }
}

function buildHostProposer(): CalibHostProposerParams {
  const kind = (process.env.VT_CALIB_PROPOSER_KIND ?? 'agent').trim().toLowerCase()
  if (kind === 'noop' || kind === 'marker') return { kind }
  const paths = runtime()
  const pythonRoot = discoverPythonRoot({ appPath: app.getAppPath() })
  const settings = resolveCalibLlmSettings({
    pythonRoot,
    env: calibLlmEnv(),
    pythonExe: paths.pythonExe,
    pythonArgsPrefix: paths.pythonArgsPrefix,
    serverPath: paths.serverPath
  })
  const { roles, error } = readCalibAiRoles({ env: calibLlmEnv() })
  return {
    kind: 'agent',
    style: settings.style,
    ai: { roles },
    customReasoningEffort: readCustomReasoningEffort(),
    contextTokens: readCalibContextTokens({ env: process.env }),
    singleShot: process.env.VT_CALIB_SINGLE_SHOT !== '0',
    ...(error ? { configError: error } : {})
  }
}

function runtime() {
  return resolveCalibRuntime({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    cwd: process.cwd()
  })
}

/**
 * 日志里的模型名必须等于「真正被调用的模型」：
 * 桥接读的是 <pythonRoot>/data/ai_config.json，旧 config.json 里的 ai 段早已迁移、
 * 只剩默认值（glm-4.7-flash），拿它当标签会让日志报出一个根本没被用的模型。
 */
export function resolveCalibModelLabel(pythonRoot: string | null): string {
  // 数据根收口后 ai_config.json 在 <VT_DATA_ROOT>\data；引擎根只是旧布局兜底。
  const dirs = [
    process.env.VT_CALIB_LLM_DATA_DIR,
    path.join(programRoot(), 'data'),
    pythonRoot ? path.join(pythonRoot, 'data') : ''
  ]
  for (const dir of dirs) {
    if (!dir) continue
    try {
      const file = path.join(dir, 'ai_config.json')
      if (!fs.existsSync(file)) continue
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { model?: string }
      if (raw.model && raw.model.trim()) return raw.model.trim()
    } catch {
      // 读不到就继续往下找，不编造模型名
    }
  }
  try {
    const file = path.join(app.getPath('userData'), 'settings.json')
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { ai?: { textModel?: string } }
      const model = raw.ai?.textModel?.trim()
      if (model) return model
    }
  } catch {
    // settings.json 不可读时保持空字符串，日志退化为「模型调用」
  }
  return ''
}

/** Main 单例；作业根放 userData，测试/CLI 环境退回临时目录。 */
function calibWorkRoot(): string {
  try {
    return path.join(app.getPath('userData'), 'calib-jobs')
  } catch {
    return path.join(os.tmpdir(), 'vt-calib-jobs')
  }
}

export function getCalibJobService(): CalibJobService {
  if (service) return service
  const verified = verifyCalibRuntime({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    cwd: process.cwd()
  })
  if (!verified.ok) throw new Error(`Python 运行时完整性校验失败：${verified.errors.join('；')}`)
  const workRoot = calibWorkRoot()
  const paths = runtime()
  const pythonRoot = discoverPythonRoot({ appPath: app.getAppPath() })
  try {
    // 只给日志用：PROPOSE 行要能显示到底是哪个模型在干活（以桥接真实读取的配置为准）。
    const model = resolveCalibModelLabel(pythonRoot)
    if (model) process.env.VT_CALIB_MODEL_LABEL = model
  } catch {
    // 配置缺失时日志退化为「模型调用」，不影响作业。
  }
  const forceLocal = (process.env.VT_CALIB_FORCE_LOCAL_LLM ?? '').trim() === '1'
  service = new CalibJobService({
    workRoot,
    serverPath: paths.serverPath,
    pythonExe: paths.pythonExe,
    pythonArgsPrefix: paths.pythonArgsPrefix,
    // 知识库/ai_config 都在 Python 数据根里（data_dir 指针指向它），不传就只能 0 命中。
    ...(pythonRoot ? { dataDir: path.join(pythonRoot, 'data'), pythonRoot } : {}),
    host: forceLocal ? undefined : (ensureHostClient() ?? undefined),
    hostProposer: buildHostProposer,
    hostCluster: () => {
      const cluster = readCalibClusterConfig()
      return cluster.enabled ? cluster : undefined
    },
    hostMedia: (sourcePath) => readCalibMediaConfig(sourcePath),
    // 只有真实 AI 提议才强制 Host；noop/marker 门禁与 VT_CALIB_FORCE_LOCAL_LLM=1 不强制。
    requireHost:
      (process.env.VT_CALIB_PROPOSER_KIND ?? 'agent').trim().toLowerCase() === 'agent' &&
      !forceLocal,
    createProposer: () => {
      // CI/门禁口：与 Host 路径同口径的 marker/noop；生产缺省 agent 走真实 LLM 桥接。
      const kind = (process.env.VT_CALIB_PROPOSER_KIND ?? 'agent').trim().toLowerCase()
      if (kind === 'noop') return new NoopProposer()
      if (kind === 'marker') return new MarkerProposer()
      return createCalibProposer({
        pythonRoot,
        env: calibLlmEnv(),
        pythonExe: paths.pythonExe,
        pythonArgsPrefix: paths.pythonArgsPrefix,
        serverPath: paths.serverPath
      })
    },
    onEvent: (event) => {
      noteCalibEvent(event as { type?: string })
      emitToRenderer(IPC_EVENTS.calibAgentEvent, event)
    }
  })
  // 思考链：模型回包里的 reasoning 直接进作业事件流，面板按 [思考] 逐条打印。
  setCalibReasoningSink((payload) => service?.noteReasoning(payload))
  return service
}

export async function handleCalibAgentCommand(command: CalibAgentCommand): Promise<CalibAgentCommandResult> {
  try {
    await ensureFlagFresh()
    switch (command.action) {
      case 'resolve':
      case 'lineage':
      case 'lineageStatus':
      case 'lineageResume':
      case 'lineageCancel':
      case 'summary':
      case 'forceRerun':
        return await handleLineageCommand(command)
      default:
        break
    }
    const jobs = getCalibJobService()
    switch (command.action) {
      case 'start':
        return { ok: true, job: jobs.start(command) }
      case 'cancel':
        return { ok: true, job: jobs.cancel(command.jobId) }
      case 'resume':
        return { ok: true, job: jobs.resume(command.jobId) }
      case 'status': {
        const result = jobs.status(command.jobId)
        return Array.isArray(result) ? { ok: true, jobs: result } : { ok: true, job: result }
      }
      default:
        return { ok: false, error: '未知作业命令' }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** v3 W7：谱系命令全部经 Host RPC；flag 关 / Host 不可用 ⇒ 显式回退提示（v2 链路不受影响）。 */
async function handleLineageCommand(command: CalibAgentCommand): Promise<CalibAgentCommandResult> {
  if (!lineageUiEnabled()) return { ok: false, error: '谱系三轮面板未开启（请在「设置 → 字幕引擎与校准」开启），作业执行不受影响' }
  const client = ensureHostClient()
  if (!client) return { ok: false, error: 'calib_agent_v3 未启用或 Host 不可用（已回退 v2 链路）' }
  const workRoot = calibWorkRoot()
  switch (command.action) {
    case 'resolve': {
      const lineage = await client.lineageResolve({ sourcePath: command.sourcePath, mode: command.mode, workRoot })
      return { ok: true, lineage: lineage as CalibLineageView }
    }
    case 'lineage':
    case 'forceRerun': {
      const paths = runtime()
      const clusterCfg = readCalibClusterConfig()
      const mediaCfg = readCalibMediaConfig(command.sourcePath)
      const chunkDefaults = readCalibChunkDefaults()
      const lineageParams: Record<string, unknown> = {
        sourcePath: command.sourcePath,
        mode: command.mode,
        workRoot,
        python: { exe: paths.pythonExe, argsPrefix: paths.pythonArgsPrefix, serverPath: paths.serverPath },
        proposer: buildHostProposer(),
        maxCues: envPositiveInt('VT_CALIB_MAX_CUES', chunkDefaults.chunkCues),
        maxChars: envPositiveInt('VT_CALIB_MAX_CHARS', chunkDefaults.maxChars),
        ...(clusterCfg.enabled ? { cluster: clusterCfg } : {}),
        ...mediaCfg,
        ...(command.action === 'forceRerun' ? { forced: true, round: command.round } : {}),
        ...(command.action === 'lineage'
          ? { forced: command.forced, round: command.round, resume: command.resume, stopAfter: command.stopAfter }
          : {})
      }
      const lineage = await client.lineageStart(lineageParams as unknown as Parameters<typeof client.lineageStart>[0])
      return { ok: true, lineage: lineage as CalibLineageView }
    }
    case 'lineageStatus':
      return { ok: true, lineage: (await client.lineageStatus(command.lineageId)) as CalibLineageView }
    case 'lineageResume':
      return { ok: true, lineage: (await client.lineageResume(command.lineageId)) as CalibLineageView }
    case 'lineageCancel':
      return { ok: true, lineage: (await client.lineageCancel(command.lineageId)) as CalibLineageView }
    case 'summary': {
      const status = await client.lineageStatus(command.lineageId)
      const done = status.rounds.filter((round) => round.round === 'SUMMARY' && round.status === 'done').pop()
      if (!done?.outPath || !fs.existsSync(done.outPath)) return { ok: false, error: '该谱系尚无总结产物' }
      const doc = JSON.parse(fs.readFileSync(done.outPath, 'utf8')) as Omit<CalibSummaryView, 'path'>
      return { ok: true, summary: { ...doc, path: done.outPath } }
    }
    default:
      return { ok: false, error: '未知谱系命令' }
  }
}
