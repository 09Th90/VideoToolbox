
/**
 * 设置服务：原生 settings-store ↔ 渲染层设置视图的适配层。
 *
 * 对外契约（与旧 Python 信封同形，渲染层无需感知实现变化）：
 *   get   → {ok:true, snapshot:{dirs,ai,asr,calib?,dataRoot?,capabilities?}}
 *   patch → {ok:true, snapshot, changed, restartRequired, secretActions?, dataRootOperation?}
 *   test  → {ok:true|false, target, message, detail, latencyMs, secretState}
 *
 * 本层负责三件事：
 * 1. 按 shared/settings-schema.ts 的 canonical 值校验设置补丁（密钥只接受 secret）；
 * 2. 把存储快照收窄为只读视图（密钥只给 configured + 固定掩码，绝不回显明文）；
 * 3. 失败一律返回可读的 {ok:false, code, error}，不伪报保存或测试成功。
 *
 * 关键语义：
 * - secret 空串 = 保留原密钥；clearSecret=true 才清除；
 * - 写入是原子的（settings-store 的 tmp + rename），非法补丁在写盘前被拒；
 * - test 的 ok 就是测试结论；失败统一 code='test-failed'，不混淆成服务异常。
 *
 * 错误语义（SettingsErrorCode）：
 *   invalid-patch   补丁不是对象 / 含未知字段 / 类型不符 / 互斥字段冲突
 *   empty-patch     补丁没有任何可提交字段
 *   invalid-target  测试目标不是 ai / asr
 *   store-corrupt   存储快照缺分区，无法安全渲染
 *   test-failed     连通测试未通过
 *   unknown         其它异常（原始消息保留，便于排障）
 */
import { DEFAULT_CONFIG } from '../../shared/defaults'
import {
  ASR_PROTOCOLS,
  CALIB_SETTINGS_EFFORTS,
  CALIB_SETTINGS_STYLES,
  isCanonicalAsrProtocol,
  isCanonicalCalibEffort,
  isCanonicalCalibStyle,
  migrateCalibEffort,
  migrateCalibStyle
} from '../../shared/settings-schema'
import type {
  AiSettingsView,
  AsrSettingsView,
  CalibSettingsView,
  DataRootOperation,
  DataRootSettingsView,
  DirsSettingsView,
  HermesSettingsView,
  SettingsCapabilities,
  SettingsErrorCode,
  SettingsGetResult,
  SettingsIssueCode,
  SettingsPatch,
  SettingsPatchResult,
  SettingsSecretAction,
  SettingsServiceInfo,
  SettingsSnapshot,
  SettingsTarget,
  SettingsTestOptions,
  SettingsTestResult
} from '../../shared/contracts/settings'
import { syncAsrToEngine } from './asr-engine-sync'
import { syncAiToEngine } from './ai-engine-sync'
import {
  applySettingsRequest,
  currentSecrets,
  normalizeClusterModels,
  MAX_CLUSTER_MODELS,
  readSettingsStore,
  sanitizeAiDiscovered,
  settingsStorePayload
} from './settings-store'

export const SECRET_MASK = '••••••••'

const MAX_ERROR_CHARS = 400
/** 连通测试可能涉及真实网络往返，单独放宽到 30s。 */
const TEST_TIMEOUT_MS = 30000

const AI_PATCH_FIELDS = [
  'enabled',
  'baseUrl',
  'textModel',
  'visionModel',
  'contextTokens',
  'secret',
  'clearSecret'
] as const
const ASR_PATCH_FIELDS = [
  'mode',
  'baseUrl',
  'model',
  'prompt',
  'protocol',
  'language',
  'diarize',
  'separate',
  'localModel',
  'localModelDir',
  'secret',
  'clearSecret'
] as const
const DIRS_PATCH_FIELDS = ['download', 'dataRoot'] as const
const DATA_ROOT_PATCH_FIELDS = ['path', 'migrate', 'reset'] as const
const CALIB_PATCH_FIELDS = [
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
] as const
const HERMES_PATCH_FIELDS = ['enabled', 'backgroundReview'] as const
const TOP_PATCH_FIELDS = ['ai', 'asr', 'dirs', 'calib', 'hermes', 'dataRoot'] as const

/** 可注入依赖：`timeoutMs` 控制原生连通测试的超时。 */
export interface SettingsServiceDeps {
  readonly timeoutMs?: number
}

/** 请求本身的校验失败（未写盘）。`code` 是渲染层使用的 SettingsErrorCode。 */
class SettingsRequestError extends Error {
  readonly code: SettingsErrorCode
  readonly issue?: SettingsIssueCode
  readonly field?: string

  constructor(
    code: SettingsErrorCode,
    message: string,
    detail: { issue?: SettingsIssueCode; field?: string } = {}
  ) {
    super(message)
    this.name = 'SettingsRequestError'
    this.code = code
    this.issue = detail.issue ?? (code === 'empty-patch' ? 'invalid-request' : 'invalid-value')
    if (detail.field) this.field = detail.field
  }
}

interface SecretIntent {
  ai?: SettingsSecretAction
  asr?: SettingsSecretAction
}

interface NormalizedPatch {
  /** 交给 settings-store 的规范请求体；密钥只在这里，不进入任何日志或返回值。 */
  request: Record<string, unknown>
  /** 视图路径，供 changed 兜底与界面定位。 */
  keys: string[]
  /** 本次补丁携带的明文密钥，仅用于脱敏，不缓存。 */
  secrets: string[]
  intent: SecretIntent
}

