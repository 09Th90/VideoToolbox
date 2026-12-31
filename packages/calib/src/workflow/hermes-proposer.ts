/**
 * HermesProposer：把 Hermes-Agent（常驻网关 + 预置 SOUL/技能/MCP 工具面）作为
 * VideoToolbox 校准流水线的提议器（CalibProposer 契约保持不变）。
 *
 * 与 AgentProposer 的差异只在「谁来做 LLM 调用与工具循环」：
 * - AgentProposer：宿主内 LlmGateway + 自实现工具循环 + 上下文裁剪；
 * - HermesProposer：宿主只负责确定性编排与提示拼装，提议/裁断由 Hermes 网关会话完成，
 *   上下文规则、口径、技能与只读证据工具（kb_lookup / web_search / web_fetch）由预置包提供。
 *
 * 每个实例绑定自己的 Hermes 会话：同一块（含块内整改轮）复用同一会话以保留上下文，
 * 换块时释放旧会话并新建，避免历史累积把 token 拉爆。
 */
import type {
  AdjudicateDecision,
  AdjudicateInput,
  AdjudicatedOverride,
  CalibProposer,
  ChunkContext,
  PreviousChangeText,
  ProposeInput,
  ProposedChange,
  ProposeProfile,
  ProposerUsage,
  ValidationViolation
} from './proposer.js'
import { fullContextStableText } from './agent-proposer.js'
import { normalizePatchPayload } from './llm-proposer.js'
import {
  HermesCancelledError,
  type HermesGatewayClient,
  type HermesSessionHandle,
  type HermesTurnUsage
} from './hermes-gateway-client.js'

export interface HermesProposerOptions {
  client: HermesGatewayClient
  /** 校验口径（rewrite / term / smart），缺省 smart。 */
  style?: string
  /** 单次 propose 超时毫秒。 */
  turnTimeoutMs?: number
  /** 诊断钩子（只用于人工演练/测试，生产不传；不要写入密钥）。 */
  debug?: (event: Record<string, unknown>) => void
}

export class HermesProposerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HermesProposerError'
  }
}

function mergePreviousChanges(input: ProposeInput, chunk: ChunkContext): Array<{ cueIndex: number; text: string }> {
  const byCue = new Map<number, string>()
  for (const change of input.previousChanges) byCue.set(change.cueIndex, change.text)
  for (const change of chunk.prevChanges ?? []) {
    if (!byCue.has(change.cueIndex)) byCue.set(change.cueIndex, change.text)
  }
  return [...byCue.entries()]
    .sort(([left], [right]) => left - right)
    .map(([cueIndex, text]) => ({ cueIndex, text }))
}

function renderOfficial(official: NonNullable<ProposeInput['official']>): string {
  return `【官方中文（只读，逐句依据）】\n${official
    .slice(0, 80)
    .map((item) => `[cue ${item.cueIndex}] ${item.text.replace(/\n/g, ' / ')}`)
    .join('\n')}`
}

