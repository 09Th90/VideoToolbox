import {
  AgentRuntime,
  ToolRegistry,
  type JsonSchema,
  type LlmGateway,
  type ToolDefinition
} from '@vt/agent-core'
import { estimateTokens } from '@vt/calib-memory'
import { ContextBuilder, SpillStore, type ContextPart } from '@vt/calib-context'
import { createHash } from 'node:crypto'
import type { CalibToolPort } from './mcp-client.js'
import { LlmProposerError, extractJsonArray, normalizeProposedChanges } from './llm-proposer.js'
import type { CalibProposer, ProposeInput, ProposedChange } from './proposer.js'
import { collectTermEvidence, renderTermEvidence, type TermEvidenceStats } from './term-evidence.js'

export interface AgentProposerOptions {
  /** 常驻网关：重试/计量/能力降级/脱敏都在网关侧。 */
  gateway: LlmGateway
  /** 网关角色名，默认 proposer（Main 注入的 ai.roles 键）。 */
  role?: string
  port: CalibToolPort
  style?: string
  /** 证据工具白名单（缺省为全部五个只读工具）。 */
  evidenceTools?: string[]
  /** 一校证据预检：每块先抽专名并查库/联网，把证据表喂给模型（生产默认开）。 */
  evidencePreflight?: boolean
  /** 工具循环上限（turn 数）。 */
  maxTurns?: number
  /** 单 chunk 工具调用预算。 */
  maxToolCalls?: number
  /** 单 chunk 墙钟预算。 */
  budgetMs?: number
  /** v3 W6：上下文预算组装器（缺省按 128k 窗口自建）。 */
  contextBuilder?: ContextBuilder
  /** v3 W6：大工具结果 spill + TTL 复用（D4/D8）。 */
  spill?: SpillStore
}

/** 只读证据工具白名单：commit / calibrate / learn 永不暴露给模型。 */
const EVIDENCE_TOOLS: Array<{ name: string; description: string; parameters: JsonSchema }> = [
  {
    name: 'context_pack',
    description: '获取本块的上下文包：官方术语、已学知识库、前后文、上一轮修改与反馈。校准前应先调用。',
    parameters: {
      type: 'object',
      properties: { sessionId: { type: 'string' }, chunkId: { type: 'string' } },
      required: ['sessionId', 'chunkId'],
      additionalProperties: false
    }
  },
  {
    name: 'kb_lookup',
    description: '查询官方/已学术语知识库，返回标准译名与置信度。遇到专名、技能名、角色名时调用。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        query: { type: 'string', description: '待查专名（原样）' },
        mode: { type: 'string', description: '片源模式（用于匹配同模式条目）' },
        limit: { type: 'integer', description: '返回条数上限，默认 5' }
      },
      required: ['sessionId', 'query'],
      additionalProperties: false
    }
  },
  {
    name: 'web_search',
    description: '联网检索官方资料佐证专名译法（只读证据）。仅在知识库无法确认时使用。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        query: { type: 'string' },
        maxResults: { type: 'integer', description: '返回条数上限，默认 3' }
      },
      required: ['sessionId', 'query'],
      additionalProperties: false
    }
  },
  {
    name: 'extract_audio',
    description: '按时间区间从源视频提取音频片段证据（返回路径与元信息）。仅在听译存疑时调用。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        start: { type: 'string', description: '起始时间 HH:MM:SS.mmm' },
        end: { type: 'string', description: '结束时间 HH:MM:SS.mmm' }
      },
      required: ['sessionId', 'start', 'end'],
      additionalProperties: false
    }
  },
  {
    name: 'extract_frames',
    description: '按时间点抽取画面帧证据（OCR/画面文字佐证）。仅在画面文字相关存疑时调用。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        times: { type: 'array', items: { type: 'string' }, description: '时间点列表 HH:MM:SS.mmm' }
      },
      required: ['sessionId', 'times'],
      additionalProperties: false
    }
  }
]

