
/**
 * 设置清单的构建入口（唯一一处把 feature.json 与 settings 分片接起来的地方）。
 *
 * 构建期由 Vite 把 JSON 内联成对象：
 *   - 所有积木的 feature.json      → 归属声明（settings 数组）
 *   - 各积木自己目录下的 settings/  → 声明式设置分片
 *   - 本积木自己的分片在 groups/   → 目录 / AI / ASR 三组
 *
 * 新增一块积木要贡献设置项时，只需在它自己的 feature.json 里补上 settings，
 * 再放一个 feature 目录下的 settings/xxx.json；本文件与设置页都不用改。
 */
import { assembleSettingsModel } from './assemble'
import type { SettingsModel, SettingsOwner } from './assemble'
import { parseSettingsFragment } from './parse'
import type { SettingsFragment, SettingsIssue } from './types'

const manifestModules = import.meta.glob<Record<string, unknown>>('../../*/feature.json', {
  eager: true,
  import: 'default'
})

const fragmentModules = import.meta.glob<Record<string, unknown>>(
  ['../groups/*.json', '!../groups/calib-advanced.json', '../../*/settings/*.json'],
  { eager: true, import: 'default' }
)

function shortPath(path: string): string {
  const index = path.indexOf('/features/')
  if (index >= 0) return `features/${path.slice(index + '/features/'.length)}`
  if (path.startsWith('../groups/')) return `features/settings/${path.slice('../'.length)}`
  if (path.startsWith('../../')) return `features/${path.slice('../../'.length)}`
  return path
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOwners(): SettingsOwner[] {
  const owners: SettingsOwner[] = []
  for (const raw of Object.values(manifestModules)) {
    if (!isRecord(raw)) continue
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (!id) continue
    const settings = Array.isArray(raw.settings)
      ? raw.settings.filter((key): key is string => typeof key === 'string')
      : []
    owners.push({ id, settings })
  }
  return owners
}

function readFragments(): { fragments: SettingsFragment[]; issues: SettingsIssue[] } {
  const fragments: SettingsFragment[] = []
  const issues: SettingsIssue[] = []

  const entries = Object.entries(fragmentModules).sort(([a], [b]) => a.localeCompare(b))
  for (const [path, raw] of entries) {
    const parsed = parseSettingsFragment(raw, shortPath(path))
    issues.push(...parsed.issues)
    if (parsed.ok) fragments.push(parsed.fragment)
  }
  return { fragments, issues }
}

function buildModel(): SettingsModel {
  const owners = readOwners()
  const { fragments, issues } = readFragments()
  const model = assembleSettingsModel(fragments, owners)
  const allIssues = [...issues, ...model.issues]

  if (allIssues.length > 0) {
    console.warn(
      `[settings] settings schema 有 ${allIssues.length} 处问题（只打印 key / 路径，不含任何配置值）：\n` +
        allIssues.map((issue) => `- ${issue.source}：${issue.message}`).join('\n')
    )
  }

  return { ...model, issues: allIssues }
}

/** 设置页唯一的数据来源；顺序 = group.order，内容 = 通过校验的分片字段。 */
export const SETTINGS_MODEL: SettingsModel = buildModel()

export const SETTINGS_GROUPS = SETTINGS_MODEL.groups
export const SETTINGS_KEYS = SETTINGS_MODEL.keys
export const SETTINGS_SCHEMA_ISSUES = SETTINGS_MODEL.issues
