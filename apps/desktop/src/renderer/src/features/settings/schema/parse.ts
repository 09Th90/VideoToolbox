// @version 4.22.5

/**
 * settings 分片的形状校验（纯函数，不读文件、不碰 React）。
 *
 * 只负责「结构对不对」：字段类型是否覆盖、默认值类型是否匹配、
 * enum 是否给了 options 且默认值命中、apply 是否只取 hot / restart。
 * key 是否真实存在于 AppConfig、是否被 feature.json 声明，交给 assemble.ts
 * ——那里既需要清单，也需要默认配置。
 */
import type {
  SettingsApply,
  SettingsChip,
  SettingsField,
  SettingsFragment,
  SettingsGroup,
  SettingsGroupSample,
  SettingsGroupTest,
  SettingsIssue,
  SettingsOption,
  SettingsType,
  SettingsValue,
  SettingsVisibleWhen
} from './types'
import { SETTINGS_APPLY_MODES, SETTINGS_TYPES } from './types'

const FEATURE_ID = /^[a-z][a-z0-9-]{0,31}$/
const GROUP_ID = /^[a-z][a-z0-9-]{0,31}$/
const CONFIG_KEY = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z0-9_-]+)+$/

export type ParseFragmentResult =
  | { ok: true; fragment: SettingsFragment; issues: SettingsIssue[] }
  | { ok: false; issues: SettingsIssue[] }

export function parseSettingsFragment(raw: unknown, source: string): ParseFragmentResult {
  const issues: SettingsIssue[] = []
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ source, message: '分片顶层必须是对象' }] }
  }

  const feature = readString(raw.feature)?.trim()
  if (!feature || !FEATURE_ID.test(feature)) {
    issues.push({ source, message: 'feature 必须是 1–32 位小写字母/数字/连字符的积木 id' })
  }
  if (!Array.isArray(raw.groups) || raw.groups.length === 0) {
    issues.push({ source, message: 'groups 必须是非空数组' })
    return { ok: false, issues }
  }

  const groups: SettingsGroup[] = []
  raw.groups.forEach((groupRaw, index) => {
    const parsed = parseGroup(groupRaw, feature ?? '', source, index)
    issues.push(...parsed.issues)
    if (parsed.group) groups.push(parsed.group)
  })

  if (!feature || groups.length === 0) {
    if (groups.length === 0) issues.push({ source, message: '没有任何可用分组，整片跳过' })
    return { ok: false, issues }
  }

  return { ok: true, fragment: { feature, groups, source }, issues }
}

function parseGroup(
  raw: unknown,
  owner: string,
  source: string,
  index: number
): { group?: SettingsGroup; issues: SettingsIssue[] } {
  const issues: SettingsIssue[] = []
  const where = `groups[${index}]`
  if (!isRecord(raw)) return { issues: [{ source, message: `${where} 必须是对象` }] }

  const id = readString(raw.id)?.trim()
  if (!id || !GROUP_ID.test(id)) {
    return { issues: [{ source, message: `${where}.id 必须是 1–32 位小写字母/数字/连字符` }] }
  }

  const title = readString(raw.title)?.trim()
  if (!title || title.length > 24) {
    return { issues: [{ source, message: `分组 "${id}" 的 title 必须是 1–24 个字符` }] }
  }

  const order = readOrder(raw.order)
  if (order === null) {
    return { issues: [{ source, message: `分组 "${id}" 的 order 必须是 0–9999 的数字` }] }
  }

  const caption = readString(raw.caption)?.trim()
  if (raw.caption !== undefined && (!caption || caption.length > 200)) {
    issues.push({ source, message: `分组 "${id}" 的 caption 必须是 1–200 个字符` })
  }

  const test = readTest(raw.test, source, id, issues)
  const sample = readSample(raw.sample, source, id, issues)

  let layout: SettingsGroup['layout']
  if (raw.layout !== undefined) {
    if (raw.layout !== 'rows') {
      issues.push({ source, message: `分组 "${id}" 的 layout 只能是 rows` })
    } else {
      layout = 'rows'
    }
  }

  if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
    return { issues: [...issues, { source, message: `分组 "${id}" 的 fields 必须是非空数组` }] }
  }

  const fields: SettingsField[] = []
  raw.fields.forEach((fieldRaw, fieldIndex) => {
    const parsed = parseField(fieldRaw, id, `${where}.fields[${fieldIndex}]`, source)
    issues.push(...parsed.issues)
    if (parsed.field) fields.push(parsed.field)
  })

  if (fields.length === 0) {
    return { issues: [...issues, { source, message: `分组 "${id}" 没有可用字段，整组跳过` }] }
  }

  return {
    group: {
      id,
      title,
      caption,
      order,
      layout,
      fields,
      test,
      sample,
      owner,
      source
    },
    issues
  }
}

