// @version 4.22.5

/**
 * settings 积木的公共入口。
 * 自动发现由 app/feature-registry.ts 扫描 feature.json + page.tsx 完成；
 * 本积木不再提供旧页面兼容入口，整目录移走后不会有外部生产引用。
 */
export { SettingsFeaturePage } from './page'
export { SETTINGS_GROUPS, SETTINGS_KEYS, SETTINGS_MODEL, SETTINGS_SCHEMA_ISSUES } from './schema/registry'
export { assembleSettingsModel } from './schema/assemble'
export { parseSettingsFragment } from './schema/parse'
export type { SettingsOwner, SettingsModel } from './schema/assemble'
export type {
  SettingsApply,
  SettingsField,
  SettingsFragment,
  SettingsGroup,
  SettingsGroupTest,
  SettingsIssue,
  SettingsOption,
  SettingsType,
  SettingsValue,
  SettingsVisibleWhen
} from './schema/types'
