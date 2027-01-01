/**
 * Hermes 校准设置快照的唯一构造入口（纯函数，不碰 fs / electron / config 服务）。
 *
 * 数据来源：
 * - AI 连接、校准参数、运行选项（fixEn / report / statsOnly）、音画证据、集群模式：
 *   一律来自原生 settings-store（settings.json）；
 * - 仅 `calibAdvanced.customReasoningEffort` 仍属 TS config（设置页「思考强度 → 自定义」），
 *   由调用方读取后传入，优先级高于下拉所选档位；
 * - `hermes.enabled` 恒为 true（CL-5 硬切后无其他校准后端，历史字段忽略）；
 *   `hermes.backgroundReview` 沿用 settings-store 值（缺省 true）。
 */
import { CALIB_MODES } from '../../shared/calib-modes'
import type { HermesCalibSettings, HermesSettingsSnapshot } from './hermes-types'
import type { StoredSettings } from './settings-store'

export interface HermesLegacyConfig {
  calibAdvanced?: Record<string, unknown> | null
}

export type CalibModeCheck = { ok: true; modeKey: string } | { ok: false; error: string }

/** 片源模式校验：请求值优先，其次 settings.json 保存值，缺省 bi；目录外的值直接拒绝。 */
export function validateCalibModeKey(candidate: string | undefined, saved: string | undefined): CalibModeCheck {
  const requested = (candidate || saved || 'bi').trim() || 'bi'
  if (!CALIB_MODES.some((mode) => mode.key === requested)) {
    return { ok: false, error: `未知片源模式：${requested}` }
  }
  return { ok: true, modeKey: requested }
}

const MAX_CLUSTER_MODELS = 8

/** 生效的思考强度：自定义值（trim 后非空）优先，其次下拉档位，最后回落 high。 */
export function resolveEffectiveEffort(selected: string, customEffort?: unknown): string {
  const custom = typeof customEffort === 'string' ? customEffort.trim() : ''
  if (custom) return custom
  const value = typeof selected === 'string' ? selected.trim() : ''
  return value || 'high'
}

/** 去掉空项 / 去重并限制最多 8 个集群成员模型名。 */
function clusterModelsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= MAX_CLUSTER_MODELS) break
  }
  return out
}

export function buildHermesSettings(
  stored: StoredSettings,
  legacyConfig?: HermesLegacyConfig | null
): HermesSettingsSnapshot {
  const rawCalib = stored.calib as unknown as Record<string, unknown>
  const calib: HermesCalibSettings = {
    chunkCues: stored.calib.chunkCues,
    maxChars: stored.calib.maxChars,
    style: stored.calib.style,
    webEnabled: stored.calib.webEnabled !== false,
    reasoningEffort: resolveEffectiveEffort(
      stored.calib.reasoningEffort,
      legacyConfig?.calibAdvanced?.customReasoningEffort
    ),
    modeKey: typeof rawCalib.modeKey === 'string' && rawCalib.modeKey.trim() ? rawCalib.modeKey.trim() : 'bi',
    mediaEnabled: stored.calib.mediaEnabled === true,
    clusterEnabled: stored.calib.clusterEnabled === true,
    clusterModels: clusterModelsOf(stored.calib.clusterModels),
    fixEn: stored.calib.fixEn === true,
    report: stored.calib.report !== false,
    statsOnly: stored.calib.statsOnly === true
  }
  return {
    ai: {
      enabled: stored.ai.enabled !== false,
      baseUrl: stored.ai.baseUrl,
      key: stored.ai.secret,
      textModel: stored.ai.textModel
    },
    calib,
    hermes: {
      enabled: true,
      backgroundReview: stored.hermes.backgroundReview !== false
    }
  }
}