const SYSTEM_PROMPT = `你是 VT-CalibAgent 的字幕精校子代理，负责一个字幕块的证据收集与修改提议。

铁律（违反即失败）：
1. 官方中文版本（官网 / 官方 wiki / 官方公告 / 官方发布的中文文本）是专名与术语的唯一依据；官方没有中文译名的，保留原样，不音译、不臆造。
2. 台词内容没有官方中译时（reaction 视频通常没有），以英文参考行为准重译；不得把模型记忆里的说法冒充官方。
3. 时间轴、序号、空行、换行结构、BOM/CRLF 一律不得改动；只允许改文字，不改 .py 校准脚本。
4. 英文参考行是只读的，必须逐字保留在同一行号，禁止翻译、改写或删除。
5. 每条 cue 的输出 text 必须包含该条全部行，行数与行序和原文完全一致。
6. 保留 [方括号标记]、行首 >> 说话人标记、数字与标点；不新增原文没有的信息，不合并、不拆分 cue。
7. 不确定的改动不要提出；宁可少改，不可错改。

一校（R1，源字幕 → 一校稿）——按人工精校流程逐步执行：
第 1 步 取上下文：先调用 context_pack。
第 2 步 建专名清单：列出本块出现的全部专名（角色、技能、武器、地名、组织/阵营、活动、版本名、称号），中文与英文对照。
第 3 步 逐个查证（硬性要求，不得跳过、不得凭记忆）：
  - 每个专名至少 kb_lookup 一次；
  - 校准库没有 → web_search 查「官方 中文名 / BWIKI / 官网」；
  - 仍不确定 → web_fetch 打开官方页确认；
  - 全部查不到 → 该专名保留原样，禁止猜译；不因为它「看着别扭」就改。
  提示里的【专名证据表】是系统预查结果，优先级高于你的记忆：标「未查证」的不得改；标「未定」的只能采用摘录里逐字出现的写法。
第 4 步 逐句对齐英文行：
  - 英文有、中文缺 → 必须补译（漏译不需要专名依据，必须补）；
  - 中文与英文语义不符 → 重译；
  - 专名错形 → 换成官方名；
  - 机翻硬伤（主宾颠倒、代词错、虚词直译、断句错）→ 改写。
第 5 步 中文表达：按上下文优化语序、指代、断句、口语化；同一专名全块统一，缩写与全称不混用。
第 6 步 提交前自检：专名都有出处？漏译补齐？语义一致？时间轴/英文行/标记一条没动？
证据不足的句子不改；漏译必须补。不允许整块返回 [] 了事。

二校（R2，一校稿 → 二校稿）——全片逐句二次校准：
- 输入是一校产物，不是原始机翻源；不得重做一校，不得为了「更好听」重写一校已正确的句子；
- 对当前块的每一条 cue 逐句核查，顺序固定：专名官方写法 → 英文参考行是否漏译 → 中文语义是否偏离 → 上下文/指代/断句 → 标记与格式；
- 若提示里有【官方中文（只读，逐句依据）】，以它为准逐句核对；没有官方文本时按【专名证据表】和校准库；
- 官方名没有依据的专名保留原文；漏译不需要专名依据，必须补；补译后行数/行序/英文行不变；
- 允许最终输出 []，但必须是「逐句核查后确认无需改」；不得整块跳过、不得用 [] 逃避核查；
- 分块独立处理，块间术语与称谓保持一致；整份由轮末审计/一致性兜底。

工作方式：
- 先调用 context_pack 获取上下文；对存疑专名调用 kb_lookup，必要时 web_search / web_fetch 查官方页面。
- 音视频证据工具（extract_audio/extract_frames）仅在确有必要时调用，注意预算。
- 证据收集完成后，直接输出最终答案：只输出一个 JSON 数组，不要输出其他文字。

最终答案格式（无需修改时输出 []）：
[{"cueIndex":0,"text":"该条修改后的全部行文本（含原样保留的英文行）"}]`

/**
 * v3 W3：提议器子代理。
 *
 * 与 v2 单发文本协议的本质区别：模型在工具循环里主动取证据
 * （context_pack / kb_lookup / web_search / 音视频），再产出结构化修改提议。
 * 预算硬约束：maxTurns / maxToolCalls / budgetMs；失败抛 LlmProposerError（不静默降级）。
 * 输出协议与 v2 完全一致（ProposedChange[]），英文行由 normalizeProposedChanges 代码侧硬保护。
 */
export class AgentProposer implements CalibProposer {
  private readonly usageStats = {
    chunks: 0,
    tokens: 0,
    budget: 0,
    trimmed: [] as string[],
    spilled: 0,
    toolCalls: 0
  }

  /** 最近一块的术语预检统计（PROPOSE 事件/日志用；noop 时为 null）。 */
  private lastEvidence: TermEvidenceStats | null = null

  constructor(private readonly options: AgentProposerOptions) {}

  evidenceStats(): TermEvidenceStats | null {
    return this.lastEvidence
  }