/** 与 AgentProposer 的单块任务口径一致的提示文本（供 Hermes 会话作为用户消息提交）。 */
export function buildHermesProposePrompt(input: ProposeInput, style?: string): string {
  const chunk = input.chunk
  const calibRound = Math.max(1, Math.floor(input.calibRound ?? 1))
  const roundScope =
    calibRound >= 2
      ? `本轮是二校（第 ${calibRound} 轮）：输入是一校产物（${input.resumeFrom ?? '一校稿'}），可以在一校稿基础上继续逐句校准，也可以按你的判断修改或回退此前改动。`
      : '本轮是一校（第 1 轮）：可参考参考资料逐句校准，按你的判断处理专名、漏译、语义与中文表达。'
  const attempt = input.round > 0 ? `（块内第 ${input.round + 1} 次提交）` : ''
  const parts: string[] = []
  const hasGlobalRules = Boolean(input.fullContext?.knowledgeGlossary?.trim())
  if (input.fullContext) {
    const evidence = input.fullContext.evidenceText?.trim() || input.globalEvidenceText?.trim() || ''
    parts.push(fullContextStableText(input.fullContext, evidence))
  } else if (input.globalEvidenceText?.trim()) {
    parts.push(input.globalEvidenceText.trim())
  }
  if (input.official?.length) parts.push(renderOfficial(input.official))
  const rulesText = (chunk.rulesText ?? '').trim()
  if (rulesText && !hasGlobalRules) {
    parts.push(`校准库参考规则（本块相关，仅供参考，可结合上下文取舍）：\n${rulesText}`)
  } else if (chunk.glossary.length && !hasGlobalRules) {
    parts.push(`术语参考（仅供参考，可结合上下文取舍）：\n${chunk.glossary.map((g) => `- ${g}`).join('\n')}`)
  }
  if (input.digest) {
    parts.push(`剧情记忆 digest（confirmed/unresolved 保真）：\n${JSON.stringify(input.digest)}`)
  }
  const previousChanges = mergePreviousChanges(input, chunk)
  if (previousChanges.length) {
    parts.push(
      `【上一轮已保存的改动（仅供参考，可继续修改或回退）】\n${previousChanges
        .map((c) => `- cue ${c.cueIndex}: ${c.text.replace(/\n/g, ' / ')}`)
        .join('\n')}`
    )
  }
  if (input.fullContext) {
    const firstIdx = chunk.cues[0]?.cueIndex
    const lastIdx = chunk.cues[chunk.cues.length - 1]?.cueIndex
    const rangeLabel = firstIdx !== undefined && lastIdx !== undefined ? `#${firstIdx}–#${lastIdx}` : chunk.chunkId
    const indexRule =
      firstIdx !== undefined && lastIdx !== undefined
        ? `cueIndex 取上方【全片字幕】行首全局 #N，本块只使用 #${firstIdx}–#${lastIdx}，不是 1..${chunk.cues.length} 的块内序号，也不要写 0。`
        : 'cueIndex 取上方【全片字幕】行首全局 #N，不要写成块内序号或 0。'
    parts.push(
      `【本块任务】${chunk.chunkId}（全片编号 ${rangeLabel}，${chunk.cues.length} 条，mode=${input.mode}）${attempt}${style ? `风格：${style}。` : ''}${input.feedback.length ? '按末尾反馈修正。' : ''}\n${roundScope}\n只校准本块；原文见上方【全片字幕】。${indexRule}\n只输出 JSON：{"checked":${chunk.cues.length},"changes":[[cueIndex,"改后的中文行"]]}；无需改动 changes 为空。`
    )
  } else {
    const lines = chunk.cues.map((cue) => `[cue ${cue.cueIndex}] ${cue.timing}\n${cue.lines.join('\n')}`).join('\n\n')
    parts.push(
      `请校准以下字幕块（mode=${input.mode}）。${roundScope}${attempt}${style ? `风格要求：${style}。` : ''}\n${lines}\n\n只输出最终 JSON 对象（{"checked":本块 cue 条数,"changes":[[cueIndex,"改后的中文行"]]}）。`
    )
  }
  if (input.feedback.length) {
    parts.push(`上一轮输出提示（仅供参考）：\n${input.feedback.map((f) => `- ${f}`).join('\n')}`)
  }
  return parts.join('\n\n')
}

function parseAdjudicatedChanges(raw: unknown, allowedCues: Set<number>): ProposedChange[] {
  if (!Array.isArray(raw)) return []
  const result: ProposedChange[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const cueIndex = Number(entry.cueIndex)
    const text = String(entry.text ?? '')
    if (!Number.isInteger(cueIndex) || !allowedCues.has(cueIndex) || !text.trim()) continue
    result.push({ cueIndex, text })
  }
  return result
}

