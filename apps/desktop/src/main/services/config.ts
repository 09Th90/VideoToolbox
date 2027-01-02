
import fs from 'node:fs'
import path from 'node:path'
import * as electron from 'electron'
import { DEFAULT_CONFIG } from '../../shared/defaults'
import { normalizeV2Patch, validateV2Patch, type FieldIssue } from '../../shared/settings-v2'
import {
  TRANSCRIBE_OUTPUT_FORMATS,
  isTranscribeOutputFormat
} from '../../shared/transcribe-prefs'
import { SUBTITLE_LAYOUTS } from '../../shared/subtitle-export'
import { readSettingsStore } from './settings-store'
import type {
  AppConfig,
  ConfigPatch
} from '../../shared/contracts/settings'

/** 在 Electron 外（单元测试 / tsx）被引用时，app 不存在，需退回本地文件。 */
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

export function configPath(): string {
  const app = electronApp()
  if (app) return path.join(app.getPath('userData'), 'config.json')
  return path.join(process.cwd(), 'config.local.json')
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function deepMerge<T>(base: T, over: unknown): T {
  if (Array.isArray(base)) return (over === undefined ? base : over) as T
  if (base && typeof base === 'object') {
    const out: Record<string, unknown> = {}
    const overObj = (over && typeof over === 'object' ? over : {}) as Record<string, unknown>
    for (const key of Object.keys(base as Record<string, unknown>)) {
      out[key] = Object.prototype.hasOwnProperty.call(overObj, key)
        ? deepMerge((base as Record<string, unknown>)[key], overObj[key])
        : (base as Record<string, unknown>)[key]
    }
    return out as T
  }
  return (over === undefined ? base : over) as T
}

let cache: AppConfig | null = null

/** 已迁移到 Python 设置服务的分区；config:set 不得再写这些分区。 */
export const SETTINGS_OWNED_CONFIG_SECTIONS = ['ai', 'asr', 'dirs', 'calib'] as const
export type SettingsOwnedConfigSection = (typeof SETTINGS_OWNED_CONFIG_SECTIONS)[number]

export class ConfigSectionOwnershipError extends Error {
  readonly code = 'settings-owned-section'
  readonly section: SettingsOwnedConfigSection

  constructor(section: SettingsOwnedConfigSection) {
    super(
      `配置分区「${section}」已迁移到 Python 设置服务，config:set 不再接受；请改用 settings:patch。`
    )
    this.name = 'ConfigSectionOwnershipError'
    this.section = section
  }
}

/** config:set 不得接收 DeepL 明文：空串/缺省表示保留，非空一律拒绝。 */
export class SecretNotWritableError extends Error {
  readonly code = 'secret-not-writable'
  readonly field = 'translate.deeplKey'

  constructor() {
    super(
      'DeepL Key 不能通过 config:set 写回：请在设置页填写（仅经 stdin 发给 Python），' +
        '或保持空串以保留现有密钥。'
    )
    this.name = 'SecretNotWritableError'
  }
}

/**
 * 拒绝把 AI / ASR / 目录写回 TS config。空分区视为无操作，仍允许；
 * 只要带有至少一个字段，就说明调用方走错了写回路径。
 */
export function assertSettingsOwnedSections(patch: ConfigPatch): void {
  if (!patch || typeof patch !== 'object') return
  for (const section of SETTINGS_OWNED_CONFIG_SECTIONS) {
    if (!(section in patch)) continue
    const value = (patch as Record<string, unknown>)[section]
    if (value === undefined || value === null) continue
    if (typeof value === 'object' && Object.keys(value).length === 0) continue
    throw new ConfigSectionOwnershipError(section)
  }
}

/** 旧版固定的「输出（单次上限）」默认值：不是用户手选，加载时迁成 0 = 自动匹配模型最大输出。 */
const LEGACY_CALIB_MAX_TOKENS_DEFAULTS = new Set([32768, 65536])

/** 把旧版固定输出上限默认值（32768 / 65536）迁成 0（自动）；返回是否发生迁移。 */
export function migrateLegacyCalibDefaults(config: AppConfig): boolean {
  if (!LEGACY_CALIB_MAX_TOKENS_DEFAULTS.has(config.calibAdvanced?.maxTokens)) return false
  config.calibAdvanced.maxTokens = 0
  return true
}

function load(): AppConfig {
  if (cache) return cache
  let saved: unknown = {}
  try {
    const file = configPath()
    if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
  } catch {
    saved = {}
  }
  const merged = deepMerge(deepClone(DEFAULT_CONFIG), saved)
  // AI 分区唯一真源是 userData/settings.json；旧 config.json 里的 ai 只是历史快照，
  // 若保存过旧端点，运行时一律以设置真源覆盖，并顺手把磁盘旧值迁掉。
  let aiOverlayChanged = false
  try {
    const current = readSettingsStore().ai
    const nextAi: AppConfig['ai'] = {
      ...merged.ai,
      enabled: current.enabled,
      key: '',
      baseUrl: current.baseUrl,
      textModel: current.textModel,
      visionModel: current.visionModel,
      contextTokens: current.contextTokens
    }
    aiOverlayChanged = JSON.stringify(merged.ai) !== JSON.stringify(nextAi)
    merged.ai = nextAi
  } catch {
    /* 设置存储不可用时保留默认合并结果，不阻塞旧配置读取 */
  }
  const migrated = migrateLegacyCalibDefaults(merged)
  cache = merged
  // 迁移结果立即落盘：Python 引擎链路（load_proposer）直接读 config.json，不能等下次保存才对齐。
  if (migrated || aiOverlayChanged) save()
  return cache
}

function save(): { ok: boolean; path: string; error?: string } {
  const file = configPath()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(load(), null, 2), 'utf8')
    return { ok: true, path: file }
  } catch (error) {
    return { ok: false, path: file, error: (error as Error).message }
  }
}

