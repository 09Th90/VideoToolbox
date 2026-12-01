import fs from 'node:fs'
import path from 'node:path'
import * as electron from 'electron'
import { DEFAULT_CONFIG } from '../../shared/defaults'
import type { AppConfig, ConfigPatch } from '../../shared/types'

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

function load(): AppConfig {
  if (cache) return cache
  let saved: unknown = {}
  try {
    const file = configPath()
    if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
  } catch {
    saved = {}
  }
  cache = deepMerge(deepClone(DEFAULT_CONFIG), saved)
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
  cache = deepMerge(load(), safePatch)
  save()
  return getConfig()
}

export function resetConfig(): AppConfig {
  cache = deepClone(DEFAULT_CONFIG)
  save()
  return getConfig()
}

export { DEFAULT_CONFIG }