/** 与 AgentProposer.parseAdjudication 同口径的裁断结果解析。 */
export function parseHermesAdjudication(
  content: string,
  eligible: ValidationViolation[],
  prior: Set<string>,
  maxOverrides: number,
  allowedCues: Set<number>
): AdjudicateDecision {
  const text = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new HermesProposerError('裁断未返回 JSON 对象')
  let raw: unknown
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new HermesProposerError('裁断返回的不是合法 JSON')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HermesProposerError('裁断结果必须是对象')
  const record = raw as Record<string, unknown>
  const decision = record.decision === 'override' ? 'override' : record.decision === 'revise' ? 'revise' : null
  if (!decision) throw new HermesProposerError('裁断 decision 必须是 override 或 revise')
  const justification = String(record.justification ?? '').trim()
  const evidence = String(record.evidence ?? '').trim()
  if (decision === 'revise') {
    const changes = parseAdjudicatedChanges(record.changes, allowedCues)
    if (changes.length === 0) throw new HermesProposerError('revise 必须给出非空 changes')
    return { decision, changes, justification, evidence }
  }
  const acceptedRaw = Array.isArray(record.accepted) ? record.accepted : []
  const allowed = new Set(eligible.map((item) => `${item.cueIndex}:${item.code}`))
  const accepted: AdjudicatedOverride[] = []
  const seen = new Set<string>()
  for (const item of acceptedRaw) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const cueIndex = Number(entry.cueIndex)
    const code = String(entry.code ?? '').trim()
    const key = `${cueIndex}:${code}`
    if (!Number.isInteger(cueIndex) || !code) continue
    if (!allowed.has(key) || prior.has(key) || seen.has(key)) continue
    const why = String(entry.justification ?? justification).trim()
    const proof = String(entry.evidence ?? evidence).trim()
    if (!why || !proof) continue
    seen.add(key)
    accepted.push({ cueIndex, code, justification: why, evidence: proof })
    if (accepted.length >= maxOverrides) break
  }
  if (accepted.length === 0) throw new HermesProposerError('override 未给出任何有效的带证裁断')
  return { decision, accepted, justification, evidence }
}

/** 裁断提示：在 AgentProposer.adjudicatorPrompt 基础上附带本块字幕、改动与违规清单。 */
export function buildHermesAdjudicatePrompt(input: AdjudicateInput): string {
  const maxOverrides = Math.max(1, input.maxOverrides ?? 3)
  const retry = input.previousAttempt
    ? `\n【上一次裁断】decision=${input.previousAttempt.decision}，但重校验仍被拒：${input.previousAttempt.errors.join('；')}。\n本轮必须纠偏：若属于下面的常见误报，明确选择 override 并给证据；若仍 revise，必须给出与上次不同、且不与原文相同的文本。`
    : ''
  const parts: string[] = []
  if (input.fullContext) {
    const evidence = input.fullContext.evidenceText?.trim() || input.globalEvidenceText?.trim() || ''
    parts.push(fullContextStableText(input.fullContext, evidence))
  } else if (input.globalEvidenceText?.trim()) {
    parts.push(input.globalEvidenceText.trim())
  }
  if (input.official?.length) parts.push(renderOfficial(input.official))
  parts.push(
    `【校验裁断】你是 VT-CalibAgent 的校验裁断员。提议已通过全部结构硬检查，只剩语义类 soft 违规。\n你只能二选一，不得引入新的结构改动。${retry}`
  )
  parts.push(
    `【源字幕块】${input.chunk.chunkId}（mode=${input.mode}）\n${input.chunk.cues
      .map((cue) => `[cue ${cue.cueIndex}] ${cue.timing}\n${cue.lines.join('\n')}`)
      .join('\n\n')}`
  )
  parts.push(
    `【本块提议改动】\n${
      input.changes.length
        ? input.changes.map((c) => `- cue ${c.cueIndex}: ${c.text.replace(/\n/g, ' / ')}`).join('\n')
        : '（无）'
    }`
  )
  parts.push(
    `【soft 违规清单】\n${input.violations
      .map((v) => `- cue ${v.cueIndex ?? '?'} [${v.code}] (${v.severity}): ${v.message}`)
      .join('\n')}`
  )
  if (input.priorAccepted?.length) {
    parts.push(
      `【已用掉的裁断额度（不可重复申领）】\n${input.priorAccepted
        .map((item) => `- cue ${item.cueIndex ?? '?'} [${item.code}]`)
        .join('\n')}`
    )
  }
  parts.push(
    `裁断标准：
1. 只有 soft 违规可接受；hard 违规绝对不可接受。
2. 接受（override）必须同时给出 justification 与 evidence（逐字引用英文参考行、官方中文或校准库条目）。证据不足时改走 revise。
3. 若可以不接受 soft 违规就消除问题，选择 revise：给出更小的改动集（changes 整条 cue 全文），不改变行数、英文行、标记与时间轴。
4. 单块最多接受 ${maxOverrides} 条；同一 cue 同一 code 只能接受一次；已用额度不得重复申领。
5. 常见误报（普通词被当专名、英文参考行 OCR 空格、补译漏译造成的长度增长）应 override，不要为了消违规把正常中文改坏。
6. 只输出一个 JSON 对象，不要输出其他文字：
{"decision":"override","accepted":[{"cueIndex":25,"code":"canonical_lost","justification":"…","evidence":"…"}],"justification":"…","evidence":"…"}
或
{"decision":"revise","changes":[{"cueIndex":25,"text":"该条修改后的全部行"}],"justification":"…","evidence":"…"}`
  )
  return parts.join('\n\n')
}

