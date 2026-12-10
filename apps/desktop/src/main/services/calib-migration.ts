// @version 4.22.5

/**
 * 一次性 calib 迁移：旧 TS config.calib → Python 设置服务。
 *
 * 只在首次升级时运行，铁律：
 * 1. 目标文件里已存在（任何非 null 值）的键绝不覆盖；只补缺键；
 * 2. 源值非法（未知键 / 越界 / 未知别名）整批拒绝，不做部分迁移；
 * 3. 全部写完才落 marker；marker 在临时数据根测试中验证，不触碰真实配置；
 * 4. marker / 返回值只含字段名，不含路径、密钥或任何明文。
 *
 * 读目标原始 JSON 是迁移的必需步骤：Python `settings get` 会补默认值，
 * 无法区分「用户已配置」与「默认值」。这是唯一被允许读取 ai_config 的
 * 生产路径，已由设置契约测试显式放行（见 tools/settings/settings-contract.test.ts）。
 */
import fs from 'node:fs'
import path from 'node:path'

import type { CalibSettingsPatch, CalibSettingsView } from '../../shared/types'
import { configPath } from './config'
import { getPythonCliOverrides } from './python-cli'
import { PYTHON_ROOT_ENV } from './python-cli'
import { patchSettings } from './settings'

export const CALIB_MIGRATION_MARKER = 'calib-settings-migration.json'
export const CALIB_MIGRATION_VERSION = 1

/** 旧 TS config.calib 的原始形状（允许测试注入脏数据）。 */
export interface CalibMigrationSource {
  blockSize?: unknown
  blockChars?: unknown
  style?: unknown
  webEnabled?: unknown
  thinking?: unknown
  effort?: unknown
  [key: string]: unknown
}

export interface CalibMigrationPlan {
  /** 实际需要写入的 Python 字段（只含缺失键）。 */
  writes: CalibSettingsPatch
  writtenKeys: string[]
  skippedExisting: string[]
  skippedMissing: string[]
  invalidSource: boolean
  sourcePresent: boolean
}

export type CalibMigrationStatus =
  | 'already-completed'
  | 'nothing-to-migrate'
  | 'invalid-source'
  | 'marker-invalid'
  | 'target-read-failed'
  | 'target-invalid'
  | 'target-write-failed'
  | 'marker-write-failed'
  | 'completed'

export interface CalibMigrationResult {
  status: CalibMigrationStatus
  writes: CalibSettingsPatch
  writtenKeys: string[]
  skippedExisting: string[]
  skippedMissing: string[]
  markerWritten: boolean
  detail?: string
}

export interface CalibMigrationMarker {
  version: typeof CALIB_MIGRATION_VERSION
  status: 'completed'
  completedAt: string
  source: 'ts-config'
  written: string[]
  skippedExisting: string[]
}

export interface CalibMigrationOptions {
  source: CalibMigrationSource | null | undefined
  dataRoot: string
  targetFile?: string
  markerFile?: string
  writePatch?: (patch: CalibSettingsPatch) => Promise<{ ok: boolean; error?: string }>
  now?: () => Date
  /** 测试注入；默认走 fs。 */
  readText?: (file: string) => string
  writeText?: (file: string, text: string) => void
  exists?: (file: string) => boolean
}

const SOURCE_KEYS = ['blockSize', 'blockChars', 'style', 'webEnabled', 'thinking', 'effort'] as const
const TARGET_KEYS: Record<string, string> = {
  chunkCues: 'chunkCues',
  maxChars: 'maxChars',
  style: 'style',
  thinking: 'thinking',
  webEnabled: 'webEnabled',
  reasoningEffort: 'reasoningEffort'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sourceInteger(
  value: unknown,
  min: number,
  max: number
): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null
}

function sourceBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function sourceStyle(value: unknown): CalibSettingsView['style'] | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (raw === '' || raw === 'auto') return ''
  if (raw === 'term' || raw === 'term-locked') return 'term-locked'
  if (raw === 'rewrite') return 'rewrite'
  return null
}

