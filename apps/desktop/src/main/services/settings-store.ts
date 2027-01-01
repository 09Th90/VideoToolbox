
/**
 * 原生设置存储：设置服务分区（ai / asr / calib / dirs / dataRoot）的唯一真源。
 *
 * 设计约束：
 * - 只持久化设置服务拥有的分区；其它分区仍归 config.json（见 services/config.ts 的 ownership 守卫）。
 * - 密钥只存在本文件里，绝不出现在 get 返回的快照中（快照只给 configured + 掩码）。
 * - 写入口只接受 canonical 字段（secret / canonical 协议 / canonical 校准值）；
 *   旧磁盘别名只在 merge() 读取时迁移一次，写回统一为 canonical。
 * - 写入是原子的（tmp + rename），失败时不改动旧文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import * as electron from 'electron'
import { DEFAULT_CONFIG } from '../../shared/defaults'
import {
  migrateAsrProtocol,
  migrateCalibEffort,
  migrateCalibStyle
} from '../../shared/settings-schema'
import type { AiDiscoveredRecord } from '../../shared/contracts/settings'

interface AppLike {
  getPath(name: 'userData'): string
}

function electronApp(): AppLike | null {
  try {
    const app = electron.app as unknown as AppLike | undefined
    return app && typeof app.getPath === 'function' ? app : null
  } catch {
    return null
  }
}

/** 与 config.json 同目录，便于整体备份/迁移。 */
export function settingsStorePath(): string {
  const app = electronApp()
  if (app) return path.join(app.getPath('userData'), 'settings.json')
  return path.join(process.cwd(), 'settings.local.json')
}

export interface StoredAi {
  enabled: boolean
  baseUrl: string
  textModel: string
  visionModel: string
  secret: string
  /** 上下文窗口手动覆盖（tokens）；0 = 自动识别（ZCode 化 M1）。 */
  contextTokens: number
  /** 最近一次模型发现快照；只由 writeAiDiscovered 写入，patch 不接受。 */
  discovered: AiDiscoveredRecord | null
}

export interface StoredAsr {
  mode: 'service' | 'local'
  baseUrl: string
  model: string
  prompt: string
  protocol: string
  language: string
  diarize: boolean
  separate: boolean
  localModel: string
  localModelDir: string
  secret: string
}

export interface StoredCalib {
  chunkCues: number
  maxChars: number
  style: string
  thinking: boolean
  webEnabled: boolean
  reasoningEffort: string
  /** 旧 v3 谱系面板开关（保留字段兼容旧盘，不再影响 Hermes 校准）。 */
  agentV3: boolean
  modeKey: string
  mediaEnabled: boolean
  clusterEnabled: boolean
  clusterModels: string[]
  /** 校准页运行选项（持久化）。 */
  fixEn: boolean
  report: boolean
  statsOnly: boolean
}

export interface StoredHermes {
  enabled: boolean
  backgroundReview: boolean
}

export interface StoredSettings {
  version: 1
  ai: StoredAi
  asr: StoredAsr
  calib: StoredCalib
  hermes: StoredHermes
  dirs: { download: string; dataRoot: string }
}

export const MAX_CLUSTER_MODELS = 8

/** 集群成员模型归一：支持数组或逗号/换行/分号分隔字符串，去空去重并限制最多 8 个。 */
export function normalizeClusterModels(value: unknown): string[] {
  let raw: string[] = []
  if (Array.isArray(value)) raw = value.map((item) => String(item ?? ''))
  else if (typeof value === 'string') raw = value.split(/[\n,，;；]+/)
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const name = item.trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= MAX_CLUSTER_MODELS) break
  }
  return out
}

const CALIB_DEFAULTS = {
  chunkCues: 400,
  maxChars: 60000,
  style: '',
  thinking: true,
  webEnabled: true,
  reasoningEffort: 'high',
  agentV3: false,
  modeKey: 'bi',
  mediaEnabled: false,
  clusterEnabled: false,
  fixEn: false,
  report: true,
  statsOnly: false
} as const

const HERMES_DEFAULTS = {
  enabled: true,
  backgroundReview: true
} as const