interface SettingsFailure {
  ok: false
  code: SettingsErrorCode
  error: string
  issue?: SettingsIssueCode
  field?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function truncate(text: string): string {
  const value = String(text || '').trim()
  return value.length > MAX_ERROR_CHARS ? value.slice(0, MAX_ERROR_CHARS) + '…' : value
}

/** 密钥脱敏：错误提示、详情与异常一律先过这里再拼给渲染层。 */
export function redactSettingsText(text: string, secrets: readonly string[]): string {
  let out = String(text || '')
  for (const secret of secrets) {
    if (!secret) continue
    const trimmed = secret.trim() || secret
    const variants = [secret, trimmed, JSON.stringify(secret).slice(1, -1)]
    for (const variant of variants) {
      if (variant) out = out.split(variant).join('***')
    }
  }
  return truncate(out)
}

function configuredState(configured: boolean): { configured: boolean; masked: string } {
  return { configured, masked: configured ? SECRET_MASK : '' }
}

/** 密钥只读状态：只认内部存储载荷的 secretConfigured。 */
function secretState(source: Record<string, unknown>): { configured: boolean; masked: string } {
  return configuredState(source.secretConfigured === true)
}

function stringField(source: Record<string, unknown>, key: string, fallback: string): string {
  const value = source[key]
  return typeof value === 'string' ? value : fallback
}

function booleanField(source: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = source[key]
  return typeof value === 'boolean' ? value : fallback
}

function asrModeField(value: unknown): AsrSettingsView['mode'] {
  return value === 'service' || value === 'local' ? value : DEFAULT_CONFIG.asr.mode
}

function sectionObject(value: unknown, name: string): Record<string, unknown> | null {
  if (value === undefined || value === null) return null
  if (!isRecord(value)) {
    throw new SettingsRequestError('invalid-patch', `设置补丁的 ${name} 分区必须是对象。`, {
      field: name
    })
  }
  if (Object.keys(value).length === 0) return null
  return value
}

function rejectUnknownFields(
  raw: Record<string, unknown>,
  section: string,
  allowed: readonly string[]
): void {
  // ASR 的 smartSplit / wordTimestamps 仍由 TS config 持有，不能静默丢弃后伪报保存。
  if (section === 'asr' && ('smartSplit' in raw || 'wordTimestamps' in raw)) {
    throw new SettingsRequestError(
      'invalid-patch',
      'asr.smartSplit / asr.wordTimestamps 仍由 TS 配置持有，未迁移到设置服务的存储层。',
      { issue: 'unknown-field', field: 'asr.smartSplit' }
    )
  }
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      throw new SettingsRequestError(
        'invalid-patch',
        `不支持的设置项：${section}.${key}。`,
        { issue: 'unknown-field', field: `${section}.${key}` }
      )
    }
  }
}

function readString(raw: Record<string, unknown>, key: string, section: string): string | undefined {
  if (!(key in raw)) return undefined
  const value = raw[key]
  if (typeof value !== 'string') {
    throw new SettingsRequestError('invalid-patch', `${section}.${key} 必须是字符串。`, {
      field: `${section}.${key}`
    })
  }
  return value
}

function readBoolean(raw: Record<string, unknown>, key: string, section: string): boolean | undefined {
  if (!(key in raw)) return undefined
  const value = raw[key]
  if (typeof value !== 'boolean') {
    throw new SettingsRequestError('invalid-patch', `${section}.${key} 必须是布尔值。`, {
      field: `${section}.${key}`
    })
  }
  return value
}

function readInteger(
  raw: Record<string, unknown>,
  key: string,
  section: string,
  min: number,
  max: number
): number | undefined {
  if (!(key in raw)) return undefined
  const value = raw[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new SettingsRequestError(
      'invalid-patch',
      `${section}.${key} 必须是 ${min}–${max} 的整数。`,
      { field: `${section}.${key}` }
    )
  }
  return value
}

/**
 * 解析密钥：只接受 canonical 字段 secret。
 * 空串 = 保留；clearSecret=true 才清除；二者同时给非空值直接拒绝。
 */
function resolveSecret(
  raw: Record<string, unknown>,
  section: 'ai' | 'asr'
): { value: string; action: SettingsSecretAction } {
  const value = readString(raw, 'secret', section) ?? ''
  const clear = readBoolean(raw, 'clearSecret', section) === true
  if (clear && value) {
    throw new SettingsRequestError(
      'invalid-patch',
      `${section}.secret 与 ${section}.clearSecret 不能同时使用。`,
      { issue: 'invalid-request', field: `${section}.secret` }
    )
  }
  return { value, action: clear ? 'cleared' : value ? 'updated' : 'kept' }
}

function normalizeAiSection(value: unknown): {
  patch: Record<string, unknown>
  keys: string[]
  secrets: string[]
  action: SettingsSecretAction
} | null {
  const raw = sectionObject(value, 'ai')
  if (!raw) return null
  rejectUnknownFields(raw, 'ai', AI_PATCH_FIELDS)

  const patch: Record<string, unknown> = {}
  const keys: string[] = []
  const secrets: string[] = []

  const enabled = readBoolean(raw, 'enabled', 'ai')
  if (enabled !== undefined) {
    patch.enabled = enabled
    keys.push('ai.enabled')
  }
  for (const field of ['baseUrl', 'textModel', 'visionModel'] as const) {
    const item = readString(raw, field, 'ai')
    if (item !== undefined) {
      patch[field] = item
      keys.push('ai.' + field)
    }
  }
  const contextTokens = readInteger(raw, 'contextTokens', 'ai', 0, 2_000_000)
  if (contextTokens !== undefined) {
    patch.contextTokens = contextTokens
    keys.push('ai.contextTokens')
  }

  const secret = resolveSecret(raw, 'ai')
  if (secret.value) {
    patch.secret = secret.value
    secrets.push(secret.value)
    keys.push('ai.secret')
  }
  if (secret.action === 'cleared') {
    patch.clearSecret = true
    keys.push('ai.secret')
  }
  if (!keys.length) return null
  return { patch, keys, secrets, action: secret.action }
}