interface UsageTotals {
  requests: number
  completedRequests: number
  promptTokens: number
  completionTokens: number
  cachedTokens: number
  errors: number
  servedModels: Record<string, number>
  parseFailures?: number
}

export class HermesProposer implements CalibProposer {
  private readonly client: HermesGatewayClient
  private readonly style: string
  private readonly turnTimeoutMs?: number
  private readonly debug?: (event: Record<string, unknown>) => void
  private session: HermesSessionHandle | null = null
  private sessionPoisoned = false
  private readonly totals: UsageTotals = {
    requests: 0,
    completedRequests: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    errors: 0,
    servedModels: {}
  }
  private totalToolCalls = 0
  private readonly chunkIds = new Set<string>()
  private lastProfileData: ProposeProfile | null = null

  constructor(options: HermesProposerOptions) {
    this.client = options.client
    this.style = options.style ?? 'smart'
    this.turnTimeoutMs = options.turnTimeoutMs
    this.debug = options.debug
  }

  private async ensureSession(chunkKey: string, signal?: AbortSignal): Promise<HermesSessionHandle> {
    if (signal?.aborted) throw new HermesCancelledError()
    if (this.session && !this.sessionPoisoned && this.session.chunkKey === chunkKey) return this.session
    const old = this.session
    this.session = null
    this.sessionPoisoned = false
    if (old) await this.client.detachSession(old).catch(() => undefined)
    this.session = await this.client.createSession(chunkKey, signal)
    return this.session
  }

