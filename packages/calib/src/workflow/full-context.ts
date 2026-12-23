import { createHash } from 'node:crypto'
import type { CalibCue } from './proposer.js'

/**
 * v1.2 全文投喂 + 1h 前缀缓存 + AI 自主分块校验公共模块。
 * - 渲染结果严格确定性、无任何动态字段（runId/时间/块号），确保同一轮前缀逐字节一致。
 * - 供应商无关：不假设特定供应商缓存字段、TTL 或计价系数。
 */

export interface PlanChunkWithMeta {
  chunkId: string
  startIndex: number
  endIndex: number
  cueCount: number
  title?: string
  summary?: string
}

export interface AiPlanOverview {
  overall: string
  termDecisions?: string[]
  continuityNotes?: string[]
  chunks: Array<{ title?: string; summary?: string; startIndex: number; endIndex: number }>
}

export interface FullContextBudget {
  windowTokens: number
  inputBudget: number
  prefixCap: number
  glossaryCap: number
  officialCap: number
  dynReserve: number
  mode: 'full' | 'lean'
}

export type PrefixCacheState = 'COLD' | 'WARMING' | 'WARM' | 'RENEWING' | 'EXPIRED'

export type PrefixCacheAction = 'none' | 'warm' | 'renew' | 'rewarm'

/**
 * 紧凑确定性渲染全片字幕（L3，不可变轮次基线）。
 * 严禁加入 runId、当前时间戳、块号等动态信息。
 */
export function renderFullSubtitle(cues: readonly CalibCue[]): string {
  const lines: string[] = ['【全片字幕（只读基线，紧凑格式）】']
  for (const cue of cues) {
    const joined = cue.lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('｜')
    lines.push(`#${cue.cueIndex} [${cue.timing}] ${joined}`)
  }
  return lines.join('\n')
}

/** 渲染 L6：AI 全片总纲与分块目录（PLAN 完成后固定）。 */
export function renderOverview(
  meta: { overall?: string; termDecisions?: readonly string[]; continuityNotes?: readonly string[] },
  chunks: readonly PlanChunkWithMeta[]
): string {
  const parts: string[] = ['【全片总纲与分块】']
  if (meta.overall?.trim()) {
    parts.push(`overall: ${meta.overall.trim()}`)
  }
  if (meta.termDecisions?.length) {
    parts.push('termDecisions:')
    meta.termDecisions.forEach((item, idx) => {
      parts.push(`  ${idx + 1}) ${item.trim()}`)
    })
  }
  if (meta.continuityNotes?.length) {
    parts.push('continuityNotes:')
    for (const note of meta.continuityNotes) {
      parts.push(`  - ${note.trim()}`)
    }
  }
  if (chunks.length) {
    parts.push('chunks:')
    for (const chunk of chunks) {
      const title = chunk.title ? `《${chunk.title}》` : ''
      const summary = chunk.summary ? `：${chunk.summary}` : ''
      parts.push(`  - ${chunk.chunkId}${title}#${chunk.startIndex}–#${chunk.endIndex}（${chunk.cueCount}条）${summary}`)
    }
  }
  return parts.join('\n')
}

/** 计算前缀缓存指纹（端点 + 模型 + 采样参数 + 前缀文本）。 */
export function computePrefixHash(input: {
  endpointId: string
  model: string
  params?: Record<string, unknown>
  prefixBytes: string
}): string {
  const normalizedEndpoint = input.endpointId.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  const paramsJson = JSON.stringify(input.params ?? {}, Object.keys(input.params ?? {}).sort())
  const payload = `${normalizedEndpoint}\n${input.model}\n${paramsJson}\n${input.prefixBytes}`
  return createHash('sha256').update(payload, 'utf8').digest('hex')
}