function normalizeAsrSection(value: unknown): {
  patch: Record<string, unknown>
  keys: string[]
  secrets: string[]
  action: SettingsSecretAction
} | null {
  const raw = sectionObject(value, 'asr')
  if (!raw) return null
  rejectUnknownFields(raw, 'asr', ASR_PATCH_FIELDS)

  const patch: Record<string, unknown> = {}
  const keys: string[] = []
  const secrets: string[] = []

  if ('mode' in raw) {
    const mode = raw.mode
    if (mode !== 'service' && mode !== 'local') {
      throw new SettingsRequestError('invalid-patch', 'asr.mode 只能是 service 或 local。', {
        field: 'asr.mode'
      })
    }
    patch.mode = mode
    keys.push('asr.mode')
  }
  for (const field of ['baseUrl', 'model', 'prompt', 'language', 'localModel', 'localModelDir'] as const) {
    const item = readString(raw, field, 'asr')
    if (item !== undefined) {
      patch[field] = item
      keys.push('asr.' + field)
    }
  }
  for (const field of ['diarize', 'separate'] as const) {
    const item = readBoolean(raw, field, 'asr')
    if (item !== undefined) {
      patch[field] = item
      keys.push('asr.' + field)
    }
  }

  if ('protocol' in raw) {
    const protocol = raw.protocol
    if (!isCanonicalAsrProtocol(protocol)) {
      throw new SettingsRequestError(
        'invalid-patch',
        `asr.protocol 只能是 ${ASR_PROTOCOLS.join(' / ')}。`,
        { issue: 'invalid-value', field: 'asr.protocol' }
      )
    }
    patch.protocol = protocol
    keys.push('asr.protocol')
  }

  const secret = resolveSecret(raw, 'asr')
  if (secret.value) {
    patch.secret = secret.value
    secrets.push(secret.value)
    keys.push('asr.secret')
  }
  if (secret.action === 'cleared') {
    patch.clearSecret = true
    keys.push('asr.secret')
  }
  if (!keys.length) return null
  return { patch, keys, secrets, action: secret.action }
}

function normalizeDirsSection(value: unknown): {
  patch: Record<string, unknown>
  keys: string[]
  dataRootPath?: string
} | null {
  const raw = sectionObject(value, 'dirs')
  if (!raw) return null
  rejectUnknownFields(raw, 'dirs', DIRS_PATCH_FIELDS)

  const patch: Record<string, unknown> = {}
  const keys: string[] = []

  const download = readString(raw, 'download', 'dirs')
  if (download) {
    patch.download = download
    keys.push('dirs.download')
  }
  const dataRoot = readString(raw, 'dataRoot', 'dirs')
  if (dataRoot) keys.push('dirs.dataRoot')

  if (!keys.length) return null
  return { patch, keys, dataRootPath: dataRoot || undefined }
}

function normalizeDataRootSection(value: unknown): {
  patch: Record<string, unknown>
  keys: string[]
} | null {
  const raw = sectionObject(value, 'dataRoot')
  if (!raw) return null
  rejectUnknownFields(raw, 'dataRoot', DATA_ROOT_PATCH_FIELDS)

  const path = readString(raw, 'path', 'dataRoot')
  const migrate = readBoolean(raw, 'migrate', 'dataRoot')
  const reset = readBoolean(raw, 'reset', 'dataRoot')

  if (reset === true && path) {
    throw new SettingsRequestError('invalid-patch', 'dataRoot.reset 与 dataRoot.path 不能同时使用。', {
      issue: 'invalid-request',
      field: 'dataRoot.path'
    })
  }
  if (reset !== true && !path) {
    throw new SettingsRequestError('invalid-patch', 'dataRoot 需要 path（绝对路径）或 reset=true。', {
      field: 'dataRoot'
    })
  }

  const patch: Record<string, unknown> = {}
  if (path) patch.path = path
  if (migrate !== undefined) patch.migrate = migrate
  if (reset !== undefined) patch.reset = reset
  return { patch, keys: ['dirs.dataRoot'] }
}

/**
 * AI 校准六字段：只接受 canonical 字段值；旧存储别名在 settings-store 读取迁移层归一。
 */