export function getConfig(): AppConfig {
  return deepClone(load())
}

/**
 * 渲染层可读的脱敏配置：三个密钥字段固定空串。
 * 明文只留在主进程内部（旧 AI / DeepL 运行时用），绝不随 config:get 回流。
 */
export function redactConfig(config: AppConfig): AppConfig {
  const redacted = deepClone(config)
  redacted.ai.key = ''
  redacted.asr.key = ''
  redacted.translate.deeplKey = ''
  return redacted
}

export function getRedactedConfig(): AppConfig {
  return redactConfig(load())
}

/** 空 / 缺省的 DeepL key 只表示「保留」，必须从补丁里剥掉，不能覆盖已有密钥。 */
function stripEmptyDeepLKey(patch: ConfigPatch): ConfigPatch {
  if (!patch || typeof patch !== 'object') return patch
  const translate = patch.translate
  if (!translate || typeof translate !== 'object' || !('deeplKey' in translate)) return patch

  const key = translate.deeplKey
  const isEmpty = key === undefined || key === null || (typeof key === 'string' && key.trim() === '')
  if (!isEmpty) throw new SecretNotWritableError()

  const cleanTranslate = { ...translate }
  delete cleanTranslate.deeplKey
  return { ...patch, translate: cleanTranslate }
}

export function updateConfig(patch: ConfigPatch): AppConfig {
  assertSettingsOwnedSections(patch)
  const safePatch = stripEmptyDeepLKey(patch)
  const checked = guardTranscribeSection(safePatch)
  const guarded = guardV2Sections(guardSubtitleSection(checked))
  cache = deepMerge(load(), guarded)
  save()
  return getConfig()
}

const V2_SECTIONS = ['decision', 'downloads', 'calibAdvanced', 'update'] as const

/**
 * 转录页分区校验：只认 outputFormat / voiceprintAutoFilter 两个键。
 * 输出格式是闭集（SRT / ASS / VTT / TXT / All），非法值直接拒而不是静默回落，
 * 否则界面显示一个值、引擎用另一个值，属于最难查的分叉。
 */
