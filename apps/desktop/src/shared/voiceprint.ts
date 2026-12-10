// @version 4.22.5

/**
 * 声纹（主播声纹）共享口径：请求 / 结果类型与文件命名、名单归并的纯函数。
 *
 * 文件名规则逐字对齐 Python `features/voiceprint/speaker_voiceprint.template_path`：
 * 去掉 `\ / : * ? " < > |`、空名回落「主播」、与名称 selection 撞名时加 `_声纹`，
 * 否则 `selection.json`（启用名单）会被当成模板覆盖，表现为「录完就消失」。
 */
import type { VoiceprintCallResult, VoiceprintStatus } from './types'

export const VOICEPRINT_DIR_NAME = 'voiceprint'
export const VOICEPRINT_SELECTION_FILE = 'selection.json'
const UNSAFE = new Set(Array.from('\\/:*?"<>|'))
const FALLBACK_NAME = '主播'

/** 与 Python `template_path` 同名规则，返回文件名（不含目录）。 */
export function templateFileName(name: string): string {
  const safe = Array.from(String(name ?? '')).filter((ch) => !UNSAFE.has(ch)).join('').trim() || FALLBACK_NAME
  const fixed = safe.toLowerCase() === 'selection' ? `${safe}_声纹` : safe
  return `${fixed}.json`
}

/** 模板名 = 文件名去扩展名；`selection.json` 不是模板。 */
export function templateNameOf(file: string): string | null {
  const lower = file.toLowerCase()
  if (!lower.endsWith('.json')) return null
  const name = file.slice(0, -5)
  return name.toLowerCase() === 'selection' ? null : name
}

/** 读-改-写：只动 `enabled`，保留 auto_filter / filter_mode 等未知键。 */
export function withSelection(obj: Record<string, unknown> | null, names: string[], now: string): Record<string, unknown> {
  return { ...(obj ?? {}), enabled: names, updated: now }
}

/** 只保留真实存在的模板，按用户勾选顺序去重。 */
export function normalizeSelection(names: readonly string[], templates: readonly string[]): string[] {
  const have = new Set(templates)
  const out: string[] = []
  for (const raw of names ?? []) {
    const name = String(raw)
    if (have.has(name) && !out.includes(name)) out.push(name)
  }
  return out
}

export function toStatus(
  templates: string[],
  selection: string[],
  autoFilter: boolean,
  filterMode: 'precision' | 'recall',
  dir: string
): VoiceprintStatus {
  return {
    templates: [...templates].sort(),
    selection,
    autoFilter,
    filterMode,
    dir
  }
}

export type VoiceprintCallOutcome = VoiceprintCallResult