function normalizeCalibSection(value: unknown): {
  patch: Record<string, unknown>
  keys: string[]
} | null {
  const raw = sectionObject(value, 'calib')
  if (!raw) return null
  rejectUnknownFields(raw, 'calib', CALIB_PATCH_FIELDS)

  const patch: Record<string, unknown> = {}
  const keys: string[] = []

  const chunkCues = readInteger(raw, 'chunkCues', 'calib', 20, 1000)
  if (chunkCues !== undefined) {
    patch.chunkCues = chunkCues
    keys.push('calib.chunkCues')
  }
  const maxChars = readInteger(raw, 'maxChars', 'calib', 1000, 200000)
  if (maxChars !== undefined) {
    patch.maxChars = maxChars
    keys.push('calib.maxChars')
  }

  if ('style' in raw) {
    const style = raw.style
    if (!isCanonicalCalibStyle(style)) {
      throw new SettingsRequestError(
        'invalid-patch',
        `calib.style 只能是 ${CALIB_SETTINGS_STYLES.map((item) => `'${item}'`).join(' / ')}。`,
        { issue: 'invalid-value', field: 'calib.style' }
      )
    }
    patch.style = style
    keys.push('calib.style')
  }

  for (const field of ['thinking', 'webEnabled', 'agentV3', 'mediaEnabled', 'clusterEnabled', 'fixEn', 'report', 'statsOnly'] as const) {
    const item = readBoolean(raw, field, 'calib')
    if (item !== undefined) {
      patch[field] = item
      keys.push('calib.' + field)
    }
  }

  if ('modeKey' in raw) {
    const modeKey = readString(raw, 'modeKey', 'calib')
    const trimmed = (modeKey ?? '').trim()
    if (!trimmed || trimmed.length > 64) {
      throw new SettingsRequestError('invalid-patch', 'calib.modeKey 必须是非空字符串（最长 64 字符）。', {
        issue: 'invalid-value',
        field: 'calib.modeKey'
      })
    }
    patch.modeKey = trimmed
    keys.push('calib.modeKey')
  }

  if ('clusterModels' in raw) {
    const rawModels = raw.clusterModels
    if (!Array.isArray(rawModels) || rawModels.some((item) => typeof item !== 'string')) {
      throw new SettingsRequestError('invalid-patch', 'calib.clusterModels 必须是字符串数组。', {
        issue: 'invalid-value',
        field: 'calib.clusterModels'
      })
    }
    const nonEmpty = rawModels.map((item) => item.trim()).filter(Boolean)
    if (nonEmpty.length > MAX_CLUSTER_MODELS) {
      throw new SettingsRequestError(
        'invalid-patch',
        `calib.clusterModels 最多 ${MAX_CLUSTER_MODELS} 个成员模型。`,
        { issue: 'invalid-value', field: 'calib.clusterModels' }
      )
    }
    patch.clusterModels = normalizeClusterModels(rawModels)
    keys.push('calib.clusterModels')
  }

  if ('reasoningEffort' in raw) {
    const effort = raw.reasoningEffort
    if (!isCanonicalCalibEffort(effort)) {
      throw new SettingsRequestError(
        'invalid-patch',
        `calib.reasoningEffort 只能是 ${CALIB_SETTINGS_EFFORTS.join(' / ')}。`,
        { issue: 'invalid-value', field: 'calib.reasoningEffort' }
      )
    }
    patch.reasoningEffort = effort
    keys.push('calib.reasoningEffort')
  }

  if (!keys.length) return null
  return { patch, keys }
}

function normalizeHermesSection(value: unknown): {
  patch: Record<string, unknown>
  keys: string[]
} | null {
  const raw = sectionObject(value, 'hermes')
  if (!raw) return null
  rejectUnknownFields(raw, 'hermes', HERMES_PATCH_FIELDS)
  const patch: Record<string, unknown> = {}
  const keys: string[] = []
  for (const field of HERMES_PATCH_FIELDS) {
    const item = readBoolean(raw, field, 'hermes')
    if (item !== undefined) {
      patch[field] = item
      keys.push('hermes.' + field)
    }
  }
  if (!keys.length) return null
  return { patch, keys }
}

/** 校验并规范化补丁；未知分区 / 未知字段 / 类型错误都直接拒绝。 */
function normalizePatch(input: unknown): NormalizedPatch {
  if (!isRecord(input)) {
    throw new SettingsRequestError('invalid-patch', '设置补丁必须是 JSON 对象。')
  }

  for (const section of Object.keys(input)) {
    if (!(TOP_PATCH_FIELDS as readonly string[]).includes(section)) {
      throw new SettingsRequestError(
        'invalid-patch',
        `设置补丁不支持分区：${section}（只允许 ai / asr / dirs / calib / hermes / dataRoot）。`,
        { issue: 'unknown-field', field: section }
      )
    }
  }

  const request: Record<string, unknown> = {}
  const keys: string[] = []
  const secrets: string[] = []
  const intent: SecretIntent = {}

  const ai = normalizeAiSection(input.ai)
  if (ai) {
    request.ai = ai.patch
    keys.push(...ai.keys)
    secrets.push(...ai.secrets)
    intent.ai = ai.action
  }

  const asr = normalizeAsrSection(input.asr)
  if (asr) {
    request.asr = asr.patch
    keys.push(...asr.keys)
    secrets.push(...asr.secrets)
    intent.asr = asr.action
  }

  const dirs = normalizeDirsSection(input.dirs)
  if (dirs) {
    request.dirs = dirs.patch
    keys.push(...dirs.keys)
  }

  const calib = normalizeCalibSection(input.calib)
  if (calib) {
    request.calib = calib.patch
    keys.push(...calib.keys)
  }

  const hermes = normalizeHermesSection(input.hermes)
  if (hermes) {
    request.hermes = hermes.patch
    keys.push(...hermes.keys)
  }

  const dataRoot = normalizeDataRootSection(input.dataRoot)
  if (dataRoot) keys.push(...dataRoot.keys)

  // dirs.dataRoot 是设置页字段，存储层使用独立的 dataRoot.path。
  let rootPath = dirs?.dataRootPath
  if (dataRoot?.patch.path) {
    const explicit = String(dataRoot.patch.path)
    if (rootPath && rootPath !== explicit) {
      throw new SettingsRequestError(
        'invalid-patch',
        'dirs.dataRoot 与 dataRoot.path 不能给出不同路径。',
        { issue: 'invalid-request', field: 'dataRoot.path' }
      )
    }
    rootPath = explicit
  }
  if (dataRoot?.patch.reset === true && rootPath) {
    throw new SettingsRequestError('invalid-patch', 'dataRoot.reset 与 dirs.dataRoot 不能同时使用。', {
      issue: 'invalid-request',
      field: 'dataRoot.path'
    })
  }
  if (dataRoot || rootPath) {
    request.dataRoot = { ...(dataRoot?.patch ?? {}), ...(rootPath ? { path: rootPath } : {}) }
  }

  const uniqueKeys = [...new Set(keys)]
  if (uniqueKeys.length === 0) {
    throw new SettingsRequestError('empty-patch', '设置补丁为空：没有可提交的字段。')
  }
  return { request, keys: uniqueKeys, secrets, intent }
}

