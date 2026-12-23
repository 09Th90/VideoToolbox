
import {
  digestReminders,
  estimateTokens,
  microcompact,
  type SemanticDigest
} from '../memory/index.js'
import { blockBudget, type BudgetOptions } from './budget.js'
import { SpillStore, spillPlaceholder, type SpillResult } from './spill.js'

/**
 * v3 W6：ContextBuilder（计划 §6.3）。
 * 组装顺序：system+工具schema+输出schema → 本块cue → hot规则 → digest(保真部分)
 *           → prev_changes → 证据。
 * 超预算裁剪顺序：社区级证据 → 低相关规则 → spill 大工具结果 → microcompact digest → 二分块。
 */

export type PartKind =
  | 'system'
  | 'tool-schema'
  | 'output-schema'
  | 'full-subtitle'
  | 'knowledge-glossary'
  | 'knowledge-official'
  | 'overview'
  | 'global-evidence'
  | 'chunk-cues'
  | 'hot-rules'
  | 'official'
  | 'term-evidence'
  | 'digest'
  | 'prev-changes'
  | 'evidence'

const ORDER: Record<PartKind, number> = {
  system: 0,
  'tool-schema': 1,
  'output-schema': 2,
  // v1.2：稳定前缀层（字节稳定、protected=true，严禁被裁剪）。
  'full-subtitle': 2.1,
  'knowledge-glossary': 2.2,
  'knowledge-official': 2.3,
  overview: 2.4,
  // 全局专名证据表（run 级、各块逐字节一致）：紧跟总纲，fullContext 下受保护进前缀；
  // 块级模式也排在热规则/块字幕前，跨块共享前缀。
  'global-evidence': 2.45,
  // P0-2：稳定共享层排在动态 chunk-cues 之前，最大化 KV 前缀缓存命中率。
  'hot-rules': 3,
  // 官方中文是二校的逐句依据，优先于专名证据/剧情记忆。
  official: 4,
  'term-evidence': 4.5,
  digest: 5,
  'prev-changes': 6,
  'chunk-cues': 7,
  evidence: 8
}

export interface ContextPart {
  kind: PartKind
  text: string
  /** 相关度 0..1：证据/规则裁剪时低相关先丢。 */
  relevance?: number
  /** 大工具结果标记：超 maxInlineTokens 自动 spill。 */
  spillRef?: { tool: string; argsHash: string }
  /** v1.2：受保护前缀层，裁剪循环绝不丢弃。 */
  protected?: boolean
}

export interface AssembleResult {
  text: string
  tokens: number
  budget: number
  trimmed: string[]
  spilled: SpillResult[]
  /** 裁剪穷尽仍超预算 ⇒ 调用方二分块（不静默截断）。 */
  needsBisect: boolean
  reminders: string[]
}

export interface ContextBuilderOptions extends BudgetOptions {
  spill?: SpillStore
  maxInlineTokens?: number
  digestBudgetTokens?: number
  /** v1.2：全文模式允许直接指定 inputBudget = W - O - B，绕过旧 blockBudget 上限。 */
  budgetOverride?: number
}

export class ContextBuilder {
  private readonly budget: number
  private readonly maxInline: number
  private readonly digestBudget: number

  constructor(private readonly options: ContextBuilderOptions) {
    this.budget = options.budgetOverride ?? blockBudget(options)
    this.maxInline = options.maxInlineTokens ?? 1500
    this.digestBudget = options.digestBudgetTokens ?? Math.floor(this.budget * 0.25)
  }

  budgetTokens(): number {
    return this.budget
  }

  assemble(parts: ContextPart[], digest?: SemanticDigest): AssembleResult {
    const trimmed: string[] = []
    const spilled: SpillResult[] = []
    let compacted = false
    const working = [...parts].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])

    // D4：大工具结果先 spill（头/尾预览 + 取回提示）；跳过 protected 前缀层。
    if (this.options.spill) {
      for (let i = 0; i < working.length; i += 1) {
        const part = working[i]
        if (!part.protected && part.spillRef && estimateTokens(part.text) > this.maxInline) {
          const result = this.options.spill.put(part.spillRef.tool, part.spillRef.argsHash, part.text)
          spilled.push(result)
          working[i] = { ...part, text: spillPlaceholder(result) }
          trimmed.push(`spill:${part.spillRef.tool}`)
        }
      }
    }

    const size = (): number => estimateTokens(working.map((part) => part.text).join('\n'))
    const drop = (index: number, label: string): void => {
      working.splice(index, 1)
      trimmed.push(label)
    }

    // 1) 社区级证据（低相关）先丢。
    while (size() > this.budget) {
      const candidates = working
        .map((part, index) => ({ part, index }))
        .filter(({ part }) => !part.protected && part.kind === 'evidence' && (part.relevance ?? 1) < 0.5)
        .sort((a, b) => (a.part.relevance ?? 1) - (b.part.relevance ?? 1))
      if (!candidates.length) break
      drop(candidates[0].index, 'evidence:community')
    }
    // 2) 低相关规则（hot 头部保留，尾部 warm 先丢）。
    while (size() > this.budget) {
      const index = working.findIndex((part) => !part.protected && part.kind === 'hot-rules' && (part.relevance ?? 1) < 0.7)
      if (index < 0) break
      drop(index, 'rules:low-relevance')
    }
    // 3) 剩余大证据 spill。
    if (this.options.spill) {
      for (let i = 0; i < working.length && size() > this.budget; i += 1) {
        const part = working[i]
        if (!part.protected && part.kind === 'evidence' && estimateTokens(part.text) > this.maxInline) {
          const ref = part.spillRef ?? { tool: 'evidence', argsHash: `${i}-${estimateTokens(part.text)}` }
          const result = this.options.spill.put(ref.tool, ref.argsHash, part.text)
          spilled.push(result)
          working[i] = { ...part, text: spillPlaceholder(result) }
          trimmed.push('spill:evidence')
        }
      }
    }
    // 4) microcompact digest（confirmed/unresolved 保真）。
    if (digest && size() > this.budget) {
      const index = working.findIndex((part) => part.kind === 'digest')
      const compactedDigest = microcompact(digest, this.digestBudget)
      const text = JSON.stringify(compactedDigest)
      if (index >= 0) working[index] = { ...working[index], text }
      else working.push({ kind: 'digest', text })
      compacted = true
      trimmed.push('digest:microcompact')
    }
    // 5) 仍超 ⇒ 二分块信号（不静默截断）。
    const needsBisect = size() > this.budget
    if (needsBisect) trimmed.push('chunk:bisect-required')

    const reminders = compacted || trimmed.length > 0 ? digestReminders() : []
    const text = [...working.map((part) => part.text), ...reminders].join('\n')
    return { text, tokens: estimateTokens(text), budget: this.budget, trimmed, spilled, needsBisect, reminders }
  }
}