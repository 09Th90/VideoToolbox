// @version 4.22.5

import { createHash } from 'node:crypto'
import type { PresetSnapshot, RoundKind } from '@vt/calib-registry'

/**
 * v3 W5：三轮预设（计划 §5.1）。
 * 每个预设是不可变快照：prompt/rules 版本 + 工具 allowlist + 分块/校验/反馈/预算策略。
 * 预设变更 ⇒ PRESET_VERSION 递增；旧 run 按 registry 里记录的快照回放。
 */

export const PRESET_VERSION = '1.3.0'

export interface ChunkPolicy {
  maxCues: number
  maxChars: number
  sentenceAware: boolean
}

export interface ValidationPolicy {
  /** smart = term 起步，hot==0 且双语带参考行自动改派 rewrite（权威引擎语义）。 */
  style: 'term' | 'rewrite' | 'smart'
  /** 收尾跨 cue 一致性终检（R2 必开）。 */
  consistency: boolean
  /** 已采纳文本回退硬拒（PREV_CHANGE_CONFLICT，cue_anchor 键）。 */
  prevConflict: boolean
  /** soft 语义违规是否交由模型带证裁断；结构硬契约永不放权。 */
  adjudication: 'off' | 'soft'
  /** 单块最多接受的裁断条数（仅 soft 生效，上限 3）。 */
  maxOverridesPerChunk: number
}

export interface FeedbackPolicy {
  /** 拒绝原因回喂轮数上限；仍失败该块降级保留基线并记 blocker。 */
  maxRounds: number
}

export interface RoundBudget {
  maxTurns: number
  maxToolCalls: number
  budgetMs: number
}

export interface RoundPreset {
  round: RoundKind
  presetVersion: string
  promptVersion: string
  rulesVersion: string
  /** 模型可见证据工具（commit 永不暴露，ADR-108）。 */
  toolAllowlist: readonly string[]
  chunkPolicy: ChunkPolicy
  validationPolicy: ValidationPolicy
  feedbackPolicy: FeedbackPolicy
  budget: RoundBudget
  roundNo: number
  /** 起点工件角色：R1 原始源；R2 一校产物；SUMMARY 二校产物。 */
  start: 'source' | 'r1_out' | 'r2_out'
  /** SUMMARY 只读：不改任何字幕文本。 */
  readOnly: boolean
}

const EVIDENCE_TOOLS: readonly string[] = [
  'kb_lookup',
  'web_search',
  'web_fetch',
  'calib_check_candidate',
  'srt_context'
]

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item)
    Object.freeze(value)
  }
  return value
}

export const ROUND_PRESETS: Readonly<Record<RoundKind, RoundPreset>> = deepFreeze({
  R1: {
    round: 'R1',
    presetVersion: PRESET_VERSION,
    promptVersion: 'calib-r1@2',
    rulesVersion: 'authoritative-kb@1',
    toolAllowlist: EVIDENCE_TOOLS,
    // 正确率优先：小块 + 整句改写 + 高预算。块越小，模型越会逐句对着英文行核。
    chunkPolicy: { maxCues: 16, maxChars: 2400, sentenceAware: true },
    validationPolicy: { style: 'rewrite', consistency: true, prevConflict: false, adjudication: 'soft', maxOverridesPerChunk: 3 },
    feedbackPolicy: { maxRounds: 4 },
    budget: { maxTurns: 12, maxToolCalls: 48, budgetMs: 900000 },
    roundNo: 1,
    start: 'source',
    readOnly: false
  },
  R2: {
    round: 'R2',
    presetVersion: PRESET_VERSION,
    promptVersion: 'calib-r2@2',
    rulesVersion: 'authoritative-kb@1',
    toolAllowlist: EVIDENCE_TOOLS,
    chunkPolicy: { maxCues: 20, maxChars: 3000, sentenceAware: true },
    validationPolicy: { style: 'rewrite', consistency: true, prevConflict: true, adjudication: 'soft', maxOverridesPerChunk: 3 },
    feedbackPolicy: { maxRounds: 4 },
    budget: { maxTurns: 16, maxToolCalls: 64, budgetMs: 900000 },
    roundNo: 2,
    start: 'r1_out',
    readOnly: false
  },
  SUMMARY: {
    round: 'SUMMARY',
    presetVersion: PRESET_VERSION,
    promptVersion: 'calib-meta@1',
    rulesVersion: 'authoritative-kb@1',
    toolAllowlist: ['kb_lookup', 'srt_context'],
    chunkPolicy: { maxCues: 40, maxChars: 6000, sentenceAware: true },
    validationPolicy: { style: 'term', consistency: false, prevConflict: false, adjudication: 'off', maxOverridesPerChunk: 0 },
    feedbackPolicy: { maxRounds: 1 },
    budget: { maxTurns: 4, maxToolCalls: 8, budgetMs: 120000 },
    roundNo: 3,
    start: 'r2_out',
    readOnly: true
  }
})

export function presetFor(round: RoundKind): RoundPreset {
  return ROUND_PRESETS[round]
}

/** 预设内容哈希：model_config_hash 口径（ canonical JSON → sha256 前 16 位）。 */
export function presetHash(preset: RoundPreset): string {
  return createHash('sha256').update(JSON.stringify(preset)).digest('hex').slice(0, 16)
}

export function presetSnapshot(preset: RoundPreset): PresetSnapshot {
  return {
    presetVersion: preset.presetVersion,
    promptVersion: preset.promptVersion,
    rulesVersion: preset.rulesVersion,
    modelConfigHash: presetHash(preset),
    chunkPolicy: { ...preset.chunkPolicy }
  }
}

/** run 级分块覆盖：只克隆 preset，不改动冻结的 ROUND_PRESETS。 */
export function withChunkPolicy(
  preset: RoundPreset,
  policy?: Pick<ChunkPolicy, 'maxCues' | 'maxChars'> & Partial<Pick<ChunkPolicy, 'sentenceAware'>>
): RoundPreset {
  if (!policy) return preset
  return {
    ...preset,
    chunkPolicy: {
      ...preset.chunkPolicy,
      ...policy,
      sentenceAware: policy.sentenceAware ?? preset.chunkPolicy.sentenceAware
    }
  }
}