/** 统一把内部异常收成可读失败；写入失败单列，便于界面对「保存失败」给出准确提示。 */
function failureOf(error: unknown, secrets: readonly string[] = []): SettingsFailure {
  if (error instanceof SettingsRequestError) {
    return {
      ok: false,
      code: error.code,
      error: redactSettingsText(error.message, secrets),
      issue: error.issue,
      field: error.field
    }
  }
  if (error instanceof Error && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (code === 'settings-write-failed') {
      return { ok: false, code: 'unknown', error: redactSettingsText(error.message, secrets) }
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return {
    ok: false,
    code: 'unknown',
    error: redactSettingsText('设置服务失败：' + message, secrets)
  }
}

/** 校准字段的契约默认值（不是旧 TS 默认值；缺失字段按契约回退）。 */
const CALIB_DEFAULTS: CalibSettingsView = {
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
  clusterModels: [],
  fixEn: false,
  report: true,
  statsOnly: false
}

const HERMES_DEFAULTS: HermesSettingsView = {
  enabled: true,
  backgroundReview: true
}

function viewInteger(
  raw: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const value = raw[key]
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
}

function normalizeCalibView(raw: unknown): CalibSettingsView | undefined {
  if (!isRecord(raw)) return undefined
  const style = migrateCalibStyle(raw.style)
  const effort = migrateCalibEffort(raw.reasoningEffort)
  const modeKey = stringField(raw, 'modeKey', CALIB_DEFAULTS.modeKey).trim() || CALIB_DEFAULTS.modeKey
  return {
    chunkCues: viewInteger(raw, 'chunkCues', CALIB_DEFAULTS.chunkCues, 20, 1000),
    maxChars: viewInteger(raw, 'maxChars', CALIB_DEFAULTS.maxChars, 1000, 200000),
    style: style ?? CALIB_DEFAULTS.style,
    thinking: booleanField(raw, 'thinking', CALIB_DEFAULTS.thinking),
    webEnabled: booleanField(raw, 'webEnabled', CALIB_DEFAULTS.webEnabled),
    reasoningEffort: effort ?? CALIB_DEFAULTS.reasoningEffort,
    agentV3: booleanField(raw, 'agentV3', false),
    modeKey,
    mediaEnabled: booleanField(raw, 'mediaEnabled', CALIB_DEFAULTS.mediaEnabled),
    clusterEnabled: booleanField(raw, 'clusterEnabled', CALIB_DEFAULTS.clusterEnabled),
    clusterModels: normalizeClusterModels(raw.clusterModels),
    fixEn: booleanField(raw, 'fixEn', CALIB_DEFAULTS.fixEn),
    report: booleanField(raw, 'report', CALIB_DEFAULTS.report),
    statsOnly: booleanField(raw, 'statsOnly', CALIB_DEFAULTS.statsOnly)
  }
}

function normalizeHermesView(raw: unknown): HermesSettingsView | undefined {
  if (!isRecord(raw)) return undefined
  return {
    enabled: true,
    backgroundReview: booleanField(raw, 'backgroundReview', HERMES_DEFAULTS.backgroundReview)
  }
}

function normalizeDataRoot(raw: unknown): DataRootSettingsView | undefined {
  if (!isRecord(raw)) return undefined
  return {
    current: stringField(raw, 'current', DEFAULT_CONFIG.dirs.dataRoot),
    pending: stringField(raw, 'pending', ''),
    isDefault: booleanField(raw, 'isDefault', true),
    source: stringField(raw, 'source', ''),
    apply: 'restart',
    restartRequired: booleanField(raw, 'restartRequired', false),
    writable: booleanField(raw, 'writable', false)
  }
}

function normalizeService(raw: unknown): SettingsServiceInfo | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.name !== 'string' || typeof raw.version !== 'string' || typeof raw.python !== 'string') {
    return undefined
  }
  return { name: raw.name, version: raw.version, python: raw.python }
}

function normalizeCapabilities(raw: unknown): SettingsCapabilities | undefined {
  if (!isRecord(raw)) return undefined
  const ai = raw.ai
  const asr = raw.asr
  const downloadDir = raw.downloadDir
  const dataRoot = raw.dataRoot
  if (!isRecord(ai) || !isRecord(asr) || !isRecord(downloadDir) || !isRecord(dataRoot)) {
    return undefined
  }
  return {
    ai: {
      configured: booleanField(ai, 'configured', false),
      enabled: booleanField(ai, 'enabled', false)
    },
    asr: {
      configured: booleanField(asr, 'configured', false),
      ready: booleanField(asr, 'ready', false)
    },
    downloadDir: {
      exists: booleanField(downloadDir, 'exists', false),
      writable: booleanField(downloadDir, 'writable', false)
    },
    dataRoot: { writable: booleanField(dataRoot, 'writable', false) }
  }
}

/**
 * 把存储层载荷收窄成设置页可安全使用的快照。
 * 只挑白名单字段：载荷中即便混入明文也会被丢弃。
 */
