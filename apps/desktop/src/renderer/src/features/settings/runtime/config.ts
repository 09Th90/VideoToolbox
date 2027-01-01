
/**
 * 设置值与两份配置源之间的读写映射。
 *
 * 值来源（按路由表 runtime/routes.ts 决定）：
 *   - dirs / ai / asr：SettingsSnapshot（Python 设置服务）；
 *   - 其余分区：AppConfig（config:get / config:set）。
 *
 * 写回同样分流：
 *   - buildSettingsPatch：只打包 Python 分区，密钥留空时整键省略（保留服务端旧值）；
 *   - buildConfigPatch：只打包未迁分区，沿用原来的按分区浅合并 ConfigPatch。
 *
 * 本文件不读文件、不碰 IPC，也不打印任何配置值。
 */
import type {
  AppConfig,
  ConfigPatch,
  SettingsPatch,
  SettingsSnapshot
} from '../../../../../shared/contracts/settings'
import type { SettingsField, SettingsValue } from '../schema/types'
import {
  isCalibKey,
  isHermesKey,
  readCalibSnapshotValue,
  readHermesSnapshotValue,
  toCalibPatchValue,
  validateCalibValue
} from './calib'
import { routeOfKey } from './routes'

export function splitKey(key: string): [string, string] | null {
  const parts = key.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  return [parts[0], parts[1]]
}

export function readConfigValue(values: AppConfig, key: string): SettingsValue | undefined {
  // 唯一真源保护：AI / ASR / 目录只能从 Python 快照读，绝不回落到 TS config。
  if (routeOfKey(key) === 'settings') return undefined
  const parts = splitKey(key)
  if (!parts) return undefined
  const section = (values as unknown as Record<string, Record<string, unknown> | undefined>)[parts[0]]
  if (!section) return undefined
  const value = section[parts[1]]
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return value
  }
  return undefined
}

/**
 * 从 Python 快照读取一条设置。
 * `*.key` 是 SecretState，不是可编辑值：这里永远返回空串，让界面只显示「已配置 / 未配置」。
 */
export function readSnapshotValue(
  snapshot: SettingsSnapshot | null,
  key: string
): SettingsValue | undefined {
  if (!snapshot) return undefined
  const parts = splitKey(key)
  if (!parts) return undefined
  const [partition, field] = parts

  if (partition === 'dirs') {
    const value = (snapshot.dirs as unknown as Record<string, unknown>)[field]
    return typeof value === 'string' || typeof value === 'boolean' ? value : undefined
  }
  if (partition === 'ai' || partition === 'asr') {
    // secret / 旧表单路径 key 都是只读状态对象，不是可编辑值。
    if (field === 'secret' || field === 'key') return ''
    const value = (snapshot[partition] as unknown as Record<string, unknown>)[field]
    // ai.contextTokens 是 number（0 = 自动，>0 手动覆盖）；只认 string/boolean 会把数字丢掉，
    // 导致生效值永远落回默认 0、保存后仍显示「有未保存的改动」。
    return typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number'
      ? value
      : undefined
  }
  if (partition === 'calib') {
    // 旧宿主没有 calib 段时返回 undefined，界面用分片默认值并标注「等待 R4-02」。
    // 传完整 key（calib.xxx）：calib 适配层按 canonical 键分派字段，裸字段名永远匹配不上。
    return readCalibSnapshotValue(snapshot, key)
  }
  if (partition === 'hermes') {
    return readHermesSnapshotValue(snapshot, key)
  }
  return undefined
}

/** 宿主快照是否真的返回了某个分区；没有时用于提示「等待服务支持」。 */
export function hasSnapshotPartition(
  snapshot: SettingsSnapshot | null,
  partition: string
): boolean {
  if (!snapshot || !partition) return false
  const section = (snapshot as unknown as Record<string, unknown>)[partition]
  return typeof section === 'object' && section !== null && !Array.isArray(section)
}