  private recordUsage(usage: HermesTurnUsage, success: boolean): void {
    this.totals.requests += usage.requests
    if (success) this.totals.completedRequests += 1
    else this.totals.errors += 1
    this.totals.promptTokens += usage.promptTokens
    this.totals.completionTokens += usage.completionTokens
    this.totals.cachedTokens += usage.cachedTokens
    if (usage.model) this.totals.servedModels[usage.model] = (this.totals.servedModels[usage.model] ?? 0) + usage.requests
  }

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    if (input.signal?.aborted) throw new HermesCancelledError()
    const chunkKey = `${input.chunk.sessionId}:${input.chunk.chunkId}`
    this.chunkIds.add(chunkKey)
    const session = await this.ensureSession(chunkKey, input.signal)
    const prompt = buildHermesProposePrompt(input, this.style)
    let result
    try {
      result = await this.client.runTurn(session, prompt, {
        ...(input.signal ? { signal: input.signal } : {}),
        ...(this.turnTimeoutMs ? { timeoutMs: this.turnTimeoutMs } : {})
      })
    } catch (error) {
      if (error instanceof HermesCancelledError || input.signal?.aborted) {
        this.sessionPoisoned = true
        throw error
      }
      // 超时/连接类失败：会话状态不可信，下一次重建；recordUsage(false) 负责把本次计为 errors+1。
      this.sessionPoisoned = true
      const usage = (error as { usage?: HermesTurnUsage }).usage
      if (usage) this.recordUsage(usage, false)
      else this.totals.errors += 1
      throw error
    }
    this.totalToolCalls += result.toolCalls
    this.recordUsage(result.usage, true)
    const startedAt = Date.now()
    let parsed: ReturnType<typeof normalizePatchPayload>
    let parseError: string | null = null
    try {
      parsed = normalizePatchPayload(input, result.text)
    } catch (error) {
      // 模型没按 JSON 契约输出（非法 JSON / cueIndex 越界等）：绝不写入，按空改动返回并由上层流程决定是否整改。
      parsed = { changes: [] }
      parseError = error instanceof Error ? error.message : String(error)
      this.totals.parseFailures = (this.totals.parseFailures ?? 0) + 1
    }
    const parsedMs = Date.now() - startedAt
    this.debug?.({
      phase: 'propose',
      chunkKey,
      promptChars: prompt.length,
      text: result.text.slice(0, 8000),
      outcome: result.outcome,
      elapsedMs: result.elapsedMs,
      toolCalls: result.toolCalls,
      changes: parsed.changes.length,
      ...(parseError ? { parseError } : {})
    })
    this.lastProfileData = {
      preflightMs: 0,
      agentMs: Math.max(0, result.elapsedMs - parsedMs),
      turns: 1,
      llmCalls: result.usage.requests,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      cachedTokens: result.usage.cachedTokens,
      cacheObservable: true,
      candidates: parsed.changes.length,
      unresolved: 0,
      ...(parsed.checked !== undefined ? { checked: parsed.checked } : {}),
      path: 'agent',
      toolCalls: result.toolCalls
    }
    return parsed.changes
  }

  async adjudicate(input: AdjudicateInput): Promise<AdjudicateDecision> {
    if (input.signal?.aborted) throw new HermesCancelledError()
    const chunkKey = `${input.chunk.sessionId}:${input.chunk.chunkId}`
    this.chunkIds.add(chunkKey)
    const session = await this.ensureSession(chunkKey, input.signal)
    const prompt = buildHermesAdjudicatePrompt(input)
    let result
    try {
      result = await this.client.runTurn(session, prompt, {
        ...(input.signal ? { signal: input.signal } : {}),
        ...(this.turnTimeoutMs ? { timeoutMs: this.turnTimeoutMs } : {})
      })
    } catch (error) {
      this.sessionPoisoned = true
      if (!(error instanceof HermesCancelledError) && !input.signal?.aborted) this.totals.errors += 1
      throw error
    }
    this.totalToolCalls += result.toolCalls
    this.recordUsage(result.usage, true)
    const eligible = input.violations.filter((item) => item.severity === 'soft' && !item.overridden)
    const prior = new Set((input.priorAccepted ?? []).map((item) => `${item.cueIndex}:${item.code}`))
    const allowedCues = new Set(input.chunk.cues.map((cue) => cue.cueIndex))
    return parseHermesAdjudication(
      result.text,
      eligible,
      prior,
      Math.max(1, input.maxOverrides ?? 3),
      allowedCues
    )
  }

  usage(): ProposerUsage {
    const byModel: NonNullable<NonNullable<ProposerUsage['llm']>['proposer']>['byModel'] = {}
    for (const model of Object.keys(this.totals.servedModels)) {
      byModel[model] = {
        requests: this.totals.servedModels[model],
        completedRequests: this.totals.completedRequests,
        promptTokens: this.totals.promptTokens,
        completionTokens: this.totals.completionTokens,
        cachedPromptTokens: this.totals.cachedTokens,
        timeouts: 0,
        unaccountedTimeouts: 0
      }
    }
    return {
      llm: {
        proposer: {
          requests: this.totals.requests,
          promptTokens: this.totals.promptTokens,
          completionTokens: this.totals.completionTokens,
          cachedPromptTokens: this.totals.cachedTokens,
          cacheObservable: true,
          errors: this.totals.errors,
          retries: 0,
          completedRequests: this.totals.completedRequests,
          timeouts: 0,
          unaccountedTimeouts: 0,
          servedModels: { ...this.totals.servedModels },
          byModel
        }
      },
      context: {
        chunks: this.chunkIds.size,
        tokens: 0,
        budget: 0,
        trimmed: [],
        spilled: 0
      },
      toolCalls: this.totalToolCalls
    }
  }

  evidenceStats(): { candidates: number; kbHits: number; webHits: number; unresolved: number } | null {
    return null
  }

  lastProfile(): ProposeProfile | null {
    return this.lastProfileData
  }

  /** 释放当前 Hermes 会话（作业结束时由宿主调用；不传也可由 client.shutdown 兜底回收）。 */
  async close(): Promise<void> {
    const current = this.session
    this.session = null
    if (current) await this.client.detachSession(current).catch(() => undefined)
  }
}

/** 汇总接口（宿主侧便于类型收窄/测试）。 */
export type HermesProposerPreviousChange = PreviousChangeText