function normalizeSnapshot(raw: unknown): SettingsSnapshot | null {
  if (!isRecord(raw)) return null
  const dirsRaw = raw.dirs
  const aiRaw = raw.ai
  const asrRaw = raw.asr
  if (!isRecord(dirsRaw) || !isRecord(aiRaw) || !isRecord(asrRaw)) return null

  const dataRoot = normalizeDataRoot(raw.dataRoot)
  const downloadEffective = stringField(dirsRaw, 'download', '')
  const downloadConfigured = booleanField(dirsRaw, 'downloadConfigured', downloadEffective !== '')
  const dataRootEffective = dataRoot
    ? dataRoot.pending || (dataRoot.isDefault ? '' : dataRoot.current)
    : stringField(dirsRaw, 'dataRoot', DEFAULT_CONFIG.dirs.dataRoot)

  const dirs: DirsSettingsView = {
    // 设置页语义：留空 = 用默认目录，所以未显式配置时显示空串。
    download: downloadConfigured ? downloadEffective : '',
    dataRoot: dataRootEffective,
    downloadConfigured,
    downloadDefault: stringField(dirsRaw, 'downloadDefault', ''),
    downloadExists: booleanField(dirsRaw, 'downloadExists', false),
    downloadWritable: booleanField(dirsRaw, 'downloadWritable', false),
    downloadEffective
  }

  const aiSecret = secretState(aiRaw)
  const ai: AiSettingsView = {
    enabled: booleanField(aiRaw, 'enabled', DEFAULT_CONFIG.ai.enabled),
    secret: aiSecret,
    baseUrl: stringField(aiRaw, 'baseUrl', DEFAULT_CONFIG.ai.baseUrl),
    textModel: stringField(aiRaw, 'textModel', DEFAULT_CONFIG.ai.textModel),
    visionModel: stringField(aiRaw, 'visionModel', DEFAULT_CONFIG.ai.visionModel),
    contextTokens: viewInteger(aiRaw, 'contextTokens', 0, 0, 2_000_000),
    discovered: sanitizeAiDiscovered(aiRaw.discovered)
  }
  if (typeof aiRaw.configured === 'boolean') ai.configured = aiRaw.configured

  const asrSecret = secretState(asrRaw)
  const asr: AsrSettingsView = {
    mode: asrModeField(asrRaw.mode),
    baseUrl: stringField(asrRaw, 'baseUrl', DEFAULT_CONFIG.asr.baseUrl),
    secret: asrSecret,
    model: stringField(asrRaw, 'model', DEFAULT_CONFIG.asr.model),
    prompt: stringField(asrRaw, 'prompt', DEFAULT_CONFIG.asr.prompt),
    protocol: stringField(asrRaw, 'protocol', DEFAULT_CONFIG.asr.protocol),
    language: stringField(asrRaw, 'language', DEFAULT_CONFIG.asr.language),
    // 未迁移字段：保留默认值只为兼容设置页的旧结构，不参与写入。
    smartSplit: booleanField(asrRaw, 'smartSplit', DEFAULT_CONFIG.asr.smartSplit),
    wordTimestamps: booleanField(asrRaw, 'wordTimestamps', DEFAULT_CONFIG.asr.wordTimestamps),
    localModel: stringField(asrRaw, 'localModel', DEFAULT_CONFIG.asr.localModel),
    localModelDir: stringField(asrRaw, 'localModelDir', DEFAULT_CONFIG.asr.localModelDir),
    diarize: booleanField(asrRaw, 'diarize', DEFAULT_CONFIG.asr.diarize),
    separate: booleanField(asrRaw, 'separate', DEFAULT_CONFIG.asr.separate)
  }
  if (typeof asrRaw.configured === 'boolean') asr.configured = asrRaw.configured
  if (typeof asrRaw.ready === 'boolean') asr.ready = asrRaw.ready

  const snapshot: SettingsSnapshot = {
    dirs,
    ai,
    asr,
    source: 'python',
    fetchedAt: new Date().toISOString()
  }
  const calib = normalizeCalibView(raw.calib)
  if (calib) snapshot.calib = calib
  const hermes = normalizeHermesView(raw.hermes)
  if (hermes) snapshot.hermes = hermes
  if (dataRoot) snapshot.dataRoot = dataRoot
  return snapshot
}

/**
 * 把「刚提交的密钥意图」叠加到快照上。
 * 快照不含明文，只给出 configured + 遮罩。
 */
function withSecretIntent(snapshot: SettingsSnapshot, intent: SecretIntent): SettingsSnapshot {
  if (!intent.ai && !intent.asr) return snapshot
  const next = { ...snapshot }
  if (intent.ai && intent.ai !== 'kept') {
    const configured = intent.ai === 'updated'
    next.ai = { ...snapshot.ai, secret: configuredState(configured) }
  }
  if (intent.asr && intent.asr !== 'kept') {
    const configured = intent.asr === 'updated'
    next.asr = { ...snapshot.asr, secret: configuredState(configured) }
  }
  return next
}

/** 读取快照载荷：优先 settings，其次 config，最后接受分区直接挂在顶层的信封。 */
function snapshotFromPayload(payload: Record<string, unknown>): SettingsSnapshot | null {
  const snapshot = normalizeSnapshot(payload.settings ?? payload.config ?? payload)
  if (!snapshot) return null
  const service = normalizeService(payload.service)
  if (service) snapshot.service = service
  const capabilities = normalizeCapabilities(payload.capabilities)
  if (capabilities) snapshot.capabilities = capabilities
  return snapshot
}