function defaults(): StoredSettings {
  const { ai, asr, dirs } = DEFAULT_CONFIG
  return {
    version: 1,
    ai: {
      enabled: ai.enabled,
      baseUrl: ai.baseUrl,
      textModel: ai.textModel,
      visionModel: ai.visionModel,
      secret: '',
      contextTokens: 0,
      discovered: null
    },
    asr: {
      mode: asr.mode,
      baseUrl: asr.baseUrl,
      model: asr.model,
      prompt: asr.prompt,
      protocol: asr.protocol,
      language: asr.language,
      diarize: true,
      separate: false,
      localModel: asr.localModel,
      localModelDir: asr.localModelDir,
      secret: ''
    },
    calib: {
      chunkCues: CALIB_DEFAULTS.chunkCues,
      maxChars: CALIB_DEFAULTS.maxChars,
      style: CALIB_DEFAULTS.style,
      thinking: CALIB_DEFAULTS.thinking,
      webEnabled: CALIB_DEFAULTS.webEnabled,
      reasoningEffort: CALIB_DEFAULTS.reasoningEffort,
      agentV3: CALIB_DEFAULTS.agentV3,
      modeKey: CALIB_DEFAULTS.modeKey,
      mediaEnabled: CALIB_DEFAULTS.mediaEnabled,
      clusterEnabled: CALIB_DEFAULTS.clusterEnabled,
      clusterModels: [],
      fixEn: CALIB_DEFAULTS.fixEn,
      report: CALIB_DEFAULTS.report,
      statsOnly: CALIB_DEFAULTS.statsOnly
    },
    hermes: { ...HERMES_DEFAULTS },
    dirs: { download: dirs.download, dataRoot: dirs.dataRoot }
  }
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function int(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) ? value : fallback
}