const EFFORT_ALIASES: Readonly<Record<string, CalibSettingsView['reasoningEffort']>> = {
  低: 'low',
  中: 'medium',
  高: 'high',
  极高: 'xhigh',
  极致: 'max',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

function sourceEffort(value: unknown): CalibSettingsView['reasoningEffort'] | null {
  if (typeof value !== 'string') return null
  return EFFORT_ALIASES[value.trim()] ?? null
}

/** 纯规划器：不读盘、不写盘，可对任意临时数据根做单测。 */
export function planCalibMigration(
  source: CalibMigrationSource | null | undefined,
  target: Record<string, unknown>
): CalibMigrationPlan {
  const empty: CalibMigrationPlan = {
    writes: {},
    writtenKeys: [],
    skippedExisting: [],
    skippedMissing: [],
    invalidSource: false,
    sourcePresent: Boolean(source)
  }
  if (!isRecord(source)) return empty

  for (const key of Object.keys(source)) {
    if (!(SOURCE_KEYS as readonly string[]).includes(key)) {
      // 旧 config 里任何额外键（尤其是密钥类）都视为脏源，整批拒绝。
      return { ...empty, invalidSource: true }
    }
  }

  const mapped: Array<[keyof CalibSettingsPatch, unknown, boolean]> = []

  if (source.blockSize !== undefined && source.blockSize !== null) {
    const value = sourceInteger(source.blockSize, 20, 1000)
    if (value === null) return { ...empty, invalidSource: true }
    mapped.push(['chunkCues', value, true])
  } else {
    empty.skippedMissing.push('chunkCues')
  }

  if (source.blockChars !== undefined && source.blockChars !== null) {
    const value = sourceInteger(source.blockChars, 1000, 200000)
    if (value === null) return { ...empty, invalidSource: true }
    mapped.push(['maxChars', value, true])
  } else {
    empty.skippedMissing.push('maxChars')
  }

  if (source.style !== undefined && source.style !== null) {
    const value = sourceStyle(source.style)
    if (value === null) return { ...empty, invalidSource: true }
    mapped.push(['style', value, true])
  } else {
    empty.skippedMissing.push('style')
  }

  for (const [sourceKey, targetKey] of [
    ['thinking', 'thinking'],
    ['webEnabled', 'webEnabled']
  ] as const) {
    if (source[sourceKey] !== undefined && source[sourceKey] !== null) {
      const value = sourceBoolean(source[sourceKey])
      if (value === null) return { ...empty, invalidSource: true }
      mapped.push([targetKey, value, true])
    } else {
      empty.skippedMissing.push(targetKey)
    }
  }

  if (source.effort !== undefined && source.effort !== null) {
    const value = sourceEffort(source.effort)
    if (value === null) return { ...empty, invalidSource: true }
    mapped.push(['reasoningEffort', value, true])
  } else {
    empty.skippedMissing.push('reasoningEffort')
  }

  const writes: CalibSettingsPatch = {}
  const writtenKeys: string[] = []
  for (const [key, value] of mapped) {
    const targetKey = TARGET_KEYS[key as string] || (key as string)
    const exists = Object.prototype.hasOwnProperty.call(target, targetKey) &&
      target[targetKey] !== null &&
      target[targetKey] !== undefined
    if (exists) {
      empty.skippedExisting.push(targetKey)
      continue
    }
    ;(writes as Record<string, unknown>)[key as string] = value
    writtenKeys.push(targetKey)
  }

  return { ...empty, writes, writtenKeys }
}

function readJsonFile(
  file: string,
  readText: (file: string) => string,
  exists: (file: string) => boolean
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!exists(file)) return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(readText(file)) as unknown }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

function writeAtomic(file: string, text: string, writeText: (file: string, text: string) => void): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.tmp'
  writeText(temp, text)
  fs.renameSync(temp, file)
}

/**
 * 执行迁移。默认目标 `<dataRoot>/data/` 下的 Python AI 配置文件、marker 同目录。
 * `writePatch` 默认调用 settings:patch；测试可注入以断言「没触真实配置」。
 */
export async function migrateCalibSettings(
  options: CalibMigrationOptions
): Promise<CalibMigrationResult> {
  const readText = options.readText ?? ((file) => fs.readFileSync(file, 'utf8'))
  const writeText =
    options.writeText ??
    ((file, text) => fs.writeFileSync(file, text, 'utf8'))
  const exists = options.exists ?? ((file) => fs.existsSync(file))
  const targetFile = options.targetFile ?? path.join(options.dataRoot, 'data', 'ai_config.json')
  const markerFile = options.markerFile ?? path.join(options.dataRoot, 'data', CALIB_MIGRATION_MARKER)

  const emptyResult = (status: CalibMigrationStatus, detail?: string): CalibMigrationResult => ({
    status,
    writes: {},
    writtenKeys: [],
    skippedExisting: [],
    skippedMissing: [],
    markerWritten: false,
    detail
  })

  // marker 优先：已完成则绝不重新读目标或重写。
  if (exists(markerFile)) {
    const marker = readJsonFile(markerFile, readText, exists)
    if (!marker.ok) return emptyResult('marker-invalid', marker.error)
    const record = isRecord(marker.value) ? marker.value : null
    if (record && record.status === 'completed' && record.version === CALIB_MIGRATION_VERSION) {
      return emptyResult('already-completed')
    }
    return emptyResult('marker-invalid', '迁移标记存在但不是 completed / version=1。')
  }

  const target = readJsonFile(targetFile, readText, exists)
  if (!target.ok) return emptyResult('target-read-failed', target.error)
  if (!isRecord(target.value)) return emptyResult('target-invalid', '目标配置不是 JSON 对象。')

  const plan = planCalibMigration(options.source as CalibMigrationSource | null, target.value)
  const base: CalibMigrationResult = {
    status: 'nothing-to-migrate',
    writes: plan.writes,
    writtenKeys: plan.writtenKeys,
    skippedExisting: plan.skippedExisting,
    skippedMissing: plan.skippedMissing,
    markerWritten: false
  }

  if (!plan.sourcePresent) return base
  if (plan.invalidSource) return { ...base, status: 'invalid-source' }
  if (!plan.writtenKeys.length) {
    // 目标已经全部有值：写 marker 即可，避免以后重复读。
    if (plan.skippedExisting.length) {
      const wrote = writeMarker(markerFile, plan, options.now, writeText)
      return { ...base, status: wrote ? 'completed' : 'marker-write-failed', markerWritten: wrote }
    }
    // 源没有可迁移字段：不写 marker，等未来真出现配置再迁移。
    return base
  }

  const writer = options.writePatch ?? (async (patch) => {
    const result = await patchSettings({ calib: patch })
    return { ok: result.ok, error: result.ok ? undefined : result.error }
  })

  try {
    const wrote = await writer(plan.writes)
    if (!wrote.ok) return { ...base, status: 'target-write-failed', detail: wrote.error }
  } catch (error) {
    return { ...base, status: 'target-write-failed', detail: (error as Error).message }
  }

  const markerOk = writeMarker(markerFile, plan, options.now, writeText)
  return {
    ...base,
    status: markerOk ? 'completed' : 'marker-write-failed',
    markerWritten: markerOk,
    detail: markerOk ? undefined : '目标已写入，但 marker 未落盘；下次启动会按幂等规则重试。'
  }
}