function viewPath(path: string): string {
  return path === 'dataRoot.path' ? 'dirs.dataRoot' : path
}

function changedPaths(
  payload: Record<string, unknown>,
  fallback: readonly string[],
  intent: SecretIntent
): string[] {
  const raw = payload.changed
  const source =
    Array.isArray(raw) && raw.every((item) => typeof item === 'string')
      ? (raw as string[])
      : [...fallback]
  const out = source.map(viewPath)
  if (intent.ai === 'updated' || intent.ai === 'cleared') out.push('ai.secret')
  if (intent.asr === 'updated' || intent.asr === 'cleared') out.push('asr.secret')
  return [...new Set(out)]
}

function secretActionsOf(
  payload: Record<string, unknown>
): Partial<Record<SettingsTarget, SettingsSecretAction>> | undefined {
  const raw = payload.secretActions
  if (!isRecord(raw)) return undefined
  const out: Partial<Record<SettingsTarget, SettingsSecretAction>> = {}
  for (const target of ['ai', 'asr'] as const) {
    const action = raw[target]
    if (action === 'kept' || action === 'updated' || action === 'cleared') out[target] = action
  }
  return Object.keys(out).length ? out : undefined
}

function dataRootOperationOf(
  payload: Record<string, unknown>,
  secrets: readonly string[]
): DataRootOperation | undefined {
  const raw = payload.dataRootOperation
  if (!isRecord(raw)) return undefined
  if (typeof raw.path !== 'string' || !raw.path) return undefined
  return {
    path: raw.path,
    reset: booleanField(raw, 'reset', false),
    migrate: booleanField(raw, 'migrate', false),
    detail: redactSettingsText(stringField(raw, 'detail', ''), secrets)
  }
}

/** 读取 AI / ASR / 目录快照；失败返回可读错误，不抛出。 */
export async function getSettings(_deps: SettingsServiceDeps = {}): Promise<SettingsGetResult> {
  try {
    const payload: Record<string, unknown> = { ok: true, ...settingsStorePayload() }
    const snapshot = snapshotFromPayload(payload)
    if (!snapshot) {
      return {
        ok: false,
        code: 'store-corrupt',
        issue: 'invalid-request',
        error: '设置快照缺少 dirs / ai / asr 分区，无法安全渲染设置。'
      }
    }
    return { ok: true, snapshot }
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * 保存补丁：规范化 → 原子写入 settings.json → 回读快照。
 * 保存成功但快照缺失时如实给出 warning，不伪报「已生效」。
 */
export async function patchSettings(
  patch: SettingsPatch,
  _deps: SettingsServiceDeps = {}
): Promise<SettingsPatchResult> {
  let normalized: NormalizedPatch
  try {
    normalized = normalizePatch(patch)
  } catch (error) {
    return failureOf(error)
  }

  try {
    const applied = applySettingsRequest(normalized.request)
    // ASR 双写：设置页与字幕页共用的 asr 段落盘后，立即经引擎自己的
    // `settings patch` 入口下发（引擎 AI 配置 + 凭据 + 转录配置）。不做这一步，
    // 界面选「云端」而引擎仍按旧 asr_mode 跑本地——W1.3 改成 TS 原生后丢的桥。
    const engineSync = normalized.request.asr
      ? await syncAsrToEngine(readSettingsStore().asr, {
          env: process.env,
          clearSecret: applied.secretActions.asr === 'cleared'
        })
      : null
    // AI 单向下发：Python 旧链路（VideoCaptioner 翻译、媒体证据等）仍读
    // 引擎侧 AI 配置与字幕引擎槽；不下发会继续拿旧端点配新密钥撞 401。
    // 失败只告警，不推翻已保存的设置。
    const engineAiSync = normalized.request.ai
      ? await syncAiToEngine(readSettingsStore().ai, {
          env: process.env,
          clearSecret: applied.secretActions.ai === 'cleared'
        })
      : null
    const payload: Record<string, unknown> = {
      ok: true,
      ...settingsStorePayload(),
      changed: applied.changed,
      restartRequired: applied.restartRequired,
      secretActions: applied.secretActions,
      dataRootOperation: applied.dataRootOperation
    }

    let snapshot: SettingsSnapshot | undefined = snapshotFromPayload(payload) ?? undefined
    let warning: string | undefined
    if (!snapshot) {
      const refresh = await getSettings()
      if (refresh.ok && refresh.snapshot) {
        snapshot = refresh.snapshot
      } else {
        warning = '设置已保存，但重新读取失败：' + redactSettingsText(refresh.error || '未返回快照。', normalized.secrets)
      }
    }

    // 引擎同步失败不推翻「已保存」，但必须如实告诉用户这次不会按界面跑。
    if (engineSync && !engineSync.ok) {
      warning = [
        warning,
        'ASR 设置已保存，但同步到转录引擎失败：' +
          redactSettingsText(engineSync.error || '未知原因', normalized.secrets) +
          '（本次转录仍按引擎旧配置执行）'
      ]
        .filter(Boolean)
        .join('；')
    }
    if (engineAiSync && !engineAiSync.ok) {
      warning = [
        warning,
        'AI 设置已保存，但同步到引擎失败：' +
          redactSettingsText(engineAiSync.error || '未知原因', normalized.secrets) +
          '（字幕引擎翻译等旧路径仍按引擎旧配置执行）'
      ]
        .filter(Boolean)
        .join('；')
    }

    return {
      ok: true,
      snapshot: snapshot ? withSecretIntent(snapshot, normalized.intent) : undefined,
      changed: changedPaths(payload, normalized.keys, normalized.intent),
      restartRequired: booleanField(payload, 'restartRequired', false),
      secretActions: secretActionsOf(payload),
      dataRootOperation: dataRootOperationOf(payload, normalized.secrets),
      warning
    }
  } catch (error) {
    return failureOf(error, normalized.secrets)
  }
}

/** 测试草稿只允许与 target 同名的分区；空草稿表示测试已保存配置。 */
function normalizeTestDraft(
  target: SettingsTarget,
  draft: unknown
): { request: Record<string, unknown>; secrets: string[]; keys: string[] } {
  if (draft === undefined || draft === null) {
    return { request: { [target]: {} }, secrets: [], keys: [] }
  }
  if (!isRecord(draft)) {
    throw new SettingsRequestError('invalid-patch', '设置测试草稿必须是 JSON 对象。')
  }
  for (const section of Object.keys(draft)) {
    if (section !== target) {
      throw new SettingsRequestError(
        'invalid-patch',
        `设置测试草稿只允许 ${target} 分区，不能包含 ${section}。`
      )
    }
  }

  const normalized = target === 'ai' ? normalizeAiSection(draft.ai) : normalizeAsrSection(draft.asr)
  if (!normalized) return { request: { [target]: {} }, secrets: [], keys: [] }
  return {
    request: { [target]: normalized.patch },
    secrets: normalized.secrets,
    keys: normalized.keys
  }
}

/** 原生连通测试：AI 走 chat/completions 最小请求，ASR 走 /models 鉴权探测。 */
async function probeEndpoint(
  target: SettingsTarget,
  baseUrl: string,
  key: string,
  model: string,
  timeoutMs: number
): Promise<{ passed: boolean; detail: string; latencyMs: number }> {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const base = baseUrl.trim().replace(/\/+$/, '')
  try {
    if (!base) return { passed: false, detail: '接口地址为空，无法测试。', latencyMs: 0 }

    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (key) headers.authorization = `Bearer ${key}`

    const url = target === 'ai' ? `${base}/chat/completions` : `${base}/models`
    if (target === 'ai' && !model.trim()) {
      return { passed: false, detail: '文本模型为空，无法测试。', latencyMs: 0 }
    }
    const init: RequestInit =
      target === 'ai'
        ? {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: model.trim,
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: 1,
              stream: false
            }),
            signal: controller.signal
          }
        : { method: 'GET', headers, signal: controller.signal }

    const response = await fetch(url, init)
    const latencyMs = Date.now() - started
    const body = await response.text().catch(() => '')
    if (response.ok) {
      return { passed: true, detail: `HTTP ${response.status}，响应正常。`, latencyMs }
    }
    const brief = body.replace(/\s+/g, ' ').slice(0, 160)
    return {
      passed: false,
      detail: `HTTP ${response.status}${brief ? '：' + brief : ''}`,
      latencyMs
    }
  } catch (error) {
    const latencyMs = Date.now() - started
    const message = error instanceof Error ? error.message : String(error)
    const detail = message.includes('abort') ? `请求超时（${timeoutMs} ms）。` : `请求失败：${message}`
    return { passed: false, detail, latencyMs }
  } finally {
    clearTimeout(timer)
  }
}