/** 某字段当前显示值：按路由取快照 / 配置，取不到再退到分片默认。 */
export function effectiveValue(
  field: SettingsField,
  values: AppConfig,
  snapshot: SettingsSnapshot | null = null
): SettingsValue {
  const source =
    routeOfKey(field.key) === 'settings'
      ? readSnapshotValue(snapshot, field.key)
      : readConfigValue(values, field.key)
  return source ?? field.defaultValue
}

export function buildEffectiveValues(
  groups: { fields: SettingsField[] }[],
  values: AppConfig,
  snapshot: SettingsSnapshot | null = null
): Record<string, SettingsValue> {
  const result: Record<string, SettingsValue> = {}
  for (const group of groups) {
    for (const field of group.fields) {
      result[field.key] = effectiveValue(field, values, snapshot)
    }
  }
  return result
}

/** 只算 Python 路由字段的显示值；快照未就绪时退回分片默认（此时整组被禁用）。 */
export function buildSettingsRouteValues(
  groups: { fields: SettingsField[] }[],
  snapshot: SettingsSnapshot | null
): Record<string, SettingsValue> {
  const result: Record<string, SettingsValue> = {}
  for (const group of groups) {
    for (const field of group.fields) {
      if (routeOfKey(field.key) !== 'settings') continue
      result[field.key] = readSnapshotValue(snapshot, field.key) ?? field.defaultValue
    }
  }
  return result
}

/** 只算 config 路由字段的显示值。 */
export function buildConfigRouteValues(
  groups: { fields: SettingsField[] }[],
  values: AppConfig
): Record<string, SettingsValue> {
  const result: Record<string, SettingsValue> = {}
  for (const group of groups) {
    for (const field of group.fields) {
      if (routeOfKey(field.key) !== 'config') continue
      result[field.key] = readConfigValue(values, field.key) ?? field.defaultValue
    }
  }
  return result
}

/** 把 next 里属于指定路由的键覆盖到 previous，另一条路由的草稿保持不动。 */
export function mergeRouteValues(
  previous: Record<string, SettingsValue>,
  next: Record<string, SettingsValue>,
  route: 'settings' | 'config'
): Record<string, SettingsValue> {
  const merged = { ...previous }
  for (const [key, value] of Object.entries(next)) {
    if (routeOfKey(key) === route) merged[key] = value
  }
  return merged
}

/** 保存成功后只回填本组字段，避免把其他组的未保存草稿冲掉。 */
export function mergeGroupValues(
  previous: Record<string, SettingsValue>,
  next: Record<string, SettingsValue>,
  fields: SettingsField[]
): Record<string, SettingsValue> {
  const merged = { ...previous }
  for (const field of fields) {
    if (field.key in next) merged[field.key] = next[field.key]
  }
  return merged
}

/**
 * 其他页面（字幕校准页）保存设置后，把服务端新生效值同步进设置页草稿：
 * - 草稿仍等于旧生效值（用户没动过）→ 跟随下一版生效值；
 * - 草稿已等于新生效值（保存后回读）→ 也接受；
 * - 用户有未保存改动（脏字段）→ 保留用户输入，不被外部覆盖。
 */
export function mergeCleanValues(
  previousDraft: Record<string, SettingsValue>,
  previousEffective: Record<string, SettingsValue>,
  nextEffective: Record<string, SettingsValue>,
  keys: readonly string[]
): Record<string, SettingsValue> {
  const merged = { ...previousDraft }
  for (const key of keys) {
    if (!(key in nextEffective)) continue
    const clean = previousDraft[key] === previousEffective[key]
    if (clean || previousDraft[key] === nextEffective[key]) merged[key] = nextEffective[key]
  }
  return merged
}

export function defaultsOf(fields: SettingsField[]): Record<string, SettingsValue> {
  const result: Record<string, SettingsValue> = {}
  for (const field of fields) result[field.key] = field.defaultValue
  return result
}

export function isGroupDirty(
  fields: SettingsField[],
  draft: Record<string, SettingsValue>,
  effective: Record<string, SettingsValue>,
  clears?: Record<string, boolean>
): boolean {
  return (
    fields.some((field) => draft[field.key] !== effective[field.key]) ||
    fields.some((field) => field.type === 'secret' && clears?.[field.key] === true)
  )
}

