
export interface CalibCue {
  cueIndex: number
  timing: string
  lines: string[]
}

export interface ChunkContext {
  sessionId: string
  chunkId: string
  mode: string
  cues: CalibCue[]
  glossary: string[]
  validationToken: string
  /** v3 W4：delegate 会话标记（权威引擎证据闸门生效）。 */
  engine?: 'legacy' | 'delegate'
  /** 校准库命中统计（legacy 也会填；source/total 用于日志与自检）。 */
  kb?: { source?: string | null; total?: number; hits?: number }
  /** 权威引擎已筛好的块内规则文本；有它就不必再调用 context_pack。 */
  rulesText?: string
  rulesHot?: number
  rulesStats?: Record<string, unknown>
  /** 本会话已提交的改动（与 ProposeInput.previousChanges 合并去重）。 */
  prevChanges?: Array<{ cueIndex: number; text: string }>
  style?: string
  styleEffective?: string
  round?: number
  lineageId?: string | null
  /** v1.3：修订账本当前版本与本块并发令牌。 */
  baseRevision?: number
  stateToken?: string
  chunkStatus?: string
}

export interface ProposedChange {
  cueIndex: number
  text: string
}

/** MCP 校验返回的结构化违规：hard 永不放行，soft 可由模型裁断。 */
export interface ValidationViolation {
  cueIndex?: number
  code: string
  severity: 'hard' | 'soft'
  message: string
  overridden?: boolean
}

export interface AdjudicatedOverride {
  cueIndex: number
  code: string
  justification?: string
  evidence?: string
}

export interface AdjudicateInput {
  mode: string
  chunk: ChunkContext
  calibRound?: number
  changes: ProposedChange[]
  violations: ValidationViolation[]
  /** 本 run 已用掉的裁断额度（cue+code），不允许重复申领。 */
  priorAccepted?: Array<{ cueIndex?: number; code: string }>
  official?: import('./official.js').OfficialChunkLine[]
  sourceName?: string
  signal?: AbortSignal
  maxOverrides?: number
  /** 同一块上一次裁断仍被拒时的纠偏提示（第二次裁断专用）。 */
  previousAttempt?: { decision: 'override' | 'revise'; errors: string[] }
}

/** 单次禁工具裁断：override=带证明接受 soft 违规；revise=按更小改动重写。 */
export interface AdjudicateDecision {
  decision: 'override' | 'revise'
  changes?: ProposedChange[]
  accepted?: AdjudicatedOverride[]
  justification: string
  evidence: string
}

export interface ProposeInput {
  mode: string
  chunk: ChunkContext
  /** 块内校验反馈轮（0 = 首次提议，>0 = 被拒后整改）。 */
  round: number
  /** 校准轮次（1 = 一校，2 = 二校）；与反馈轮 `round` 是两回事。 */
  calibRound?: number
  /** 本轮起点：二校时为一校产物路径（不是原始源）。 */
  resumeFrom?: string
  feedback: string[]
  previousChanges: PreviousChangeText[]
  /** v3 W6：本 run 语义滚动 digest（confirmed/unresolved/章节信号）。 */
  digest?: import('../memory/index.js').SemanticDigest
  /** 作业取消信号；真实模型调用应把它透传给 fetch。 */
  signal?: AbortSignal
  /** 源字幕文件名（片名/视频标题线索，专名以它为准）。 */
  sourceName?: string
  /** 官方中文参考（可选，只读；按 cue 对齐后注入）。 */
  official?: import('./official.js').OfficialChunkLine[]
  /** v1.2：全文投喂稳定前缀包（L3–L6，同一轮内逐字节一致）。 */
  fullContext?: FullContextBundle
  /** 全片一次性专名证据表文本（run 级预检）；提供时本块跳过 per-chunk 抽词。 */
  globalEvidenceText?: string
}

export interface FullContextBundle {
  subtitleText: string
  knowledgeGlossary?: string
  knowledgeOfficial?: string
  overviewText: string
  prefixHash: string
}

export interface PreviousChangeText {
  cueKey: string
  cueIndex: number
  text: string
  textHash: string
}

/** 单次 propose 的阶段耗时与用量，用于定位瓶颈。 */
export interface ProposeProfile {
  preflightMs: number
  agentMs: number
  turns: number
  llmCalls: number
  promptTokens: number
  completionTokens: number
  cachedTokens?: number
  cacheObservable?: boolean
  candidates: number
  unresolved: number
  /** 模型自报的已核查 cue 数（极简 Diff 协议的 checked 字段；用于观测省略偏置）。 */
  checked?: number
  /** Phase 3：本块实际走的路径；缺省按 agent 计。 */
  path?: 'agent' | 'single-shot' | 'single-shot-fallback'
  /** 模型返回块内局部序号、由解析器无损换算回全局 #N 的条数（观测用）。 */
  localIndexRemapped?: number
  /** AgentRuntime 单次运行观测：工具调用/失败/停滞/验收/缓存命中率/思考 token。 */
  toolCalls?: number
  toolFailures?: number
  stalledTurns?: number
  verifyAttempts?: number
  cacheHitRate?: number
  reasoningTokens?: number
}