function writeMarker(
  markerFile: string,
  plan: CalibMigrationPlan,
  now: (() => Date) | undefined,
  writeText: (file: string, text: string) => void
): boolean {
  const marker: CalibMigrationMarker = {
    version: CALIB_MIGRATION_VERSION,
    status: 'completed',
    completedAt: (now ? now() : new Date()).toISOString(),
    source: 'ts-config',
    written: plan.writtenKeys,
    skippedExisting: plan.skippedExisting
  }
  try {
    writeAtomic(markerFile, JSON.stringify(marker, null, 2) + '\n', writeText)
    return true
  } catch {
    return false
  }
}

/**
 * 解析 Python 数据根（与 Python `_api.runtime._data_root` 同口径）：
 * `VT_DATA_ROOT` > `<python root>/data_dir.txt` > python root。
 * 不读 ai_config，失败返回 null（迁移直接跳过，不猜路径写盘）。
 */
export function resolvePythonDataRoot(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const explicit = (env['VT_DATA_ROOT'] || '').trim().replace(/^"|"$/g, '')
  if (explicit) return path.resolve(explicit)

  const root = (getPythonCliOverrides().root || env[PYTHON_ROOT_ENV] || '').trim()
  if (!root) return null

  const pythonRoot = path.resolve(root)
  const pointer = path.join(pythonRoot, 'data_dir.txt')
  try {
    if (fs.existsSync(pointer)) {
      const value = fs.readFileSync(pointer, 'utf8').replace(/^\uFEFF/, '').trim().replace(/^"|"$/g, '')
      if (value) return path.resolve(value)
    }
  } catch {
    /* 指针不可读时退回程序根 */
  }
  return pythonRoot
}

/**
 * 读旧 TS config 的原始 calib 快照（不经过 DEFAULT_CONFIG 合并）。
 * 必须读原始文件：合并后的 AppConfig 永远带一份默认 calib，无法区分
 * 「用户配置过」与「默认补齐」，会错误覆盖 Python 自己的默认值。
 */
export function readLegacyCalibSource(): CalibMigrationSource | null {
  try {
    const file = configPath()
    if (!fs.existsSync(file)) return null
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
    if (!isRecord(parsed)) return null
    const calib = parsed.calib
    return isRecord(calib) ? (calib as CalibMigrationSource) : null
  } catch {
    return null
  }
}

/**
 * 启动时的一次性迁移入口（fire-and-forget）。
 * 生产只调用一次；`VT_NO_CALIB_MIGRATION=1` 可禁用以避免诊断/探针场景写配置。
 */
export async function runCalibSettingsMigration(
  env: NodeJS.ProcessEnv = process.env
): Promise<CalibMigrationResult> {
  if ((env['VT_NO_CALIB_MIGRATION'] || '').trim() === '1') {
    return {
      status: 'nothing-to-migrate',
      writes: {},
      writtenKeys: [],
      skippedExisting: [],
      skippedMissing: [],
      markerWritten: false,
      detail: 'VT_NO_CALIB_MIGRATION=1，已跳过。'
    }
  }

  const dataRoot = resolvePythonDataRoot(env)
  if (!dataRoot) {
    return {
      status: 'nothing-to-migrate',
      writes: {},
      writtenKeys: [],
      skippedExisting: [],
      skippedMissing: [],
      markerWritten: false,
      detail: '无法解析 Python 数据根，迁移跳过。'
    }
  }

  const config = readLegacyCalibSource()
  return migrateCalibSettings({ source: config, dataRoot })
}
