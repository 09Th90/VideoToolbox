
/**
 * AI 校准七个 Python 字段的读写适配（纯函数，不碰 IPC / React）。
 *
 * 为什么单独一层：
 *   - 旧 AppConfig.calib 只有 blockSize / blockChars / style / thinking /
 *     webEnabled / effort，且只作为一次性迁移源与只读历史快照；
 *   - Python 设置服务使用新键 chunkCues / maxChars / style / thinking /
 *     webEnabled / reasoningEffort / agentV3，其中 chunkCues / maxChars 是数字；
 *   - 声明式设置项只把 calib 的数值项存成字符串草稿，因此数字在这里
 *     转成十进制字符串显示，保存时再按整数回写补丁。
 *
 * 旧键不在这里出现：legacy/CalibSection.tsx 只读展示 config.calib，
 * 任何写回都只走 settings:patch 的 calib 段。
 */
import type { SettingsSnapshot } from '../../../../../shared/contracts/settings'
import type { SettingsValue } from '../schema/types'

/** Python 契约里的七个字段；与 AppConfig 旧六键不是同一组路径。 */
export const CALIB_KEYS = [
  'calib.chunkCues',
  'calib.maxChars',
  'calib.style',
  'calib.thinking',
  'calib.webEnabled',
  'calib.reasoningEffort',
  'calib.agentV3'
] as const

/** 布尔型 calib 字段：不需要数值转换，草稿与补丁都原样透传。 */
const CALIB_BOOLEAN_KEYS: ReadonlySet<string> = new Set([
  'calib.thinking',
  'calib.webEnabled',
  'calib.agentV3'
])

export type CalibKey = (typeof CALIB_KEYS)[number]

const CALIB_KEY_SET: ReadonlySet<string> = new Set(CALIB_KEYS)

/** 数字字段的整数范围；步长只做界面提示，不在保存时强制对齐。 */
export const CALIB_INTEGER_RANGES: Readonly<Record<string, { min: number; max: number; step: number }>> = {
  'calib.chunkCues': { min: 20, max: 1000, step: 10 },
  'calib.maxChars': { min: 1000, max: 200000, step: 500 }
}

/** 界面哨兵 → canonical 值。空字符串不能作为下拉 option，所以用 auto 表示 ""。 */
const STYLE_DRAFT: Readonly<Record<string, string>> = {
  '': 'auto',
  'term-locked': 'term-locked',
  rewrite: 'rewrite'
}

const EFFORT_DRAFT: Readonly<Record<string, string>> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

const STYLE_VALUES: ReadonlySet<string> = new Set(['auto', 'term-locked', 'rewrite'])
const EFFORT_VALUES: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

export function isCalibKey(key: string): key is CalibKey {
  return CALIB_KEY_SET.has(key)
}

/**
 * 读取快照里的 calib 段；旧宿主没有这一段时返回 undefined，由分片默认兜底。
 * `field` 既可以传分区内的裸字段名（chunkCues），也可以传完整路径（calib.chunkCues）：
 * 快照读取入口拿到的是 splitKey 之后的裸名，只有归一成 canonical 键才能走同一套取值规则。
 */
export function readCalibSnapshotValue(
  snapshot: SettingsSnapshot | null,
  field: string
): SettingsValue | undefined {
  if (!snapshot) return undefined
  const calib = (snapshot as unknown as { calib?: unknown }).calib
  if (!calib || typeof calib !== 'object' || Array.isArray(calib)) return undefined
  const name = field.startsWith('calib.') ? field.slice('calib.'.length) : field
  const key = `calib.${name}`
  return toCalibDraftValue(key, (calib as Record<string, unknown>)[name])
}

/** 快照 / Python 原生值 → 界面草稿值。key 必须是完整路径（calib.xxx）。 */
export function toCalibDraftValue(key: string, raw: unknown): SettingsValue | undefined {
  if (!isCalibKey(key)) return undefined
  if (key === 'calib.style') {
    if (typeof raw !== 'string') return undefined
    return STYLE_DRAFT[raw] ?? 'auto'
  }
  if (key === 'calib.reasoningEffort') {
    if (typeof raw !== 'string') return undefined
    return EFFORT_DRAFT[raw] ?? raw
  }
  if (CALIB_BOOLEAN_KEYS.has(key)) {
    return typeof raw === 'boolean' ? raw : undefined
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(Math.trunc(raw))
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  return undefined
}

/** 界面草稿值 → settings:patch 的 calib 值；数字字段必须是整数。key 必须是完整路径。 */
export function toCalibPatchValue(
  key: string,
  value: SettingsValue
): string | boolean | number | undefined {
  if (!isCalibKey(key)) return undefined
  if (key === 'calib.style') {
    if (typeof value !== 'string') return undefined
    return value === 'auto' ? '' : value
  }
  if (key === 'calib.reasoningEffort') {
    return typeof value === 'string' ? value : undefined
  }
  if (CALIB_BOOLEAN_KEYS.has(key)) {
    return typeof value === 'boolean' ? value : undefined
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return undefined
  return Number(value.trim())
}

/** 保存前的本地校验；返回中文问题文案，null 表示通过。 */
export function validateCalibValue(key: string, value: SettingsValue): string | null {
  if (!isCalibKey(key)) return null

  if (key === 'calib.chunkCues' || key === 'calib.maxChars') {
    const range = CALIB_INTEGER_RANGES[key]
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
      return `必须是整数（${range.min}–${range.max}）`
    }
    const numeric = Number(value.trim())
    if (!Number.isInteger(numeric) || numeric < range.min || numeric > range.max) {
      return `必须在 ${range.min}–${range.max} 之间（当前 ${value}）`
    }
    return null
  }

  if (key === 'calib.style') {
    if (typeof value !== 'string' || !STYLE_VALUES.has(value)) {
      return '只能选择自动 / 术语级 / 整句重写'
    }
    return null
  }

  if (key === 'calib.reasoningEffort') {
    if (typeof value !== 'string' || !EFFORT_VALUES.has(value)) {
      return '只能选择 low / medium / high / xhigh / max'
    }
    return null
  }

  if (typeof value !== 'boolean') return '必须是布尔值'
  return null
}
