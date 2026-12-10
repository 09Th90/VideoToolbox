// @version 4.22.5

/**
 * 把各积木分片合并成一份「设置清单」。
 *
 * 这里是设置页唯一的数据来源：分组顺序、字段去重、归属校验都在这里决定，
 * 渲染层只按结果循环，不再认识任何具体设置项。
 *
 * 归属规则（对应 contracts/settings.schema.json）：
 *   1. 分片的 feature 必须是一块真实注册的积木；
 *   2. 字段 key 必须出现在该积木 feature.json 的 settings 数组里；
 *   3. 字段 key 必须真实存在于默认配置（AppConfig）；Python 独占的新键
 *      （目前是 calib 六键）由路由表的白名单显式放行，避免拼错路径写出野字段；
 *   4. 同一个 key / 同一个分组 id 只能出现一次。
 */
import { DEFAULT_CONFIG } from '../../../../../shared/defaults'
import type { SettingsField, SettingsFragment, SettingsGroup, SettingsIssue } from './types'
import { routeOfKey, SETTINGS_PYTHON_ONLY_KEYS } from '../runtime/routes'

export interface SettingsOwner {
  /** feature.json 的 id（等于目录名）。 */
  id: string
  /** feature.json 的 settings 数组（本积木声明的配置键）。 */
  settings: string[]
}

export interface SettingsModel {
  groups: SettingsGroup[]
  issues: SettingsIssue[]
  /** 已生效的配置键（按分组顺序）。 */
  keys: string[]
}

export function assembleSettingsModel(
  fragments: SettingsFragment[],
  owners: SettingsOwner[],
  base: Record<string, unknown> = DEFAULT_CONFIG as unknown as Record<string, unknown>
): SettingsModel {
  const issues: SettingsIssue[] = []
  const ownerIndex = new Map(owners.map((owner) => [owner.id, new Set(owner.settings)]))

  const usedKeys = new Set<string>()
  const usedGroupIds = new Set<string>()
  const groups: SettingsGroup[] = []

  for (const fragment of fragments) {
    const declared = ownerIndex.get(fragment.feature)
    if (!declared) {
      issues.push({
        source: fragment.source,
        message: `分片声明的 feature "${fragment.feature}" 不在 feature.json 清单里，整片跳过`
      })
      continue
    }

    for (const group of fragment.groups) {
      if (usedGroupIds.has(group.id)) {
        issues.push({
          source: group.source,
          message: `分组 id "${group.id}" 重复，后出现的这一组已跳过`
        })
        continue
      }

      const fields: SettingsField[] = []
      for (const field of group.fields) {
        if (!keyExists(base, field.key) && !isPythonOnlyKey(field.key)) {
          issues.push({
            source: group.source,
            message: `字段 "${field.key}" 不在 AppConfig 默认配置里，已跳过`
          })
          continue
        }
        if (!declared.has(field.key)) {
          issues.push({
            source: group.source,
            message: `字段 "${field.key}" 未在 feature.json（${fragment.feature}）的 settings 中声明，已跳过`
          })
          continue
        }
        if (usedKeys.has(field.key)) {
          issues.push({
            source: group.source,
            message: `字段 "${field.key}" 与前面分组重复，已跳过`
          })
          continue
        }
        usedKeys.add(field.key)
        fields.push(field)
      }

      if (fields.length === 0) {
        issues.push({
          source: group.source,
          message: `分组 "${group.id}" 没有通过校验的字段，整组跳过`
        })
        continue
      }

      usedGroupIds.add(group.id)
      groups.push({ ...group, fields })
    }
  }

  groups.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))

  return {
    groups,
    issues,
    keys: groups.flatMap((group) => group.fields.map((field) => field.key))
  }
}

function keyExists(base: Record<string, unknown>, key: string): boolean {
  const parts = key.split('.')
  if (parts.length !== 2) return false
  const section = base[parts[0]]
  return isRecord(section) && Object.prototype.hasOwnProperty.call(section, parts[1])
}

/** Python 独占键必须在路由表里声明为 settings，避免白名单和写入通道脱节。 */
function isPythonOnlyKey(key: string): boolean {
  return SETTINGS_PYTHON_ONLY_KEYS.has(key) && routeOfKey(key) === 'settings'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