export function countRestartFields(fields: SettingsField[]): number {
  return fields.filter((field) => field.apply === 'restart').length
}

/** 本组里有未保存改动的「重启生效」字段数量。 */
export function countDirtyRestartFields(
  fields: SettingsField[],
  draft: Record<string, SettingsValue>,
  effective: Record<string, SettingsValue>
): number {
  return fields.filter(
    (field) => field.apply === 'restart' && draft[field.key] !== effective[field.key]
  ).length
}

/**
 * 条件显示：控制字段当前值等于 visibleWhen.equals 时才渲染。
 * 布尔控制位按 `true` / `false` 比较（契约里 equals 只能是字符串），
 * 避免「决策总闸关 → 模式下拉仍显示」这类错误。
 */
export function isFieldVisible(
  field: SettingsField,
  values: Record<string, SettingsValue>
): boolean {
  if (!field.visibleWhen) return true
  const current = values[field.visibleWhen.key]
  return String(current) === field.visibleWhen.equals
}

/**
 * 打包 AI / ASR / 目录补丁。
 * - 传入 effective 时只提交有改动的字段，避免把未改的空路径（如默认数据根）一起下发；
 * - 密钥字段：空白（含只输空格）表示「保留服务端旧值」，整键不提交，绝不把空串写回去；
 * - clears 标记的密钥字段发送 clearSecret=true，只有显式点击「清除」才会删除服务端密钥；
 * - dirs.dataRoot 单独走 dataRoot 补丁：path / reset + migrate（migrate 默认 false）。
 */
export function buildSettingsPatch(
  fields: SettingsField[],
  draft: Record<string, SettingsValue>,
  effective?: Record<string, SettingsValue>,
  migrations?: Record<string, boolean>,
  clears?: Record<string, boolean>
): SettingsPatch | null {
  type PatchScalar = SettingsValue | number | string[]
  const patch: Record<string, Record<string, PatchScalar>> = {}
  let dataRoot: SettingsPatch['dataRoot']

  for (const field of fields) {
    if (routeOfKey(field.key) !== 'settings') continue
    const parts = splitKey(field.key)
    if (!parts) continue
    const draftValue = draft[field.key]
    // settings 路由里 ai.contextTokens 是 number（其余历史字段是 string / boolean）；
    // 只认 string/boolean 会把数值型改动整条丢弃，最终被判成「没有可提交的改动」。
    if (
      typeof draftValue !== 'string' &&
      typeof draftValue !== 'boolean' &&
      typeof draftValue !== 'number'
    ) {
      continue
    }
    if (effective && effective[field.key] === draftValue) {
      // 值没变，但用户可能显式标记了清除密钥；清除命令仍要下发。
      if (!(field.type === 'secret' && clears?.[field.key] === true)) continue
    }

    if (field.key === 'dirs.dataRoot') {
      const path = String(draftValue).trim()
      const migrate = migrations?.[field.key] === true
      dataRoot = path ? { path, migrate } : { reset: true, migrate }
      continue
    }

    if (field.type === 'secret' && clears?.[field.key] === true) {
      const section = patch[parts[0]] ?? {}
      section.clearSecret = true
      patch[parts[0]] = section
      continue
    }

    if (field.type === 'secret' && String(draftValue).trim() === '') continue

    // calib 数字字段在草稿里是字符串，写补丁时转成整数；style 的 auto 哨兵转回 ""。
    const value: PatchScalar | undefined = isCalibKey(field.key)
      ? toCalibPatchValue(field.key, draftValue)
      : draftValue
    if (value === undefined) continue

    const section = patch[parts[0]] ?? {}
    // 表单仍用 ai.key / asr.key 作为字段路径；写回主进程的唯一 canonical 字段是 secret。
    section[field.type === 'secret' ? 'secret' : parts[1]] = value
    patch[parts[0]] = section
  }

  const sections = Object.keys(patch)
  if (sections.length === 0 && !dataRoot) return null
  const result = patch as unknown as SettingsPatch
  if (dataRoot) result.dataRoot = dataRoot
  return result
}