function parseField(
  raw: unknown,
  groupId: string,
  where: string,
  source: string
): { field?: SettingsField; issues: SettingsIssue[] } {
  const issues: SettingsIssue[] = []
  if (!isRecord(raw)) return { issues: [{ source, message: `${where} 必须是对象` }] }

  const key = readString(raw.key)?.trim()
  if (!key || !CONFIG_KEY.test(key)) {
    return { issues: [{ source, message: `${where}.key 不符合 a.b 路径规则` }] }
  }

  const label = readString(raw.label)?.trim()
  if (!label || label.length > 32) {
    return { issues: [{ source, message: `字段 "${key}" 的 label 必须是 1–32 个字符` }] }
  }

  const type = raw.type
  if (typeof type !== 'string' || !SETTINGS_TYPES.includes(type as SettingsType)) {
    return { issues: [{ source, message: `字段 "${key}" 的 type 只能是 ${SETTINGS_TYPES.join(' / ')}` }] }
  }

  const apply = raw.apply
  if (typeof apply !== 'string' || !SETTINGS_APPLY_MODES.includes(apply as SettingsApply)) {
    issues.push({ source, message: `字段 "${key}" 的 apply 只能是 ${SETTINGS_APPLY_MODES.join(' / ')}` })
  }

  const fieldGroup = readString(raw.group)?.trim()
  if (fieldGroup !== groupId) {
    issues.push({ source, message: `字段 "${key}" 的 group 必须等于所属分组 "${groupId}"` })
  }

  const defaultValue = raw.default
  if (type === 'boolean') {
    if (typeof defaultValue !== 'boolean') {
      issues.push({ source, message: `字段 "${key}" 是 boolean，default 必须是布尔值` })
    }
  } else if (type === 'number') {
    if (typeof defaultValue !== 'number' || !Number.isFinite(defaultValue)) {
      issues.push({ source, message: `字段 "${key}" 是 number，default 必须是有限数字` })
    }
  } else if (typeof defaultValue !== 'string') {
    issues.push({ source, message: `字段 "${key}" 的 default 必须是字符串` })
  }

  const range = readNumberRange(raw, key, type, source, issues)

  const options = readOptions(raw.options, key, type, source, issues)

  if (type === 'enum' && typeof defaultValue === 'string' && options.length > 0) {
    if (!options.some((option) => option.value === defaultValue)) {
      issues.push({ source, message: `字段 "${key}" 的 default "${defaultValue}" 不在 options 里` })
    }
  }

  if (type === 'number' && typeof defaultValue === 'number') {
    const outOfMin = range.min !== undefined && defaultValue < range.min
    const outOfMax = range.max !== undefined && defaultValue > range.max
    if (outOfMin || outOfMax) {
      issues.push({
        source,
        message: `字段 "${key}" 的 default ${defaultValue} 不在 ${range.min ?? '-∞'}–${range.max ?? '+∞'} 范围内`
      })
    }
  }

  const placeholder = readString(raw.placeholder)?.trim()
  if (raw.placeholder !== undefined && (!placeholder || placeholder.length > 200)) {
    issues.push({ source, message: `字段 "${key}" 的 placeholder 超长` })
  }

  const note = readString(raw.note)?.trim()
  if (raw.note !== undefined && (!note || note.length > 200)) {
    issues.push({ source, message: `字段 "${key}" 的 note 超长` })
  }

  const description = readString(raw.description)?.trim()
  if (raw.description !== undefined && (!description || description.length > 120)) {
    issues.push({ source, message: `字段 "${key}" 的 description 必须是 1–120 个字符` })
  }

  const icon = readString(raw.icon)?.trim()
  if (raw.icon !== undefined && (!icon || !/^[A-Za-z][A-Za-z0-9]{1,31}$/.test(icon))) {
    issues.push({ source, message: `字段 "${key}" 的 icon 必须是 Icon 组件里的图标名` })
  }

  let browse = false
  if (raw.browse !== undefined) {
    if (typeof raw.browse !== 'boolean') {
      issues.push({ source, message: `字段 "${key}" 的 browse 必须是布尔值` })
    } else {
      browse = raw.browse
    }
  }

  let widget: SettingsField['widget']
  if (raw.widget !== undefined) {
    if (raw.widget !== 'slider' || type !== 'number') {
      issues.push({ source, message: `字段 "${key}" 的 widget 只能是 number 字段的 slider` })
    } else {
      widget = 'slider'
    }
  }

  let clearable = false
  if (raw.clearable !== undefined) {
    if (typeof raw.clearable !== 'boolean' || type !== 'path') {
      issues.push({ source, message: `字段 "${key}" 的 clearable 只能是 path 字段的布尔值` })
    } else {
      clearable = raw.clearable
    }
  }

  let browseKind: SettingsField['browseKind']
  if (raw.browseKind !== undefined) {
    if ((raw.browseKind !== 'dir' && raw.browseKind !== 'image') || type !== 'path') {
      issues.push({ source, message: `字段 "${key}" 的 browseKind 只能是 path 字段的 dir / image` })
    } else {
      browseKind = raw.browseKind
    }
  }

  const visibleWhen = readVisibleWhen(raw.visibleWhen, key, source, issues)

  const confirm = readString(raw.confirm)?.trim()
  if (raw.confirm !== undefined && (!confirm || confirm.length > 120)) {
    issues.push({ source, message: `字段 "${key}" 的 confirm 必须是 1–120 个字符` })
  }

  const migrateLabel = readString(raw.migrateLabel)?.trim()
  if (raw.migrateLabel !== undefined && (!migrateLabel || migrateLabel.length > 40)) {
    issues.push({ source, message: `字段 "${key}" 的 migrateLabel 必须是 1–40 个字符` })
  }
  const migrateNote = readString(raw.migrateNote)?.trim()
  if (raw.migrateNote !== undefined && (!migrateNote || migrateNote.length > 160)) {
    issues.push({ source, message: `字段 "${key}" 的 migrateNote 必须是 1–160 个字符` })
  }

  const chips = readChips(raw.chips, key, type, source, issues)

  if (issues.length > 0) return { issues }

  return {
    field: {
      key,
      label,
      type: type as SettingsType,
      defaultValue: defaultValue as SettingsValue,
      min: range.min,
      max: range.max,
      step: range.step,
      widget,
      clearable,
      browseKind,
      options,
      apply: apply as SettingsApply,
      group: groupId,
      placeholder,
      note,
      description,
      icon,
      browse,
      visibleWhen,
      confirm,
      migrateLabel,
      migrateNote,
      chips
    },
    issues
  }
}

