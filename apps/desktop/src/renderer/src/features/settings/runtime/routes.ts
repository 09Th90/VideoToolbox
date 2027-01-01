
/**
 * 设置写入路由表（纯函数，不碰 IPC、不碰 React）。
 *
 * 唯一真源划分：
 *   - dirs / ai / asr / calib → `settings`：由 Python 设置服务持有，经 settings:patch 写入；
 *   - 其余分区（translate / …）→ `config`：继续走 config.save。
 *
 * calib 的特殊之处：六个字段是 Python 契约的新键（chunkCues / maxChars / …），
 * AppConfig 里只有旧 blockSize / blockChars / … 历史快照，因此 assemble 的
 * 「key 必须在默认配置里」校验由 SETTINGS_PYTHON_ONLY_KEYS 显式白名单放行。
 * 白名单只允许这六个确定拼写，避免把 typo 写进 Python。
 */
import type { SettingsField, SettingsGroup } from '../schema/types'

export type SettingsRoute = 'settings' | 'config'

/** 路由表：分区名 → 写入通道。新增 Python 分区时才需要改这里。 */
export const SETTINGS_PARTITION_ROUTES: Readonly<Record<string, SettingsRoute>> = {
  dirs: 'settings',
  ai: 'settings',
  asr: 'settings',
  calib: 'settings',
  hermes: 'settings'
}

/**
 * 不存在于 AppConfig、但由设置服务（原生 settings-store）真实持有的键。
 * 这里登记 U-07 冻结的六个 calib 键 + v3 W7 的 agentV3 开关；其它分区仍要求 key 在默认配置里。
 */
export const SETTINGS_PYTHON_ONLY_KEYS: ReadonlySet<string> = new Set([
  'calib.chunkCues',
  'calib.maxChars',
  'calib.style',
  'calib.thinking',
  'calib.webEnabled',
  'calib.reasoningEffort',
  'calib.agentV3',
  'calib.modeKey',
  'calib.mediaEnabled',
  'calib.clusterEnabled',
  'calib.clusterModels',
  'hermes.enabled',
  'hermes.backgroundReview'
])

/** 未在表中登记的分区一律回退到 TS 配置，保持未迁组行为不变。 */
export const DEFAULT_SETTINGS_ROUTE: SettingsRoute = 'config'

export function partitionOfKey(key: string): string {
  const parts = key.split('.')
  return parts.length >= 2 ? parts[0] : ''
}

/** 单条 key 的路由。 */
export function routeOfKey(key: string): SettingsRoute {
  return SETTINGS_PARTITION_ROUTES[partitionOfKey(key)] ?? DEFAULT_SETTINGS_ROUTE
}

export function routeOfField(field: Pick<SettingsField, 'key'>): SettingsRoute {
  return routeOfKey(field.key)
}

/** 整组路由；一组里混了两个分区时返回 mixed（保存时会按分区分别提交）。 */
export function routeOfGroup(group: Pick<SettingsGroup, 'fields'>): SettingsRoute | 'mixed' {
  const routes = new Set(group.fields.map(routeOfField))
  if (routes.size === 0) return DEFAULT_SETTINGS_ROUTE
  if (routes.size === 1) return [...routes][0]
  return 'mixed'
}

/** 拆出一组里属于某条路由的字段。 */
export function fieldsOfRoute(
  fields: readonly SettingsField[],
  route: SettingsRoute
): SettingsField[] {
  return fields.filter((field) => routeOfField(field) === route)
}

/** 路由的中文展示名（只用于界面标注，不含任何通道名）。 */
export const SETTINGS_ROUTE_LABELS: Readonly<Record<SettingsRoute | 'mixed', string>> = {
  settings: 'Python 设置服务',
  config: 'TS 配置（config.save）',
  mixed: '混合路由（按分区分别写入）'
}

export function routeLabel(route: SettingsRoute | 'mixed'): string {
  return SETTINGS_ROUTE_LABELS[route]
}