export interface CalibProposer {
  propose(input: ProposeInput): Promise<ProposedChange[]>
  /** 语法/结构通过、仅剩 soft 违规时，由模型裁断是否带证接受或改写。 */
  adjudicate?(input: AdjudicateInput): Promise<AdjudicateDecision>
  /** v3 W6：每 run 用量分解报表（LLM 计量 + 上下文组装/裁剪/spill + 工具调用）。 */
  usage?(): ProposerUsage
  /** 一校术语预检统计（有检索能力的提议器才实现；用于 PROPOSE 事件与日志）。 */
  evidenceStats?(): { candidates: number; kbHits: number; webHits: number; unresolved: number } | null
  /** 最近一次 propose 的耗时/请求画像（并发时必须每个 worker 一个实例）。 */
  lastProfile?(): ProposeProfile | null
}

export interface ProposerUsage {
  llm?: Record<
    string,
    {
      requests: number
      promptTokens: number
      completionTokens: number
      /** 网关可观测时的累计缓存命中输入 token（旧实现/非网关 proposer 可缺省）。 */
      cachedPromptTokens?: number
      cacheObservable?: boolean
      errors: number
      retries: number
    }
  >
  context: {
    chunks: number
    tokens: number
    budget: number
    trimmed: string[]
    spilled: number
  }
  toolCalls: number
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
const HANGUL = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/
const LATIN = /[A-Za-z]/g
const ALPHA = /\p{L}/gu

export function isEnglishLine(line: string): boolean {
  const text = line.trim()
  if (!text || CJK.test(text)) return false
  const latin = text.match(LATIN)?.length ?? 0
  const alpha = text.match(ALPHA)?.length ?? 0
  return latin > 0 && alpha > 0 && latin / alpha >= 0.8
}

/** 只读参考行：英文行或不含汉字的韩文行。用于代码侧自动回填参考行，避免模型只回中文时触发 2→1 丢行。 */
export function isReferenceLine(line: string): boolean {
  if (isEnglishLine(line)) return true
  const text = line.trim()
  if (!text || CJK.test(text)) return false
  return HANGUL.test(text)
}

/**
 * 确定性 Mock：每个 chunk 只改前两个「含中文且不含英文参考行」的 cue。
 * 用固定后缀证明 commit / 幂等 / 恢复链路，不冒充真实翻译质量。
 *
 * v3 W4：delegate 会话的 chunk_context 带 glossary（「错形 → 官方名」热规则）时，
 * 改为做真实知识库接地替换（term 证据闸门可解释），不再追加后缀——
 * 后缀在权威引擎 term/rewrite 校验下都会被拒。glossary 为空（legacy）时行为逐字不变。
 */
export class MarkerProposer implements CalibProposer {
  constructor(private readonly marker = '（校准）') {}

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    const rules = (input.chunk.glossary ?? [])
      .map((line) => line.split(' → '))
      .filter((pair): pair is [string, string] => pair.length === 2 && Boolean(pair[0]) && Boolean(pair[1]) && pair[0] !== pair[1])
    // delegate 会话只允许知识库接地改动；无热规则时宁可不改（后缀会被证据闸门拒绝）。
    if (input.chunk.engine === 'delegate') return this.proposeGrounded(input, rules)
    if (rules.length > 0) return this.proposeGrounded(input, rules)
    const changes: ProposedChange[] = []
    for (const cue of input.chunk.cues) {
      if (changes.length >= 2) break
      let changed = false
      const lines = cue.lines.map((line) => {
        if (isEnglishLine(line) || !CJK.test(line)) return line
        changed = true
        return line.endsWith(this.marker) ? line : `${line}${this.marker}`
      })
      if (changed) changes.push({ cueIndex: cue.cueIndex, text: lines.join('\n') })
    }
    return changes
  }

  /**
   * 知识库接地：与权威引擎 _longest_match_replace 同判据——按键长降序、互不重叠的
   * 单遍最长匹配替换（term 闸门只接受这个唯一确定性结果）。每行应用全部命中热规则。
   */
  private proposeGrounded(input: ProposeInput, rules: Array<[string, string]>): ProposedChange[] {
    const changes: ProposedChange[] = []
    for (const cue of input.chunk.cues) {
      if (changes.length >= 2) break
      let changed = false
      const lines = cue.lines.map((line) => {
        if (isEnglishLine(line) || !CJK.test(line)) return line
        const hits = rules.filter(([wrong]) => line.includes(wrong))
        if (hits.length === 0) return line
        changed = true
        return longestMatchReplace(line, hits)
      })
      if (changed) changes.push({ cueIndex: cue.cueIndex, text: lines.join('\n') })
    }
    return changes
  }
}

/** 键长降序、互不重叠的单遍最长匹配替换（引擎 ModeIndex.replace_longest 语义）。 */
export function longestMatchReplace(text: string, rules: Array<[string, string]>): string {
  const pairs = rules
    .filter(([wrong, canon]) => wrong && canon && wrong !== canon)
    .sort((a, b) => b[0].length - a[0].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  let out = ''
  let i = 0
  while (i < text.length) {
    const hit = pairs.find(([wrong]) => text.startsWith(wrong, i))
    if (hit) {
      out += hit[1]
      i += hit[0].length
    } else {
      out += text[i]
      i += 1
    }
  }
  return out
}

export class NoopProposer implements CalibProposer {
  async propose(): Promise<ProposedChange[]> {
    return []
  }
}