/**
 * Python 路由字段的保存前校验：只拦截 calib 数字范围与 canonical 枚举这类
 * 会让服务必然拒绝的输入；其它分区沿用既有服务端校验，避免把快照里的
 * 服务端标准值（例如 ASR protocol）误判成界面选项不匹配。
 * 返回第一条可读问题；null 表示通过。
 */
export function validateSettingsFields(
  fields: SettingsField[],
  draft: Record<string, SettingsValue>
): string | null {
  for (const field of fields) {
    if (routeOfKey(field.key) !== 'settings') continue
    if (isHermesKey(field.key)) {
      const value = draft[field.key] ?? field.defaultValue
      if (typeof value !== 'boolean') return `${field.label}：必须是布尔值`
      continue
    }
    if (!isCalibKey(field.key)) continue
    const value = draft[field.key] ?? field.defaultValue
    const issue = validateCalibValue(field.key, value)
    if (issue) return `${field.label}：${issue}`
  }
  return null
}

/** 打包未迁分区补丁（ConfigPatch 语义不变，按分区浅合并；传 effective 时只提交改动）。 */
export function buildConfigPatch(
  fields: SettingsField[],
  draft: Record<string, SettingsValue>,
  effective?: Record<string, SettingsValue>
): ConfigPatch | null {
  const patch: Record<string, Record<string, SettingsValue>> = {}

  for (const field of fields) {
    if (routeOfKey(field.key) !== 'config') continue
    const parts = splitKey(field.key)
    if (!parts) continue
    const value = draft[field.key]
    if (
      typeof value !== 'string' &&
      typeof value !== 'boolean' &&
      typeof value !== 'number'
    ) {
      continue
    }
    if (effective && effective[field.key] === value) continue
    const section = patch[parts[0]] ?? {}
    section[parts[1]] = value
    patch[parts[0]] = section
  }

  const sections = Object.keys(patch)
  if (sections.length === 0) return null
  return patch as unknown as ConfigPatch
}

/**
 * config 路由字段的保存前校验。
 *
 * 这里是「联合类型枚举」的收窄点：写入值必须命中该字段声明的 options，
 * 否则一律拒绝，绝不把 string 直接塞进 TranslateService 这类联合类型字段。
 * number 字段同理按 min / max 拦截，避免把 0 线程数或 999 线程数写进配置。
 * 返回第一条可读问题；null 表示通过。
 */
export function validateConfigFields(
  fields: SettingsField[],
  draft: Record<string, SettingsValue>
): string | null {
  for (const field of fields) {
    if (routeOfKey(field.key) !== 'config') continue
    const value = draft[field.key] ?? field.defaultValue

    if (field.type === 'enum') {
      const allowed = field.options.map((option) => option.value)
      if (typeof value !== 'string' || !allowed.includes(value)) {
        return `${field.label}：只能取 ${allowed.join(' / ')} 之一，当前是「${String(value)}」。`
      }
      continue
    }

    if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `${field.label}：必须是数字，当前是「${String(value)}」。`
      }
      if (field.min !== undefined && value < field.min) {
        return `${field.label}：不能小于 ${field.min}，当前是 ${value}。`
      }
      if (field.max !== undefined && value > field.max) {
        return `${field.label}：不能大于 ${field.max}，当前是 ${value}。`
      }
      continue
    }

    if (field.type === 'boolean' && typeof value !== 'boolean') {
      return `${field.label}：必须是开关值。`
    }
    if ((field.type === 'string' || field.type === 'path' || field.type === 'secret') && typeof value !== 'string') {
      return `${field.label}：必须是文本。`
    }
  }
  return null
}

/** 供测试断言：补丁实际覆盖到的分区名。 */
export function partitionsOfPatch(
  patch: SettingsPatch | ConfigPatch | null
): string[] {
  return patch ? Object.keys(patch) : []
}