/**
 * 窗口预算解析（v1.2 §4.5.6）：
 * - ≥512K 基线：inputBudget = W - 32768 - 8192 = 471,040；prefixCap = min(360,000, inputBudget - 8,192)。
 * - ≤128K 自动降档为 lean 精简档：prefixCap = min(70,000, inputBudget - 8,192)，不装 L4/L5 知识包。
 */
export function resolveFullContextBudget(
  windowTokens: number,
  options?: {
    prefixMaxTokens?: number
    glossaryMaxTokens?: number
    officialMaxTokens?: number
    kbEnabled?: boolean
    outputReserve?: number
    safetyMargin?: number
    dynReserve?: number
  }
): FullContextBudget {
  const w = Math.max(32_000, Math.floor(windowTokens || 128_000))
  const isLean = w < 200_000 || options?.kbEnabled === false
  const outReserve = options?.outputReserve ?? (isLean ? 16_000 : 32_768)
  const safety = options?.safetyMargin ?? (isLean ? 4_096 : 8_192)
  const dynReserve = options?.dynReserve ?? 8_192
  const inputBudget = Math.max(16_000, w - outReserve - safety)
  const defaultPrefixCap = isLean ? 70_000 : 360_000
  const prefixCap = Math.min(options?.prefixMaxTokens ?? defaultPrefixCap, Math.max(8_000, inputBudget - dynReserve))
  return {
    windowTokens: w,
    inputBudget,
    prefixCap,
    glossaryCap: isLean ? 0 : (options?.glossaryMaxTokens ?? 120_000),
    officialCap: isLean ? 0 : (options?.officialMaxTokens ?? 180_000),
    dynReserve,
    mode: isLean ? 'lean' : 'full'
  }
}

/**
 * 通用 1h 前缀缓存生命周期看护（v1.2 §4.5.4）：
 * - TTL=3600s，提前 600s（50min）触发 renew touch；
 * - ≥3600s 触发 rewarm 重建；
 * - 可观测模式下连续 2 块 cachedTokens===0 触发提前失效自适应并缩短本轮续期间隔。
 */
export class PrefixCacheTracker {
  state: PrefixCacheState = 'COLD'
  lastConfirmedAt = 0
  consecutiveZeroHits = 0
  private effectiveTtlMs: number
  private readonly leadMs: number

  constructor(
    ttlSeconds = 3600,
    leadSeconds = 600,
    lastWarmAtIso?: string | null
  ) {
    this.effectiveTtlMs = Math.max(60, ttlSeconds) * 1000
    this.leadMs = Math.max(0, leadSeconds) * 1000
    if (lastWarmAtIso) {
      const parsed = Date.parse(lastWarmAtIso)
      if (Number.isFinite(parsed) && parsed > 0) {
        this.lastConfirmedAt = parsed
        this.state = 'WARM'
      }
    }
  }

  /** 判断在发起下一个业务请求前是否需要 warm / renew / rewarm。 */
  nextAction(nowMs = Date.now()): PrefixCacheAction {
    if (this.state === 'COLD' || this.lastConfirmedAt <= 0) return 'warm'
    const ageMs = nowMs - this.lastConfirmedAt
    if (ageMs >= this.effectiveTtlMs) {
      this.state = 'EXPIRED'
      return 'rewarm'
    }
    if (ageMs >= Math.max(30_000, this.effectiveTtlMs - this.leadMs)) {
      this.state = 'RENEWING'
      return 'renew'
    }
    return 'none'
  }

  markWarmed(nowMs = Date.now()): void {
    this.lastConfirmedAt = nowMs
    this.state = 'WARM'
    this.consecutiveZeroHits = 0
  }