function readChips(
  raw: unknown,
  key: string,
  type: unknown,
  source: string,
  issues: SettingsIssue[]
): SettingsChip[] | undefined {
  if (raw === undefined) return undefined
  if (type !== 'number') {
    issues.push({ source, message: `字段 "${key}" 的 chips 只能用于 number 字段` })
    return undefined
  }
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const chips: SettingsChip[] = []
  for (const chipRaw of raw) {
    if (!isRecord(chipRaw)) continue
    const label = readString(chipRaw.label)?.trim()
    const value = chipRaw.value
    if (!label || typeof value !== 'number' || !Number.isFinite(value)) continue
    chips.push({ label, value })
  }
  return chips.length > 0 ? chips : undefined
}

function readOptions(
  raw: unknown,
  key: string,
  type: unknown,
  source: string,
  issues: SettingsIssue[]
): SettingsOption[] {
  if (raw === undefined) {
    if (type === 'enum') issues.push({ source, message: `字段 "${key}" 是 enum，必须给 options` })
    return []
  }
  if (!Array.isArray(raw)) {
    issues.push({ source, message: `字段 "${key}" 的 options 必须是数组` })
    return []
  }
  if (type !== 'enum') {
    if (raw.length > 0) issues.push({ source, message: `字段 "${key}" 不是 enum，options 必须为空` })
    return []
  }
  if (raw.length === 0) {
    issues.push({ source, message: `字段 "${key}" 的 options 不能为空` })
    return []
  }

  const options: SettingsOption[] = []
  const seen = new Set<string>()
  for (const [index, optionRaw] of raw.entries()) {
    if (!isRecord(optionRaw)) {
      issues.push({ source, message: `字段 "${key}" 的 options[${index}] 必须是对象` })
      continue
    }
    const value = readString(optionRaw.value)?.trim()
    const label = readString(optionRaw.label)?.trim()
    if (!value || value.length > 64) {
      issues.push({ source, message: `字段 "${key}" 的 options[${index}].value 必须是 1–64 个字符` })
      continue
    }
    if (!label || label.length > 64) {
      issues.push({ source, message: `字段 "${key}" 的 options[${index}].label 必须是 1–64 个字符` })
      continue
    }
    if (seen.has(value)) {
      issues.push({ source, message: `字段 "${key}" 的 options 出现重复 value "${value}"` })
      continue
    }
    seen.add(value)
    options.push({ value, label })
  }
  return options
}

