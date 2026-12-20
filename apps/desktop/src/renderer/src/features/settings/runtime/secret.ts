
/**
 * 密钥相关的显示与脱敏。
 *
 * 三条硬约束（对应验收项）：
 *   1. secret 字段只显示「已配置 / 未配置」，服务端旧密钥永不回显；
 *   2. 留空保存表示保留旧值（补丁会整键省略）；
 *   3. 本积木不做任何 console 输出配置值，提示只讲 key / 分组名。
 */
import type {
  SecretState,
  SettingsSnapshot
} from '../../../../../shared/contracts/settings'
import type { SettingsField, SettingsValue } from '../schema/types'

export const SECRET_MASK = '••••••••'

export function isSecretField(field: SettingsField): boolean {
  return field.type === 'secret'
}

/**
 * 兼容旧的掩码工具（schema 冒烟仍在用）。
 * 新界面不再把服务端密钥放进 value，只用 secretStateLabel 显示状态。
 */
export function maskedDisplay(value: SettingsValue, revealed: boolean): string {
  if (revealed) return String(value)
  return String(value).length > 0 ? SECRET_MASK : ''
}

/** 从快照读取某 secret 字段的只读状态；非 secret / 未加载时返回 undefined。 */
export function secretStateForKey(
  snapshot: SettingsSnapshot | null,
  key: string
): SecretState | undefined {
  if (!snapshot) return undefined
  if (key === 'ai.key' || key === 'ai.secret') return snapshot.ai.secret
  if (key === 'asr.key' || key === 'asr.secret') return snapshot.asr.secret
  return undefined
}

/** 只回答「已配置 / 未配置」，绝不返回明文或服务端掩码。 */
export function secretStateLabel(state: SecretState | undefined): string {
  if (!state) return '未读取'
  return state.configured ? '已配置' : '未配置'
}

const SENSITIVE_KEY = /(key|secret|token|password|passwd)/i

/**
 * 供排查使用的脱敏：对象里名字像密钥的字段一律替换成 ***。
 * 设置页当前不调用它打日志——只在需要排查时用，避免把密钥带进控制台。
 */
export function redactSettings(input: unknown): unknown {
  if (Array.isArray(input)) return input.map((item) => redactSettings(item))
  if (typeof input !== 'object' || input === null) return input

  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) {
      result[key] = typeof value === 'string' && value.length > 0 ? '***' : value
    } else {
      result[key] = redactSettings(value)
    }
  }
  return result
}