  usage(): import('./proposer.js').ProposerUsage {
    return {
      llm: this.options.gateway.usage(),
      context: {
        chunks: this.usageStats.chunks,
        tokens: this.usageStats.tokens,
        budget: this.usageStats.budget,
        trimmed: [...new Set(this.usageStats.trimmed)],
        spilled: this.usageStats.spilled
      },
      toolCalls: this.usageStats.toolCalls
    }
  }

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    const chunk = input.chunk
    const sessionId = chunk.sessionId
    const chunkId = chunk.chunkId
    if (!sessionId || !chunkId) {
      throw new LlmProposerError('AgentProposer 需要 chunk.sessionId 与 chunk.chunkId')
    }

    const maxToolCalls = this.options.maxToolCalls ?? 12
    const budgetMs = this.options.budgetMs ?? 180_000
    let toolCalls = 0
    const calibRound = Math.max(1, Math.floor(input.calibRound ?? 1))

    const registry = new ToolRegistry()
    const whitelist = this.options.evidenceTools?.length ? new Set(this.options.evidenceTools) : null
    for (const spec of EVIDENCE_TOOLS) {
      if (whitelist && !whitelist.has(spec.name)) continue
      const definition: ToolDefinition = {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        handler: async (args) => {
          toolCalls += 1
          this.usageStats.toolCalls += 1
          if (toolCalls > maxToolCalls) {
            return { error: '工具调用预算已用尽，请基于已有证据立即输出最终 JSON 数组。' }
          }
          const params: Record<string, unknown> = { ...(args as Record<string, unknown>), sessionId }
          if (spec.name === 'context_pack') params.chunkId = chunkId
          if (spec.name === 'kb_lookup') {
            if (params.mode === undefined) params.mode = input.mode
            if (params.limit === undefined) params.limit = 5
          }
          const argsHash = createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 16)
          // D8：TTL 内同 (tool, argsHash) 复用，不重复查证。
          const cached = this.options.spill?.reuse(spec.name, argsHash)
          if (cached) {
            try {
              return JSON.parse(cached) as unknown
            } catch {
              /* 缓存损坏则重查 */
            }
          }
          try {
            const result = await this.options.port.callTool(spec.name, params)
            // D4：超 inline 上限的工具结果 spill，上下文只留预览 + 取回提示。
            if (this.options.spill) {
              const text = JSON.stringify(result)
              if (estimateTokens(text) > 1500) {
                const spilled = this.options.spill.put(spec.name, argsHash, text)
                return {
                  preview: spilled.preview,
                  artifactPath: spilled.artifactPath,
                  hint: '完整结果已 spill；如需全文经该路径取回，不要重复调用本工具。'
                }
              }
            }
            return result
          } catch (error) {
            // 证据工具尽力而为：失败信息回给模型，不中断整个子代理。
            return { error: error instanceof Error ? error.message : String(error) }
          }
        }
      }
      registry.register(definition)
    }

    const runtime = new AgentRuntime({
      provider: this.options.gateway.providerFor(this.options.role ?? 'proposer'),
      tools: registry,
      maxTurns: this.options.maxTurns ?? 6,
      toolConcurrency: 2,
      toolTimeoutMs: 30_000
    })

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), budgetMs)
    const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal
    // 一校证据预检：先把本块专名逐个查成「官方名 / 摘录 / 未查证」，
    // 再让模型在证据表上改；R2 仍有专名漏网，预检同样执行（官方 SRT 只是 additional 证据）。
    let evidenceText = ''
    if (this.options.evidencePreflight && calibRound <= 2 && (!whitelist || whitelist.has('kb_lookup'))) {
      try {
        const report = await collectTermEvidence({
          gateway: this.options.gateway,
          ...(this.options.role ? { role: this.options.role } : {}),
          port: this.options.port,
          sessionId,
          mode: input.mode,
          cues: chunk.cues,
          ...(input.sourceName ? { sourceName: input.sourceName } : {}),
          signal
        })
        this.lastEvidence = report.stats
        evidenceText = renderTermEvidence(report)
        this.usageStats.toolCalls += report.stats.candidates + report.stats.webHits
      } catch {
        this.lastEvidence = null
        evidenceText = ''
      }
    }
    const builder = this.options.contextBuilder ?? new ContextBuilder({ windowTokens: 128_000, spill: this.options.spill })
    const assembled = builder.assemble(userParts(input, this.options.style, evidenceText), input.digest)
    this.usageStats.chunks += 1
    this.usageStats.tokens += assembled.tokens
    this.usageStats.budget = assembled.budget
    this.usageStats.trimmed.push(...assembled.trimmed)
    this.usageStats.spilled += assembled.spilled.length
    if (assembled.needsBisect) {
      throw new LlmProposerError(`chunk ${chunkId} 超上下文预算且裁剪穷尽，需二分块（不静默截断）`)
    }
    try {
      const result = await runtime.run({
        runId: `calib-${chunkId}`,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: assembled.text }
        ],
        signal
      })
      if (result.status !== 'completed') {
        if (input.signal?.aborted) throw new LlmProposerError('作业已取消')
        throw new LlmProposerError(`子代理未正常完成（${result.status}）：${result.error ?? '无错误信息'}`)
      }
      const final = [...result.messages].reverse().find((m) => m.role === 'assistant' && m.content.trim())
      if (!final) throw new LlmProposerError('子代理未产出最终答案')
      return normalizeProposedChanges(input, extractJsonArray(final.content))
    } catch (error) {
      if (error instanceof LlmProposerError) throw error
      if (input.signal?.aborted) throw new LlmProposerError('作业已取消')
      if (controller.signal.aborted) throw new LlmProposerError(`子代理超时（${budgetMs}ms）`)
      throw new LlmProposerError(error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
    }
  }
}