/** 发现快照收窄：形状非法整体丢弃（null），models 逐条过滤，绝不把脏数据带进快照。 */
export function sanitizeAiDiscovered(value: unknown): AiDiscoveredRecord | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const model = str(raw.model, '')
  const contextTokens = int(raw.contextTokens, 0)
  const source = raw.source === 'endpoint' || raw.source === 'fallback' ? raw.source : null
  if (!model || contextTokens <= 0 || !source) return null
  const efforts = Array.isArray(raw.efforts)
    ? raw.efforts.filter((item): item is string => typeof item === 'string')
    : []
  const models = Array.isArray(raw.models)
    ? raw.models
        .map((item) => {
          if (!item || typeof item !== 'object') return null
          const entry = item as Record<string, unknown>
          const id = str(entry.id, '')
          if (!id) return null
          const contextWindow = int(entry.contextWindow, 0)
          const maxOutputTokens = int(entry.maxOutputTokens, 0)
          const entryEfforts = Array.isArray(entry.efforts)
            ? entry.efforts.filter((level): level is string => typeof level === 'string')
            : []
          return {
            id,
            ...(contextWindow > 0 ? { contextWindow } : {}),
            ...(maxOutputTokens > 0 ? { maxOutputTokens } : {}),
            ...(entryEfforts.length ? { efforts: entryEfforts } : {})
          }
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
    : []
  return { model, contextTokens, efforts, source, at: str(raw.at, ''), models }
}

function merge(base: StoredSettings, saved: unknown): StoredSettings {
  if (!saved || typeof saved !== 'object') return base
  const raw = saved as Record<string, unknown>
  const ai = (raw.ai ?? {}) as Record<string, unknown>
  const asr = (raw.asr ?? {}) as Record<string, unknown>
  const calib = (raw.calib ?? {}) as Record<string, unknown>
  const hermes = (raw.hermes ?? {}) as Record<string, unknown>
  const dirs = (raw.dirs ?? {}) as Record<string, unknown>
  // 旧盘密钥别名 key 只在读取迁移时接受；新写入只认 secret。
  const legacyAiSecret = typeof ai.key === 'string' ? ai.key : ''
  const legacyAsrSecret = typeof asr.key === 'string' ? asr.key : ''
  const protocol = migrateAsrProtocol(asr.protocol) ?? migrateAsrProtocol(base.asr.protocol) ?? 'auto'
  const style = migrateCalibStyle(calib.style) ?? base.calib.style
  const effort = migrateCalibEffort(calib.reasoningEffort) ?? base.calib.reasoningEffort
  const modeKey = str(calib.modeKey, base.calib.modeKey).trim() || base.calib.modeKey
  return {
    version: 1,
    ai: {
      enabled: bool(ai.enabled, base.ai.enabled),
      baseUrl: str(ai.baseUrl, base.ai.baseUrl),
      textModel: str(ai.textModel, base.ai.textModel),
      visionModel: str(ai.visionModel, base.ai.visionModel),
      secret: str(ai.secret, legacyAiSecret),
      contextTokens: int(ai.contextTokens, base.ai.contextTokens),
      discovered: sanitizeAiDiscovered(ai.discovered)
    },
    asr: {
      mode: asr.mode === 'local' || asr.mode === 'service' ? asr.mode : base.asr.mode,
      baseUrl: str(asr.baseUrl, base.asr.baseUrl),
      model: str(asr.model, base.asr.model),
      prompt: str(asr.prompt, base.asr.prompt),
      protocol,
      language: str(asr.language, base.asr.language),
      diarize: bool(asr.diarize, base.asr.diarize),
      separate: bool(asr.separate, base.asr.separate),
      localModel: str(asr.localModel, base.asr.localModel),
      localModelDir: str(asr.localModelDir, base.asr.localModelDir),
      secret: str(asr.secret, legacyAsrSecret)
    },
    calib: {
      chunkCues: int(calib.chunkCues, base.calib.chunkCues),
      maxChars: int(calib.maxChars, base.calib.maxChars),
      style,
      thinking: bool(calib.thinking, base.calib.thinking),
      webEnabled: bool(calib.webEnabled, base.calib.webEnabled),
      reasoningEffort: effort,
      agentV3: bool(calib.agentV3, base.calib.agentV3),
      modeKey,
      mediaEnabled: bool(calib.mediaEnabled, base.calib.mediaEnabled),
      clusterEnabled: bool(calib.clusterEnabled, base.calib.clusterEnabled),
      clusterModels: 'clusterModels' in calib ? normalizeClusterModels(calib.clusterModels) : [...base.calib.clusterModels],
      fixEn: bool(calib.fixEn, base.calib.fixEn),
      report: bool(calib.report, base.calib.report),
      statsOnly: bool(calib.statsOnly, base.calib.statsOnly)
    },
    hermes: {
      // CL-5 硬切后无其他校准后端：历史 settings.json 里的 enabled=false 不再阻断内核，统一归一为 true。
      enabled: true,
      backgroundReview: bool(hermes.backgroundReview, base.hermes.backgroundReview)
    },
    dirs: {
      download: str(dirs.download, base.dirs.download),
      dataRoot: str(dirs.dataRoot, base.dirs.dataRoot)
    }
  }
}

let cache: StoredSettings | null = null

export function readSettingsStore(): StoredSettings {
  if (cache) return JSON.parse(JSON.stringify(cache)) as StoredSettings
  let saved: unknown = null
  try {
    const file = settingsStorePath()
    if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
  } catch {
    saved = null
  }
  cache = merge(defaults(), saved)
  return JSON.parse(JSON.stringify(cache)) as StoredSettings
}

export class SettingsStoreWriteError extends Error {
  readonly code = 'settings-write-failed'

  constructor(message: string) {
    super(message)
    this.name = 'SettingsStoreWriteError'
  }
}

function writeSettingsStore(next: StoredSettings): void {
  const file = settingsStorePath()
  const tmp = `${file}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    } catch {
      /* 清理失败不覆盖原始错误 */
    }
    throw new SettingsStoreWriteError(`设置写入失败：${(error as Error).message}`)
  }
  cache = next
}

export function resetSettingsStore(): StoredSettings {
  cache = defaults()
  writeSettingsStore(cache)
  return readSettingsStore()
}

/** 单元测试切换 cwd 后强制重新读盘（生产不需要调用）。 */
export function invalidateSettingsStore(): void {
  cache = null
}

function dirState(target: string): { exists: boolean; writable: boolean } {
  if (!target) return { exists: false, writable: false }
  try {
    const stat = fs.statSync(target)
    if (!stat.isDirectory()) return { exists: false, writable: false }
    fs.accessSync(target, fs.constants.W_OK)
    return { exists: true, writable: true }
  } catch {
    return { exists: false, writable: false }
  }
}

/** 设置页的「留空 = 用默认」：下载目录留空时回落到软件默认目录（软件目录 / 原片）。 */
function effectiveDownloadDir(stored: StoredSettings): string {
  if (stored.dirs.download) return stored.dirs.download
  return DEFAULT_CONFIG.dirs.download || process.cwd()
}

/**
 * 生成内部快照载荷，供 settings.ts 收窄成只读视图。
 * 注意：secret 只以 boolean 形式出现，明文不进载荷。
 */
export function settingsStorePayload(): {
  settings: Record<string, unknown>
  capabilities: Record<string, unknown>
  secretActions: Record<string, string>
} {
  const stored = readSettingsStore()
  const download = effectiveDownloadDir(stored)
  const downloadState = dirState(download)
  const dataRoot = stored.dirs.dataRoot
  const dataRootState = dataRoot ? dirState(dataRoot) : { exists: true, writable: true }

  const settings = {
    ai: {
      enabled: stored.ai.enabled,
      baseUrl: stored.ai.baseUrl,
      textModel: stored.ai.textModel,
      visionModel: stored.ai.visionModel,
      secretConfigured: stored.ai.secret.length > 0,
      contextTokens: stored.ai.contextTokens,
      discovered: stored.ai.discovered
    },
    asr: {
      mode: stored.asr.mode,
      baseUrl: stored.asr.baseUrl,
      model: stored.asr.model,
      prompt: stored.asr.prompt,
      protocol: stored.asr.protocol,
      language: stored.asr.language,
      diarize: stored.asr.diarize,
      separate: stored.asr.separate,
      localModel: stored.asr.localModel,
      localModelDir: stored.asr.localModelDir,
      secretConfigured: stored.asr.secret.length > 0,
      configured: stored.asr.secret.length > 0,
      ready: stored.asr.secret.length > 0 && stored.asr.baseUrl.length > 0
    },
    calib: { ...stored.calib, clusterModels: [...stored.calib.clusterModels] },
    hermes: { ...stored.hermes },
    dirs: {
      download,
      downloadConfigured: stored.dirs.download.length > 0,
      downloadDefault: DEFAULT_CONFIG.dirs.download,
      downloadExists: downloadState.exists,
      downloadWritable: downloadState.writable
    },
    dataRoot: {
      current: dataRoot,
      pending: '',
      isDefault: dataRoot.length === 0,
      source: 'settings-store',
      restartRequired: false,
      writable: dataRootState.writable
    }
  }

  const capabilities = {
    ai: { configured: stored.ai.secret.length > 0, enabled: stored.ai.enabled },
    asr: { configured: stored.asr.secret.length > 0, ready: stored.asr.secret.length > 0 },
    downloadDir: { exists: downloadState.exists, writable: downloadState.writable },
    dataRoot: { writable: dataRootState.writable }
  }

  return { settings, capabilities, secretActions: {} }
}

export interface ApplyResult {
  changed: string[]
  restartRequired: boolean
  secretActions: { ai?: string; asr?: string }
  dataRootOperation?: { path: string; reset: boolean; migrate: boolean; detail: string }
}

/**
 * 应用已规范化的请求（normalizePatch 的输出）。
 * request 结构：{ai?:{...}, asr?:{...}, dirs?:{download?}, calib?:{...}, dataRoot?:{path?,migrate?,reset?}}
 */
export function applySettingsRequest(request: Record<string, unknown>): ApplyResult {
  const stored = readSettingsStore()
  const next: StoredSettings = JSON.parse(JSON.stringify(stored)) as StoredSettings
  const changed: string[] = []
  const secretActions: ApplyResult['secretActions'] = {}
  let restartRequired = false
  let dataRootOperation: ApplyResult['dataRootOperation']

  const ai = request.ai as Record<string, unknown> | undefined
  if (ai) {
    for (const field of ['enabled', 'baseUrl', 'textModel', 'visionModel', 'contextTokens'] as const) {
      if (!(field in ai)) continue
      const value = ai[field]
      if (value === undefined) continue
      ;(next.ai as unknown as Record<string, unknown>)[field] = value
      changed.push('ai.' + field)
    }
    if (typeof ai.secret === 'string' && ai.secret) {
      next.ai.secret = ai.secret
      changed.push('ai.secret')
      secretActions.ai = 'updated'
    }
    if (ai.clearSecret === true) {
      next.ai.secret = ''
      changed.push('ai.secret')
      secretActions.ai = 'cleared'
    }
    if (ai.secret === undefined && ai.clearSecret !== true) secretActions.ai = 'kept'
  }

  const asr = request.asr as Record<string, unknown> | undefined
  if (asr) {
    for (const field of [
      'mode',
      'baseUrl',
      'model',
      'prompt',
      'protocol',
      'language',
      'diarize',
      'separate',
      'localModel',
      'localModelDir'
    ] as const) {
      if (!(field in asr)) continue
      const value = asr[field]
      if (value === undefined) continue
      ;(next.asr as unknown as Record<string, unknown>)[field] = value
      changed.push('asr.' + field)
    }
    if (typeof asr.secret === 'string' && asr.secret) {
      next.asr.secret = asr.secret
      changed.push('asr.secret')
      secretActions.asr = 'updated'
    }
    if (asr.clearSecret === true) {
      next.asr.secret = ''
      changed.push('asr.secret')
      secretActions.asr = 'cleared'
    }
    if (asr.secret === undefined && asr.clearSecret !== true) secretActions.asr = 'kept'
  }

  const calib = request.calib as Record<string, unknown> | undefined
  if (calib) {
    for (const field of [
      'chunkCues',
      'maxChars',
      'style',
      'thinking',
      'webEnabled',
      'reasoningEffort',
      'agentV3',
      'modeKey',
      'mediaEnabled',
      'clusterEnabled',
      'clusterModels',
      'fixEn',
      'report',
      'statsOnly'
    ] as const) {
      if (!(field in calib)) continue
      const value = calib[field]
      if (value === undefined) continue
      ;(next.calib as unknown as Record<string, unknown>)[field] = value
      changed.push('calib.' + field)
    }
  }

  const hermes = request.hermes as Record<string, unknown> | undefined
  if (hermes) {
    for (const field of ['enabled', 'backgroundReview'] as const) {
      if (!(field in hermes)) continue
      const value = hermes[field]
      if (value === undefined) continue
      ;(next.hermes as unknown as Record<string, unknown>)[field] = field === 'enabled' ? true : value
      changed.push('hermes.' + field)
    }
  }

  const dirs = request.dirs as Record<string, unknown> | undefined
  if (dirs && typeof dirs.download === 'string' && dirs.download) {
    next.dirs.download = dirs.download
    changed.push('dirs.download')
  }

  const dataRoot = request.dataRoot as Record<string, unknown> | undefined
  if (dataRoot) {
    if (dataRoot.reset === true) {
      next.dirs.dataRoot = ''
      changed.push('dirs.dataRoot')
      restartRequired = true
      dataRootOperation = {
        path: DEFAULT_CONFIG.dirs.dataRoot || '默认数据目录',
        reset: true,
        migrate: false,
        detail: '数据根目录已恢复默认，重启后生效。'
      }
    } else if (typeof dataRoot.path === 'string' && dataRoot.path) {
      next.dirs.dataRoot = dataRoot.path
      changed.push('dirs.dataRoot')
      restartRequired = true
      dataRootOperation = {
        path: dataRoot.path,
        reset: false,
        migrate: dataRoot.migrate === true,
        detail:
          dataRoot.migrate === true
            ? '新数据根目录已保存，重启后迁移旧数据。'
            : '新数据根目录已保存，重启后生效。'
      }
    }
  }

  writeSettingsStore(next)
  return {
    changed: [...new Set(changed)],
    restartRequired,
    secretActions: Object.keys(secretActions).length ? secretActions : {},
    dataRootOperation
  }
}

/** 供原生连通测试读取明文密钥：只在主进程内使用，不进入任何 IPC 返回值。 */
export function currentSecrets(): { ai: string; asr: string } {
  const stored = readSettingsStore()
  return { ai: stored.ai.secret, asr: stored.asr.secret }
}

/**
 * 模型发现快照落盘（ZCode 化 M1）：只由 ai-discover 服务调用，
 * 不走 settings:patch（ai.discovered 为只读键），写入仍走原子 tmp + rename。
 */
export function writeAiDiscovered(record: AiDiscoveredRecord): void {
  const next = readSettingsStore()
  next.ai.discovered = record
  writeSettingsStore(next)
}