function guardTranscribeSection(patch: ConfigPatch): ConfigPatch {
  const raw = (patch as Record<string, unknown>).transcribe
  if (raw === undefined || raw === null) return patch
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigValidationError({
      field: 'transcribe',
      code: 'invalid-type',
      message: '转录偏好必须是对象。'
    })
  }
  const entry = raw as Record<string, unknown>
  const unknown = Object.keys(entry).filter(
    (key) => key !== 'outputFormat' && key !== 'voiceprintAutoFilter'
  )
  if (unknown.length > 0) {
    throw new ConfigValidationError({
      field: `transcribe.${unknown[0]}`,
      code: 'unknown-field',
      message: `未知的转录偏好键：transcribe.${unknown[0]}`
    })
  }
  if ('outputFormat' in entry && !isTranscribeOutputFormat(entry.outputFormat)) {
    throw new ConfigValidationError({
      field: 'transcribe.outputFormat',
      code: 'invalid-enum',
      message: `转录输出格式必须是 ${TRANSCRIBE_OUTPUT_FORMATS.join(' / ')}。`
    })
  }
  if ('voiceprintAutoFilter' in entry && typeof entry.voiceprintAutoFilter !== 'boolean') {
    throw new ConfigValidationError({
      field: 'transcribe.voiceprintAutoFilter',
      code: 'invalid-type',
      message: '声纹筛选开关必须是布尔值。'
    })
  }
  return patch
}

/**
 * 字幕页分区校验：只认 layout / customPrompt。
 * layout 是闭集（与 Python SubtitleLayoutEnum 四值一致），customPrompt 只做类型与长度约束
 * （Python 侧是自由文本 ConfigItem，没有长度上限；这里也不设上限，只拒非字符串）。
 */
function guardSubtitleSection(patch: ConfigPatch): ConfigPatch {
  const raw = (patch as Record<string, unknown>).subtitle
  if (raw === undefined || raw === null) return patch
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigValidationError({
      field: 'subtitle',
      code: 'invalid-type',
      message: '字幕偏好必须是对象。'
    })
  }
  const entry = raw as Record<string, unknown>
  const unknown = Object.keys(entry).filter((key) => key !== 'layout' && key !== 'customPrompt')
  if (unknown.length > 0) {
    throw new ConfigValidationError({
      field: `subtitle.${unknown[0]}`,
      code: 'unknown-field',
      message: `未知的字幕偏好键：subtitle.${unknown[0]}`
    })
  }
  if ('layout' in entry && !(SUBTITLE_LAYOUTS as readonly unknown[]).includes(entry.layout)) {
    throw new ConfigValidationError({
      field: 'subtitle.layout',
      code: 'invalid-enum',
      message: `字幕排布必须是 ${SUBTITLE_LAYOUTS.join(' / ')}。`
    })
  }
  if ('customPrompt' in entry && typeof entry.customPrompt !== 'string') {
    throw new ConfigValidationError({
      field: 'subtitle.customPrompt',
      code: 'invalid-type',
      message: '字幕 Prompt 必须是字符串。'
    })
  }
  return patch
}

/** 未知键 / 类型错 / 枚举越界一律拒绝（不静默丢弃），数值越界按 Python 口径夹取。 */export class ConfigValidationError extends Error {
  readonly code = 'invalid-config'
  readonly field: string
  readonly issues: FieldIssue[]

  constructor(issue: FieldIssue) {
    super(issue.message)
    this.name = 'ConfigValidationError'
    this.field = issue.field
    this.issues = [issue]
  }
}

function guardV2Sections(patch: ConfigPatch): ConfigPatch {
  const picked: Record<string, unknown> = {}
  for (const section of V2_SECTIONS) {
    const value = (patch as Record<string, unknown>)[section]
    if (value !== undefined) picked[section] = value
  }
  if (Object.keys(picked).length === 0) return patch

  const issues = validateV2Patch(picked)
  if (issues.length > 0) throw new ConfigValidationError(issues[0])

  const current = load()
  const normalized = normalizeV2Patch(picked, {
    downloads: current.downloads,
    calibAdvanced: current.calibAdvanced
  })
  return { ...patch, ...normalized }
}

export function resetConfig(): AppConfig {
  cache = deepClone(DEFAULT_CONFIG)
  save()
  return getConfig()
}

export { DEFAULT_CONFIG }