/**
 * number 字段的取值范围声明。
 * 只在 type=number 时读取；其它类型写了 min/max/step 视为形状错误（避免误以为生效）。
 */
function readNumberRange(
  raw: Record<string, unknown>,
  key: string,
  type: unknown,
  source: string,
  issues: SettingsIssue[]
): { min?: number; max?: number; step?: number } {
  const hasAny = raw.min !== undefined || raw.max !== undefined || raw.step !== undefined
  if (type !== 'number') {
    if (hasAny) {
      issues.push({ source, message: `字段 "${key}" 不是 number，不能声明 min / max / step` })
    }
    return {}
  }

  const readBound = (name: 'min' | 'max' | 'step'): number | undefined => {
    const value = raw[name]
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push({ source, message: `字段 "${key}" 的 ${name} 必须是有限数字` })
      return undefined
    }
    if (name === 'step' && value <= 0) {
      issues.push({ source, message: `字段 "${key}" 的 step 必须大于 0` })
      return undefined
    }
    return value
  }

  const min = readBound('min')
  const max = readBound('max')
  const step = readBound('step')

  if (min !== undefined && max !== undefined && min > max) {
    issues.push({ source, message: `字段 "${key}" 的 min(${min}) 不能大于 max(${max})` })
  }

  return { min, max, step }
}

function readVisibleWhen(
  raw: unknown,
  key: string,
  source: string,
  issues: SettingsIssue[]
): SettingsVisibleWhen | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) {
    issues.push({ source, message: `字段 "${key}" 的 visibleWhen 必须是对象` })
    return undefined
  }
  const control = readString(raw.key)?.trim()
  const equals = readString(raw.equals)
  if (!control || !CONFIG_KEY.test(control)) {
    issues.push({ source, message: `字段 "${key}" 的 visibleWhen.key 不符合 a.b 路径规则` })
    return undefined
  }
  if (equals === undefined || equals.length === 0 || equals.length > 64) {
    issues.push({ source, message: `字段 "${key}" 的 visibleWhen.equals 必须是 1–64 个字符` })
    return undefined
  }
  return { key: control, equals }
}

function readTest(
  raw: unknown,
  source: string,
  groupId: string,
  issues: SettingsIssue[]
): SettingsGroupTest | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) {
    issues.push({ source, message: `分组 "${groupId}" 的 test 必须是对象` })
    return undefined
  }
  const label = readString(raw.label)?.trim()
  if (!label || label.length > 24) {
    issues.push({ source, message: `分组 "${groupId}" 的 test.label 必须是 1–24 个字符` })
    return undefined
  }

  const target = readString(raw.target)?.trim()
  if (raw.target !== undefined && target !== 'ai' && target !== 'asr') {
    issues.push({ source, message: `分组 "${groupId}" 的 test.target 只能是 ai 或 asr` })
  }

  const hint = readString(raw.hint)?.trim()
  if (raw.hint !== undefined && (!hint || hint.length > 200)) {
    issues.push({ source, message: `分组 "${groupId}" 的 test.hint 必须是 1–200 个字符` })
  }

  return { label, target: target === 'ai' || target === 'asr' ? target : undefined, hint }
}

function readSample(
  raw: unknown,
  source: string,
  groupId: string,
  issues: SettingsIssue[]
): SettingsGroupSample | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) {
    issues.push({ source, message: `分组 "${groupId}" 的 sample 必须是对象` })
    return undefined
  }
  const label = readString(raw.label)?.trim()
  if (!Array.isArray(raw.tabs) || raw.tabs.length === 0) {
    issues.push({ source, message: `分组 "${groupId}" 的 sample.tabs 必须是非空数组` })
    return undefined
  }

  const tabs: SettingsGroupSample['tabs'] = []
  for (const [index, tabRaw] of raw.tabs.entries()) {
    if (!isRecord(tabRaw)) {
      issues.push({ source, message: `分组 "${groupId}" 的 sample.tabs[${index}] 必须是对象` })
      continue
    }
    const id = readString(tabRaw.id)?.trim()
    const tabLabel = readString(tabRaw.label)?.trim()
    const code = readString(tabRaw.code)
    if (!id || !tabLabel || !code) {
      issues.push({ source, message: `分组 "${groupId}" 的 sample.tabs[${index}] 需要 id / label / code` })
      continue
    }
    tabs.push({ id, label: tabLabel, code })
  }

  if (!label || tabs.length === 0) {
    issues.push({ source, message: `分组 "${groupId}" 的 sample 不可用，已忽略` })
    return undefined
  }
  return { label, tabs }
}

function readOrder(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 9999) return null
  return Math.round(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