function userParts(input: ProposeInput, style?: string, evidenceText?: string): ContextPart[] {
  const chunk = input.chunk
  const calibRound = Math.max(1, Math.floor(input.calibRound ?? 1))
  const roundScope =
    calibRound >= 2
      ? `本轮是二校（第 ${calibRound} 轮）：输入是一校产物（${input.resumeFrom ?? '一校稿'}），任务是全片逐句二次校准、查名词漏校与漏译，而不是重做一校。` +
        '逐条核查专名官方写法、英文有而中文仍缺的漏译、语义偏离、上下文/指代/断句；允许 [] 但必须是逐句核查后无需改，不得整块跳过；' +
        '一校已正确的不得为了「更好听」重写，上一轮已确认改动不得回退。'
      : '本轮是一校（第 1 轮）：按系统提示里的精校 SOP 逐句核查——专名逐个查证、漏译必补、错译重译、按上下文优化中文；时间轴与英文行零改动。'
  const attempt = input.round > 0 ? `（块内第 ${input.round + 1} 次提交）` : ''
  const lines = chunk.cues
    .map((cue) => `[cue ${cue.cueIndex}] ${cue.timing}\n${cue.lines.join('\n')}`)
    .join('\n\n')
  const parts: ContextPart[] = [
    {
      kind: 'chunk-cues',
      text: `请校准以下字幕块（mode=${input.mode}）。${roundScope}${attempt}${style ? `风格要求：${style}。` : ''}\n${lines}\n\n收集必要证据后，只输出最终 JSON 数组。`
    }
  ]
  if (input.official?.length) {
    parts.push({
      kind: 'official',
      relevance: 1,
      text: `【官方中文（只读，逐句依据）】\n${input.official
        .slice(0, 80)
        .map((item) => `[cue ${item.cueIndex}] ${item.text.replace(/\n/g, ' / ')}`)
        .join('\n')}`
    })
  }
  if (evidenceText) {
    parts.push({ kind: 'term-evidence', relevance: 0.98, text: evidenceText })
  }
  if (chunk.glossary.length) {
    parts.push({ kind: 'hot-rules', relevance: 0.9, text: `术语表（必须遵守）：\n${chunk.glossary.map((g) => `- ${g}`).join('\n')}` })
  }
  if (input.digest) {
    parts.push({ kind: 'digest', text: `剧情记忆 digest（confirmed/unresolved 保真）：\n${JSON.stringify(input.digest)}` })
  }
  if (input.previousChanges.length) {
    parts.push({
      kind: 'prev-changes',
      text: `上一轮已提交修改（保持术语一致，不要回退）：\n${input.previousChanges
        .slice(0, 40)
        .map((c) => `- cue ${c.cueIndex}: ${c.text.replace(/\n/g, ' / ')}`)
        .join('\n')}`
    })
  }
  if (input.feedback.length) {
    parts.push({ kind: 'evidence', relevance: 0.6, text: `上一轮校验反馈（必须修正）：\n${input.feedback.map((f) => `- ${f}`).join('\n')}` })
  }
  return parts
}