/** 用可选草稿测试 AI / ASR；草稿只覆盖本次测试，不写入存储。 */
export async function testSettings(
  options: SettingsTestOptions | undefined,
  deps: SettingsServiceDeps = {}
): Promise<SettingsTestResult> {
  const target: unknown = options?.target
  if (target !== 'ai' && target !== 'asr') {
    const message = '测试目标必须是 ai 或 asr。'
    return { ok: false, target: null, message, error: message, code: 'invalid-target' }
  }

  let normalized: ReturnType<typeof normalizeTestDraft>
  try {
    normalized = normalizeTestDraft(target, options?.draft)
  } catch (error) {
    const failure = failureOf(error)
    return {
      ok: false,
      target,
      message: failure.error,
      error: failure.error,
      code: failure.code,
      issue: failure.issue,
      field: failure.field
    }
  }

  const draft = (normalized.request[target] ?? {}) as Record<string, unknown>
  const stored = readSettingsStore()
  const secrets = currentSecrets()
  const secret =
    typeof draft.secret === 'string' && draft.secret ? draft.secret : target === 'ai' ? secrets.ai : secrets.asr
  const secretState: NonNullable<SettingsTestResult['secretState']> =
    draft.clearSecret === true
      ? 'cleared'
      : typeof draft.secret === 'string' && draft.secret
        ? 'provided'
        : 'kept'
  const key = secretState === 'cleared' ? '' : secret
  const baseUrl =
    typeof draft.baseUrl === 'string' && draft.baseUrl
      ? draft.baseUrl
      : target === 'ai'
        ? stored.ai.baseUrl
        : stored.asr.baseUrl
  const model =
    target === 'ai'
      ? typeof draft.textModel === 'string' && draft.textModel
        ? draft.textModel
        : stored.ai.textModel
      : typeof draft.model === 'string' && draft.model
        ? draft.model
        : stored.asr.model

  const timeoutMs = deps.timeoutMs ?? TEST_TIMEOUT_MS
  const probe = await probeEndpoint(target, baseUrl, key, model, timeoutMs)
  // 测试过程中的明文密钥绝不能回传渲染层。
  const detail = redactSettingsText(probe.detail, [secret])
  return {
    ok: probe.passed,
    target,
    message: detail,
    detail,
    latencyMs: probe.latencyMs,
    secretState,
    restartRequired: false,
    error: probe.passed ? undefined : detail,
    code: probe.passed ? undefined : 'test-failed'
  }
}