  /**
   * 记录一次业务请求的缓存观测结果；若判定提前失效则返回 true（调用方应补预热）。
   */
  recordObservation(params: {
    observable?: boolean
    cachedTokens?: number
    nowMs?: number
    /** 命中门槛：cachedTokens 低于该值按 0 命中计（防止 system-only 的小命中被当成全文前缀命中）。 */
    minHitTokens?: number
    /** 冷启动（从未确认过命中）允许的连续 0 命中次数；默认 3（领跑者冷写 + 最多 1 次竞态 miss）。 */
    coldMissLimit?: number
  }): boolean {
    const now = params.nowMs ?? Date.now()
    if (!params.observable) {
      // 不可观测：不能确认缓存有效，不刷新 lastConfirmedAt、不标 WARM；
      // 由调用方（runner）决定是否回退块级上下文，避免盲付全片前缀 Prefill。
      return false
    }
    const cached = params.cachedTokens ?? 0
    const floor = Math.max(1, params.minHitTokens ?? 1)
    if (cached >= floor) {
      this.lastConfirmedAt = now
      this.state = 'WARM'
      this.consecutiveZeroHits = 0
      return false
    }
    this.consecutiveZeroHits += 1
    const missLimit = this.lastConfirmedAt > 0 ? 2 : Math.max(1, params.coldMissLimit ?? 3)
    if (this.consecutiveZeroHits >= missLimit) {
      // 冷启动从未确认过（lastConfirmedAt=0）也判失效：连续多次 0 命中说明前缀根本没被缓存。
      if (this.lastConfirmedAt > 0) {
        const observedAge = Math.max(60_000, now - this.lastConfirmedAt)
        this.effectiveTtlMs = Math.min(this.effectiveTtlMs, Math.floor(observedAge * 0.8))
      }
      this.state = 'COLD'
      this.consecutiveZeroHits = 0
      return true
    }
    return false
  }
}

/**
 * 严格校验 AI 自主分块输出（v1.2 §4.3.2）：
 * - 连续覆盖 1..totalCues，无重叠、无遗漏、不越界；
 * - 单块 cueCount <= maxBlockCues。
 */
export function validateAiPlanV2(
  plan: AiPlanOverview | null | undefined,
  totalCues: number,
  maxBlockCues = 320
): { ok: true; chunks: PlanChunkWithMeta[] } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!plan || typeof plan !== 'object') {
    return { ok: false, errors: ['计划不是有效对象'] }
  }
  if (!Array.isArray(plan.chunks) || plan.chunks.length === 0) {
    return { ok: false, errors: ['chunks 必须为非空数组'] }
  }
  if (totalCues < 1) {
    return { ok: false, errors: ['totalCues 必须 >= 1'] }
  }
  const chunks: PlanChunkWithMeta[] = []
  let expectedStart = 1
  for (let i = 0; i < plan.chunks.length; i += 1) {
    const item = plan.chunks[i]
    const s = Number(item.startIndex)
    const e = Number(item.endIndex)
    const label = `chunk-${String(i + 1).padStart(3, '0')}`
    if (!Number.isInteger(s) || !Number.isInteger(e)) {
      errors.push(`${label} 的 startIndex/endIndex 必须是整数`)
      continue
    }
    if (s < 1 || e > totalCues || s > e) {
      errors.push(`${label} 范围非法：${s}..${e}（合法 1..${totalCues}）`)
      continue
    }
    if (s !== expectedStart) {
      errors.push(`${label} 与前块不连续：期望 startIndex=${expectedStart}，实际=${s}`)
    }
    const cueCount = e - s + 1
    if (cueCount > maxBlockCues) {
      errors.push(`${label} cue 数超限：${cueCount} > maxBlockCues=${maxBlockCues}`)
    }
    chunks.push({
      chunkId: label,
      startIndex: s,
      endIndex: e,
      cueCount,
      ...(item.title?.trim() ? { title: item.title.trim() } : {}),
      ...(item.summary?.trim() ? { summary: item.summary.trim() } : {})
    })
    expectedStart = e + 1
  }
  if (expectedStart !== totalCues + 1 && errors.length === 0) {
    errors.push(`末块未覆盖到 totalCues=${totalCues}（当前仅到 ${expectedStart - 1}）`)
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, chunks }
}
