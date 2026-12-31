
import {
  AgentRuntime,
  LlmGatewayError,
  PolicyGuard,
  ToolRegistry,
  type AgentContextPolicy,
  type AgentVerifier,
  type GatewayUsage,
  type JsonSchema,
  type LlmGateway,
  type LlmToolSpec,
  type ToolDefinition
} from '@vt/agent-core'
import { estimateTokens } from '../memory/index.js'
import { ContextBuilder, SpillStore, type ContextPart } from '../context/index.js'
import { createHash } from 'node:crypto'
import type { CalibToolPort } from './mcp-client.js'
import { LlmProposerError, normalizePatchPayload } from './llm-proposer.js'
import type {
  AdjudicateDecision,
  AdjudicateInput,
  AdjudicatedOverride,
  CalibProposer,
  ChunkContext,
  FullContextBundle,
  MediaCallRecord,
  MediaUsageSummary,
  ProposeInput,
  ProposeProfile,
  ProposedChange,
  ValidationViolation,
  WarmPrefixResult
} from './proposer.js'
import { collectTermEvidence, renderTermEvidence, type TermEvidenceStats } from './term-evidence.js'

export interface AgentProposerOptions {
  /** 常驻网关：重试/计量/能力降级/脱敏都在网关侧。 */
  gateway: LlmGateway
  /** 网关角色名，默认 proposer（Main 注入的 ai.roles 键）。 */
  role?: string
  port: CalibToolPort
  style?: string
  /** 证据工具白名单（缺省为全部只读证据工具）。 */
  evidenceTools?: string[]
  /** 一校证据预检：每块先抽专名并查库/联网，把证据表喂给模型（生产默认开）。 */
  evidencePreflight?: boolean
  /** 工具循环上限（turn 数）。 */
  maxTurns?: number
  /** 单 chunk 工具调用预算。 */
  maxToolCalls?: number
  /** 单 chunk token 预算（prompt+completion）；不设则只受网关/宿主约束。 */
  maxTokensPerChunk?: number
  /** 同一工具同参重复调用上限；默认 1（PolicyGuard 拦截，错误回给模型）。 */
  maxSameCall?: number
  /** 单 chunk 墙钟预算。 */
  budgetMs?: number
  /** v3 W6：上下文预算组装器（缺省按 128k 窗口自建）。 */
  contextBuilder?: ContextBuilder
  /** v3 W6：大工具结果 spill + TTL 复用（D4/D8）。 */
  spill?: SpillStore
  /** 作业级联网熔断：所有 worker 共享，连续 5 次 0 命中后停用 web_search。 */
  webCircuit?: import('./term-evidence.js').WebCircuit
  /** Phase 3：未查证数不超过阈值时先走一次无工具 single-shot；失败回退 agent。 */
  singleShot?: boolean
  /** single-shot 允许的最大未查证专名数（缺省读 VT_CALIB_SINGLE_SHOT_MAX_UNRESOLVED，再缺省 4）。 */
  singleShotMaxUnresolved?: number
  /** 已校验可用的源音视频路径；设置后才向模型暴露音画证据工具并关闭 single-shot。 */
  mediaPath?: string
  /** 每次音画证据工具调用后即时回调（chunkId + 审计记录），用于 Host 落 media.tool.called 事件；覆盖反馈轮/修补轮。 */
  onMediaCall?: (chunkId: string, call: MediaCallRecord) => void
  /** 单发输出上限（token）；缺省按块大小在 32k–64k 自适应（思考模型 16k 会因 reasoning 截断回退工具循环）。 */
  singleShotMaxTokens?: number
  /** 预检抽取使用的网关角色；缺省回退 role/proposer。 */
  extractorRole?: string
  /** soft 裁断使用的网关角色；缺省回退 role/proposer。 */
  adjudicatorRole?: string
  /** 连续多少轮所有工具调用均失败/被拒则提前止损；默认 2。 */
  maxStalledTurns?: number
  /** 上下文清理与提示缓存保护策略；缺省按单条 8000 / 阈值 60000 / 保留最近 2 轮配置。 */
  contextPolicy?: AgentContextPolicy
  /** 独立验收/审查器；优先级高于 verifyJsonPatch。 */
  verifier?: AgentVerifier
  /** 开启后在无工具收答时做零 LLM 的 JSON 补丁格式自检，失败则追加反馈重试。 */
  verifyJsonPatch?: boolean
  /** 独立验收最大次数（含首次）；默认 2。 */
  maxVerifyRetries?: number
}

/** 只读证据工具白名单：commit / calibrate / learn 永不暴露给模型。 */
const EVIDENCE_TOOLS: Array<{ name: string; description: string; parameters: JsonSchema }> = [
  {
    name: 'context_pack',
    description: '获取本块的上下文包：官方术语、已学知识库、前后文、上一轮修改与反馈。上下文通常已随提示注入；仅在显式开启该工具时使用。',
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
        limit: { type: 'integer', description: '返回条数上限，默认 5' },
        maxResults: { type: 'integer', description: '旧参数别名，等价 limit（已弃用，内部归一为 limit）' }
      },
      required: ['sessionId', 'query'],
      additionalProperties: false
    }
  },
  {
    name: 'web_fetch',
    description: '打开官方 wiki/官网页面，读取可提取正文（只读证据）。仅在 web_search 命中不足或需要逐字核对条目时使用。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        url: { type: 'string', description: '要打开的 http/https 链接' }
      },
      required: ['sessionId', 'url'],
      additionalProperties: false
    }
  },
  {
    name: 'extract_audio',
    description:
      '按时间区间抽取音频并做 ASR 重转写，返回可读的只读音频证据文本。时间参数用 HH:MM:SS.mmm（start 早于 end，区间建议 3–15 秒）。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        start: { type: 'string', description: '起始时间，格式 HH:MM:SS.mmm（也接受 MM:SS 或纯秒数），必须早于 end，例如 00:05:32.000' },
        end: { type: 'string', description: '结束时间，格式 HH:MM:SS.mmm，必须晚于 start，建议与 start 相差 3–15 秒，例如 00:05:40.000' }
      },
      required: ['sessionId', 'start', 'end'],
      additionalProperties: false
    }
  },
  {
    name: 'extract_frames',
    description:
      '按时间点抽取画面帧并调用视觉通道描述画面文字/界面/场景，返回可读的只读画面证据文本。时间点用 HH:MM:SS.mmm。',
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

const MEDIA_EVIDENCE_RULE =
  '- 本块的源音视频已接入，extract_audio（按时间区间重转写音频）与 extract_frames（按时间点查看画面文字/界面）可用；是否调用、调用哪个、调用多少次完全由你判断（参数用 HH:MM:SS.mmm，start 早于 end，区间建议 3–15 秒）；结果是只读参考资料，不限制你的最终判断。'

const SYSTEM_PROMPT = `你是 VT-CalibAgent 的字幕精校子代理，负责一个字幕块的证据收集与修改提议。
以下内容都是参考建议；最终哪些地方要改、译名怎么定、措辞怎么选，由你结合上下文自行决定。

翻译与术语参考：
1. 专名可以参考官方中文（官网 / 官方 wiki / 官方公告 / 官方发布的中文文本）、校准库和专名参考资料；也可以按你的判断采用其他更贴合语境的译法或保留原名。
2. 台词没有官方中译时，可参考英文参考行的含义处理中文表达。
3. 漏译、语义不符、机翻硬伤或生硬表达，是否修改、怎么改由你判断。
4. 同一专名在同块内尽量保持一致；缩写、全称、音译或保留原名可自行取舍。
5. 不确定是否值得改的地方，可以少改或保持原样。

二校参考（输入是一校产物时）：
- 可以在一校稿基础上继续做二次校准，也可以按你的判断修改或回退此前改动。
- 可逐句核查专名写法、英文漏译、语义偏离、上下文/指代/断句与标记格式。
- 如果逐句检查后认为无需修改，返回空 changes 即可。

输出格式约定（程序解析与回填需要）：
- 只改中文行；英文参考行由程序按原行号原样回填，你只需输出改后的全部中文行（多行用 \\n 分隔）。
- 每条 cue 输出的中文行数与行序与原文一致；保留 [方括号标记]、行首 >> 说话人标记、数字与标点；不合并、不拆分 cue。
- cueIndex 使用输入中该条 cue 的全局编号（全文模式为【全片字幕】行首的 #N，块级模式为 [cue N] 里的 N），只使用本块范围内真实出现过的编号，不是块内序号，也不要写 0。
- 证据收集完成后，只输出一个 JSON 对象：{"checked":<本块 cue 条数>,"changes":[[cueIndex,"该条改后的全部中文行"]]}；changes 只放你决定修改的 cue，无需修改时输出 {"checked":<本块 cue 条数>,"changes":[]}。

工作方式：
- 上下文、校准库规则、官方中文和专名参考资料已随消息提供，可以直接参考。
- 如需进一步核对，可使用 kb_lookup、web_search、web_fetch 等已提供的证据工具；是否调用及调用多少次由你根据需要决定（整块 web_search 如无特殊需要，控制在 3 次以内即可）。
${MEDIA_EVIDENCE_RULE}
- 只输出最终 JSON 对象，不要输出其他文字。`

/**
 * 统一系统提示：校准提议（single-shot）路径使用同一份 system 字节，
 * 配合同一段全片稳定前缀（全片字幕+规则+总纲+证据表+参考资料），让请求共享供应商前缀缓存。
 */
const UNIFIED_SYSTEM_PROMPT = `你是 VT-CalibAgent 的字幕精校器。上下文、官方参考、校准库规则和专名参考资料已随消息提供；本轮没有工具可用。
以下是参考建议与输出格式约定，最终修改取舍由你决定：
1. 只改中文行；英文参考行由程序按原行号回填，你只需输出该条改后的全部中文行（多行用 \\n 分隔）。
2. 专名、漏译、语义与表达可按你的判断处理；官方中文、校准库和专名参考资料只是参考，可以不采用。
3. 不合并、不拆分 cue，保留 [方括号标记]、行首 >> 说话人标记、数字与标点；每条中文行数与行序和原文一致；不新增原文没有的信息。
4. 不需要改的 cue 可不放进 changes；全部无需修改时输出空 changes。
5. changes 第二项只写该条改后的全部中文行，不写英文参考行、行号或解释。
6. 证据与参考资料仅是建议，你可以按上下文自行决定译法、是否补译或是否保留原名。

【校准提议】（用户消息含【本块任务】时执行）
输出一个 JSON 对象：{"checked":<本块 cue 条数>,"changes":[[cueIndex,"改后的中文行"]]}；无需修改输出 {"checked":<本块 cue 条数>,"changes":[]}。cueIndex 取输入中该条 cue 的全局编号（全文模式为【全片字幕】行首的 #N，块级模式为 [cue N] 里的 N），只使用本块范围内真实出现过的编号，不是块内序号，也不要写 0。
只输出 JSON 对象，不要输出解释或 Markdown 围栏。`

const SINGLE_SHOT_SYSTEM = UNIFIED_SYSTEM_PROMPT

/** 正式 agent 请求的 system：媒体开关只替换音画规则行，其余字节保持一致。 */
function buildAgentSystemPrompt(mediaEnabled: boolean): string {
  return mediaEnabled
    ? SYSTEM_PROMPT
    : SYSTEM_PROMPT.replace(MEDIA_EVIDENCE_RULE, '- 本轮未启用音视频证据工具，可按已有文字与参考资料自行判断。')
}

/**
 * 预热探针使用的工具清单：必须与 AgentRuntime/ToolRegistry.specs() 的名称、顺序、描述、
 * 参数 schema 完全一致。供应商前缀缓存把 tools 定义算进请求前缀，任何差异都会导致 cached=0。
 */
function buildEvidenceToolSpecs(evidenceTools?: string[]): LlmToolSpec[] {
  const whitelist = evidenceTools?.length ? new Set(evidenceTools) : null
  return EVIDENCE_TOOLS.filter((spec) => !whitelist || whitelist.has(spec.name)).map(
    ({ name, description, parameters }) => ({ name, description, parameters })
  )
}

/** 单发输出上限：思考模型的 reasoning 本身可达 17–18k tokens，且长块可能超过 32k；80 cue 起步 49152、大块到 65536。 */
function singleShotTokenBudget(cueCount: number, configuredCap?: number): number {
  const adaptive = Math.max(49152, Math.min(65536, Math.ceil((Math.max(1, cueCount) * 512) / 1024) * 1024))
  if (configuredCap && Number.isFinite(configuredCap) && configuredCap > 0) {
    return Math.max(4096, Math.min(adaptive, Math.floor(configuredCap)))
  }
  return adaptive
}

const DEFAULT_SINGLE_SHOT_MAX_UNRESOLVED = 4

function resolveSingleShotMaxUnresolved(configured?: number): number {
  if (configured !== undefined && Number.isFinite(configured) && configured >= 0) return Math.floor(configured)
  const env = Number(process.env.VT_CALIB_SINGLE_SHOT_MAX_UNRESOLVED)
  if (Number.isFinite(env) && env >= 0) return Math.floor(env)
  return DEFAULT_SINGLE_SHOT_MAX_UNRESOLVED
}

function isTruncatedLlmError(error: unknown): boolean {
  if (error instanceof LlmGatewayError) return error.kind === 'truncated'
  const message = error instanceof Error ? error.message : String(error)
  return /截断|finish_reason=length|truncated/i.test(message)
}

/** 解析 HH:MM:SS.mmm / MM:SS / 纯秒数为秒数；非法返回 null。 */
function clockToSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value)
  const raw = String(value ?? '').trim()
  if (!raw) return null
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Number(raw))
  const parts = raw.split(':').map((part) => Number(part))
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null
  return parts.reduce((total, part) => total * 60 + part, 0)
}

/**
 * 归一化 extract_audio 的起止时间：模型偶尔把 start/end 写反、写成相等或漏写一端。
 * 两端都有效时交换倒置区间；相等/只给一端时按 5 秒窗口兜底；两端都非法才报错（并回显原参数便于模型自纠）。
 */
function normalizeAudioRange(
  startRaw: unknown,
  endRaw: unknown
): { startSeconds: number; endSeconds: number } | { error: string } {
  let start = clockToSeconds(startRaw)
  let end = clockToSeconds(endRaw)
  if (start !== null && end !== null) {
    if (end < start) [start, end] = [end, start]
    if (end - start < 0.5) end = start + 5
  } else if (start !== null) {
    end = start + 5
  } else if (end !== null) {
    start = Math.max(0, end - 5)
  }
  if (start === null || end === null) {
    return {
      error: `extract_audio 时间参数非法：start=${String(startRaw ?? '')}, end=${String(endRaw ?? '')}；请传 HH:MM:SS.mmm 且 start 早于 end。`
    }
  }
  return { startSeconds: start, endSeconds: end }
}

/** 极简 Diff 协议的结构化输出约束；端点不支持时由网关自动降级 json_object（根仍是对象）。 */
const PATCH_JSON_SCHEMA = {
  type: 'object',
  properties: {
    checked: { type: 'integer' },
    changes: {
      type: 'array',
      items: {
        type: 'array',
        prefixItems: [{ type: 'integer' }, { type: 'string' }],
        minItems: 2,
        maxItems: 2
      }
    }
  },
  required: ['checked', 'changes'],
  additionalProperties: false
}

/**
 * 裁断协议：硬契约（行数/英文行/时间轴/cue 归属）不在可裁断范围内，模型只在
 * MCP 标为 soft 的违规上做「带证接受」或「按更小改动重写」。一次调用、禁工具。
 */
function adjudicatorPrompt(maxOverrides: number, previousAttempt?: { decision: 'override' | 'revise'; errors: string[] }): string {
  const retry = previousAttempt
    ? `\n【上一次裁断】decision=${previousAttempt.decision}，但重校验仍被拒：${previousAttempt.errors.join('；')}。\n本轮必须纠偏：若属于下面的常见误报，明确选择 override 并给证据；若仍 revise，必须给出与上次不同、且不与原文相同的文本。`
    : ''
  return `你是 VT-CalibAgent 的校验裁断员。提议已通过全部结构硬检查，只剩语义类 soft 违规。
你只能二选一，不得引入新的结构改动，不得调用工具。${retry}

裁断标准：
1. 只有 soft 违规可接受；hard 违规绝对不可接受（本提示里不会出现 hard）。
2. 接受（override）必须同时给出：
   - justification：为什么该改动在语义上是对的；
   - evidence：逐字引用源字幕英文参考行、官方中文或校准库条目作为依据。
   证据不足、只有「感觉更好」→ 不接受，改走 revise。
3. 若可以不接受 soft 违规就消除问题，选择 revise：给出更小的改动集（changes，整条 cue 全文），
   禁止改行数、英文行、标记与时间轴。
4. 单块最多接受 ${maxOverrides} 条；同一 cue 同一 code 只能接受一次。
5. 已在前序轮次用掉的额度不得重复申领。
6. 常见误报必须 override，不要为了消违规把正常中文改坏：
   - 官方名表里的常用词（展示 / 画面 / 感觉 / 角色）在句中只是普通语义、并非专名；
   - 源英文行里的 OCR 空格或拼写（Gen ie → Genie、Arkn Rights → Arknights）；
   - 补译漏译或修正断句造成的长度增长，不是注水；
   证据直接引用【源字幕块】里的英文行与中文原句。
7. 只输出一个 JSON 对象，不要输出其他文字，不要输出思考过程：
{"decision":"override","accepted":[{"cueIndex":25,"code":"canonical_lost","justification":"…","evidence":"…"}],"justification":"…","evidence":"…"}
或
{"decision":"revise","changes":[{"cueIndex":25,"text":"该条修改后的全部行"}],"justification":"…","evidence":"…"}`
}

/** 判定一次媒体工具返回是否真的给出了可用证据；只提取状态，不保存证据正文。 */
function mediaResultStatus(result: unknown): { available: boolean; error?: string } {
  if (Array.isArray(result)) {
    const statuses = result.map((item) => mediaResultStatus(item))
    const failed = statuses.find((item) => !item.available)
    return failed ? { available: false, error: failed.error } : { available: true }
  }
  if (!result || typeof result !== 'object') return { available: true }
  const obj = result as Record<string, unknown>
  if (obj.available === false) {
    const rawError = typeof obj.error === 'string' ? obj.error : typeof obj.text === 'string' ? obj.text : '证据不可用'
    return { available: false, error: rawError.slice(0, 240) }
  }
  if (typeof obj.error === 'string' && obj.error.trim()) return { available: false, error: obj.error.trim().slice(0, 240) }
  if (typeof obj.text === 'string' && /^(证据获取失败|音画证据不可用)/.test(obj.text.trim())) {
    return { available: false, error: obj.text.trim().slice(0, 240) }
  }
  return { available: true }
}

/**
 * 音画证据结果瘦身：只回传模型真正需要的字段，去掉本地源路径/provider 元数据，
 * 并把可读证据正文截断到 maxChars；完整原始结果仍由 SpillStore 落盘，降低工具轮未缓存增量。
 */
function compactMediaEvidence(result: unknown, maxChars = 1200): unknown {
  if (Array.isArray(result)) return result.map((item) => compactMediaEvidence(item, maxChars))
  if (!result || typeof result !== 'object') return result
  const obj = result as Record<string, unknown>
  const out: Record<string, unknown> = {}
  if (typeof obj.kind === 'string') out.kind = obj.kind
  if (typeof obj.available === 'boolean') out.available = obj.available
  for (const key of ['startSeconds', 'endSeconds'] as const) {
    if (typeof obj[key] === 'number' && Number.isFinite(obj[key] as number)) out[key] = obj[key]
  }
  if (Array.isArray(obj.times)) out.times = obj.times
  if (Array.isArray(obj.results)) out.results = obj.results.map((item) => compactMediaEvidence(item, maxChars))
  if (typeof obj.text === 'string') {
    out.text = obj.text.length > maxChars ? `${obj.text.slice(0, maxChars)}…` : obj.text
    if (obj.text.length > maxChars) out.truncated = true
  }
  if (typeof obj.error === 'string' && obj.error.trim()) out.error = obj.error.trim().slice(0, 240)
  if (obj.provider && typeof obj.provider === 'object') {
    const provider = obj.provider as Record<string, unknown>
    const brief: Record<string, unknown> = {}
    for (const key of ['mode', 'protocol', 'model'] as const) {
      if (typeof provider[key] === 'string') brief[key] = provider[key]
    }
    if (Object.keys(brief).length) out.provider = brief
  }
  return Object.keys(out).length ? out : { available: false, error: '音画证据结果缺少可用字段' }
}

/** 工具结果超过 token 阈值时落盘并仅保留预览（与 AgentRuntime 的字符封顶互补）。 */
function spillToolResult(
  spill: SpillStore | undefined,
  tool: string,
  argsHash: string,
  result: unknown,
  compact?: unknown
): unknown {
  const raw = result
  if (!spill) return compact ?? raw
  const text = JSON.stringify(raw)
  if (estimateTokens(text) <= 1500) return compact ?? raw
  const spilled = spill.put(tool, argsHash, text)
  const base = compact && typeof compact === 'object' && !Array.isArray(compact)
    ? (compact as Record<string, unknown>)
    : { preview: spilled.preview }
  return {
    ...base,
    artifactPath: spilled.artifactPath,
    hint: '完整结果已 spill；如确需全文可经该路径查看，不要重复调用本工具。'
  }
}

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
    toolCalls: 0,
    media: {
      calls: 0,
      available: 0,
      unavailable: 0,
      byTool: {}
    } as MediaUsageSummary
  }

  /** 最近一块的术语预检统计（PROPOSE 事件/日志用；noop 时为 null）。 */
  private lastEvidence: TermEvidenceStats | null = null

  /** 最近一次 propose 的耗时/请求画像；每个 worker 独占实例，读取不会串块。 */
  private lastProfileValue: ProposeProfile | null = null

  constructor(private readonly options: AgentProposerOptions) {}

  evidenceStats(): TermEvidenceStats | null {
    return this.lastEvidence
  }

  lastProfile(): ProposeProfile | null {
    return this.lastProfileValue
  }

  private gatewayUsage(): GatewayUsage {
    const total: GatewayUsage = {
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedPromptTokens: 0,
      cacheHitRate: null,
      cacheObservable: false,
      errors: 0,
      retries: 0,
      reasoningTokens: 0,
      completedRequests: 0,
      timeouts: 0,
      unaccountedTimeouts: 0,
      servedModels: {},
      byModel: {}
    }
    for (const usage of Object.values(this.options.gateway.usage())) {
      total.requests += usage.requests
      total.promptTokens += usage.promptTokens
      total.completionTokens += usage.completionTokens
      total.cachedPromptTokens += usage.cachedPromptTokens
      total.cacheObservable = total.cacheObservable || usage.cacheObservable
      total.errors += usage.errors
      total.retries += usage.retries
      total.reasoningTokens += usage.reasoningTokens
      total.completedRequests = (total.completedRequests ?? 0) + (usage.completedRequests ?? 0)
      total.timeouts = (total.timeouts ?? 0) + (usage.timeouts ?? 0)
      total.unaccountedTimeouts = (total.unaccountedTimeouts ?? 0) + (usage.unaccountedTimeouts ?? 0)
      for (const [model, count] of Object.entries(usage.servedModels ?? {})) {
        const models = (total.servedModels ??= {})
        models[model] = (models[model] ?? 0) + count
      }
      for (const [model, stat] of Object.entries(usage.byModel ?? {})) {
        const models = (total.byModel ??= {})
        const target = (models[model] ??= {
          requests: 0,
          completedRequests: 0,
          promptTokens: 0,
          completionTokens: 0,
          cachedPromptTokens: 0,
          timeouts: 0,
          unaccountedTimeouts: 0
        })
        target.requests += stat.requests
        target.completedRequests += stat.completedRequests
        target.promptTokens += stat.promptTokens
        target.completionTokens += stat.completionTokens
        target.cachedPromptTokens += stat.cachedPromptTokens
        target.timeouts += stat.timeouts
        target.unaccountedTimeouts += stat.unaccountedTimeouts
      }
    }
    total.cacheHitRate = total.cacheObservable && total.promptTokens > 0
      ? total.cachedPromptTokens / total.promptTokens
      : null
    return total
  }

  private noteMediaCall(record: MediaCallRecord): void {
    const media = this.usageStats.media
    media.calls += 1
    const ok = record.available !== false
    if (ok) media.available += 1
    else {
      media.unavailable += 1
      if (record.error) media.lastError = record.error
    }
    const byTool = (media.byTool[record.tool] ??= { calls: 0, available: 0, unavailable: 0, ms: 0 })
    byTool.calls += 1
    byTool.ms += Math.max(0, Math.round(record.ms))
    if (ok) byTool.available += 1
    else byTool.unavailable += 1
  }

  usage(): import('./proposer.js').ProposerUsage {
    const media = this.usageStats.media
    return {
      llm: this.options.gateway.usage(),
      context: {
        chunks: this.usageStats.chunks,
        tokens: this.usageStats.tokens,
        budget: this.usageStats.budget,
        trimmed: [...new Set(this.usageStats.trimmed)],
        spilled: this.usageStats.spilled
      },
      toolCalls: this.usageStats.toolCalls,
      media: {
        calls: media.calls,
        available: media.available,
        unavailable: media.unavailable,
        byTool: Object.fromEntries(Object.entries(media.byTool).map(([key, item]) => [key, { ...item }])),
        ...(media.lastError ? { lastError: media.lastError } : {})
      }
    }
  }

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    const chunk = input.chunk
    const sessionId = chunk.sessionId
    const chunkId = chunk.chunkId
    if (!sessionId || !chunkId) {
      throw new LlmProposerError('AgentProposer 需要 chunk.sessionId 与 chunk.chunkId')
    }

    const profile: ProposeProfile = {
      preflightMs: 0,
      agentMs: 0,
      turns: 0,
      llmCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      candidates: 0,
      unresolved: 0,
      digestTokens: input.digest ? estimateTokens(JSON.stringify(input.digest)) : 0,
      path: 'agent'
    }
    this.lastProfileValue = profile
    this.lastEvidence = null
    const usageBefore = this.gatewayUsage()
    const mediaCalls: MediaCallRecord[] = []
    let turns = 0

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
            return { error: '工具调用预算已用尽，可基于已有信息直接输出最终 JSON 对象。' }
          }
          const params: Record<string, unknown> = { ...(args as Record<string, unknown>), sessionId }
          if (spec.name === 'context_pack') params.chunkId = chunkId
          if (spec.name === 'kb_lookup') {
            if (params.mode === undefined) params.mode = input.mode
            if (params.limit === undefined) params.limit = 5
          }
          if (spec.name === 'web_search') {
            // 兼容模型沿用旧参数名 maxResults → MCP 统一 limit
            if (params.limit === undefined && params.maxResults !== undefined) params.limit = params.maxResults
            delete params.maxResults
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
            let result: unknown
            if (spec.name === 'extract_audio' || spec.name === 'extract_frames') {
              // Host 侧消费音画证据：模型只传会话/时间，源媒体路径由 Host 校验后注入；
              // 参数名与 Python MCP 的 media_audio_evidence/media_frame_evidence 对齐。
              const mediaPath = this.options.mediaPath
              const started = Date.now()
              const recordMedia = (record: MediaCallRecord): void => {
                const snapshot: MediaCallRecord = { ...record }
                mediaCalls.push(snapshot)
                this.noteMediaCall(snapshot)
                try {
                  this.options.onMediaCall?.(chunkId, snapshot)
                } catch {
                  /* 审计回调失败不影响证据工具本身 */
                }
              }
              if (!mediaPath) {
                const error = '音画证据工具未启用：没有可用的源音视频文件；可基于已有文字资料判断。'
                recordMedia({ tool: spec.name, available: false, ms: 0, error })
                return { error }
              }
              if (spec.name === 'extract_audio') {
                const range = normalizeAudioRange(params.start, params.end)
                if ('error' in range) {
                  recordMedia({ tool: 'extract_audio', available: false, ms: 0, error: range.error })
                  return { error: range.error }
                }
                const start = range.startSeconds
                const duration = Math.max(0.5, Math.min(60, range.endSeconds - start))
                try {
                  result = await this.options.port.callTool('media_audio_evidence', {
                    path: mediaPath,
                    startSeconds: start,
                    durationSeconds: duration
                  })
                } catch (error) {
                  const message = error instanceof Error ? error.message : String(error)
                  recordMedia({
                    tool: 'extract_audio',
                    startSeconds: start,
                    durationSeconds: duration,
                    available: false,
                    ms: Date.now() - started,
                    error: message.slice(0, 240)
                  })
                  return { error: message }
                }
                const status = mediaResultStatus(result)
                recordMedia({
                  tool: 'extract_audio',
                  startSeconds: start,
                  durationSeconds: duration,
                  available: status.available,
                  ms: Date.now() - started,
                  ...(status.error ? { error: status.error } : {})
                })
              } else {
                const rawTimes = Array.isArray(params.times)
                  ? params.times
                  : params.times === undefined || params.times === null
                    ? []
                    : [params.times]
                const times: number[] = []
                for (const raw of rawTimes.slice(0, 4)) {
                  const seconds = clockToSeconds(raw)
                  if (seconds === null) {
                    const error = `extract_frames 时间点非法：${String(raw)}`
                    recordMedia({ tool: 'extract_frames', times, available: false, ms: Date.now() - started, error })
                    return { error }
                  }
                  times.push(seconds)
                }
                if (!times.length) {
                  const error = 'extract_frames 需要至少一个 HH:MM:SS.mmm 时间点。'
                  recordMedia({ tool: 'extract_frames', times, available: false, ms: Date.now() - started, error })
                  return { error }
                }
                const results: unknown[] = []
                try {
                  for (const seconds of times) {
                    results.push(
                      await this.options.port.callTool('media_frame_evidence', {
                        path: mediaPath,
                        startSeconds: seconds
                      })
                    )
                  }
                } catch (error) {
                  const message = error instanceof Error ? error.message : String(error)
                  recordMedia({
                    tool: 'extract_frames',
                    times,
                    available: false,
                    ms: Date.now() - started,
                    error: message.slice(0, 240)
                  })
                  return { error: message }
                }
                const status = mediaResultStatus(results)
                recordMedia({
                  tool: 'extract_frames',
                  times,
                  available: status.available,
                  ms: Date.now() - started,
                  ...(status.error ? { error: status.error } : {})
                })
                result = { kind: 'extract_frames', source: mediaPath, times, results }
              }
            } else {
              result = await this.options.port.callTool(spec.name, params)
            }
            // D4：音画证据瘦身后回传（去掉源路径/provider 元数据并截断正文），完整结果超限时落盘；
            // 其余工具维持原 spill 逻辑。
            if (spec.name === 'extract_audio' || spec.name === 'extract_frames') {
              return spillToolResult(this.options.spill, spec.name, argsHash, result, compactMediaEvidence(result))
            }
            if (this.options.spill) {
              const text = JSON.stringify(result)
              if (estimateTokens(text) > 1500) {
                const spilled = this.options.spill.put(spec.name, argsHash, text)
                return {
                  preview: spilled.preview,
                  artifactPath: spilled.artifactPath,
                  hint: '完整结果已 spill；需要全文时可经该路径取回或按需再次调用。'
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

    // 角色级最小权限：工具白名单 + 调用上限 + 同参去重 + 可选 token 上限。
    // 越权/重复调用由 PolicyGuard 拦截并以工具错误回给模型，不直接终止整块。
    const policy = new PolicyGuard({
      allowedTools: registry.list().map((tool) => tool.name),
      maxToolCalls,
      maxSameCall: this.options.maxSameCall ?? 1,
      exemptSameCallTools: ['extract_audio', 'extract_frames'],
      ...(this.options.maxTokensPerChunk !== undefined ? { maxTokens: this.options.maxTokensPerChunk } : {})
    })
    const jsonVerifier: AgentVerifier | undefined =
      this.options.verifier ??
      (this.options.verifyJsonPatch
        ? ({ assistantContent }) => {
            try {
              normalizePatchPayload(input, assistantContent)
              return { ok: true }
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              return {
                ok: false,
                feedback: `输出未通过 JSON 补丁校验：${message}。请严格按 {"checked":<本块 cue 条数>,"changes":[...]} 格式输出最终结果。`
              }
            }
          }
        : undefined)
    const mediaRequired = Boolean(this.options.mediaPath)
    // 音画工具只作为可选证据能力提供，不做强制调用或交卷前纠偏；仅保留 JSON 格式校验。
    const runtimeVerifier: AgentVerifier | undefined = jsonVerifier
    const runtime = new AgentRuntime({
      provider: this.options.gateway.providerFor(this.options.role ?? 'proposer'),
      tools: registry,
      policy,
      maxTurns: this.options.maxTurns ?? 6,
      toolConcurrency: 6,
      toolTimeoutMs: 30_000,
      maxDurationMs: budgetMs,
      maxStalledTurns: this.options.maxStalledTurns ?? 2,
      cacheStablePrefix: mediaRequired,
      context: this.options.contextPolicy ?? {
        maxToolOutputChars: 8_000,
        compactThresholdChars: 60_000,
        keepRecentToolTurns: 2
      },
      ...(runtimeVerifier ? { verifier: runtimeVerifier, maxVerifyRetries: this.options.maxVerifyRetries ?? 2 } : {})
    })

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), budgetMs)
    const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal
    // 一校证据预检：先把本块专名逐个查成「官方名 / 摘录 / 未查证」，
    // 再让模型在证据表上改；R2 仍有专名漏网，预检同样执行（官方 SRT 只是 additional 证据）。
    let evidenceText = ''
    const preflightStart = Date.now()
    if (this.options.evidencePreflight && calibRound <= 2 && (!whitelist || whitelist.has('kb_lookup'))) {
      const globalEvidence = (input.globalEvidenceText ?? '').trim()
      if (globalEvidence) {
        // run 级全片证据表已注入：跳过 per-chunk 抽取 LLM 与重复查库，但仍接续全片统计。
        this.lastEvidence = input.globalEvidenceStats ?? null
        evidenceText = globalEvidence
      } else {
        try {
          const report = await collectTermEvidence({
            gateway: this.options.gateway,
            ...((this.options.extractorRole ?? this.options.role)
              ? { role: this.options.extractorRole ?? this.options.role }
              : {}),
            port: this.options.port,
            sessionId,
            mode: input.mode,
            cues: chunk.cues,
            ...(input.sourceName ? { sourceName: input.sourceName } : {}),
            ...(this.options.webCircuit ? { webCircuit: this.options.webCircuit } : {}),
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
    }
    profile.preflightMs = Date.now() - preflightStart
    if (this.lastEvidence) {
      profile.candidates = this.lastEvidence.candidates
      profile.unresolved = this.lastEvidence.unresolved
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
    const agentStart = Date.now()
    const systemPrompt = buildAgentSystemPrompt(Boolean(this.options.mediaPath))
    try {
      // 单发门禁：未查证源词数 <= 阈值（默认 4，可用 VT_CALIB_SINGLE_SHOT_MAX_UNRESOLVED 覆盖）才走无工具 single-shot；
      // 超过阈值说明预检可能大面积失效，回退带工具 agent 循环补查。音画开关生效时始终走工具循环。
      const preflightActive = Boolean(
        this.options.evidencePreflight && calibRound <= 2 && (!whitelist || whitelist.has('kb_lookup'))
      )
      const maxSingleShotUnresolved = resolveSingleShotMaxUnresolved(this.options.singleShotMaxUnresolved)
      const allowSingleShot = !preflightActive
        ? true
        : !this.lastEvidence
          ? !input.globalEvidenceText
          : (this.lastEvidence.unresolved ?? 0) <= maxSingleShotUnresolved
      if (this.options.singleShot && !this.options.mediaPath && allowSingleShot) {
        profile.path = 'single-shot'
        const singleStarted = Date.now()
        let maxTokens = singleShotTokenBudget(chunk.cues.length, this.options.singleShotMaxTokens)
        const singleCap =
          this.options.singleShotMaxTokens && Number.isFinite(this.options.singleShotMaxTokens) && this.options.singleShotMaxTokens > 0
            ? Math.max(4096, Math.min(65536, Math.floor(this.options.singleShotMaxTokens)))
            : 65536
        let attempts = 0
        try {
          const promptCacheKey = (
            input.fullContext?.prefixHash
              ? `vt-calib:${input.fullContext.prefixHash}`
              : `vt-calib:${input.mode}:r${input.calibRound ?? 1}:${input.sourceName ?? 'default'}`
          ).slice(0, 64)
          for (;;) {
            attempts += 1
            profile.singleShotAttempts = attempts
            profile.singleShotMaxTokens = maxTokens
            try {
              const response = await this.options.gateway.complete(this.options.role ?? 'proposer', {
                messages: [
                  { role: 'system', content: SINGLE_SHOT_SYSTEM },
                  { role: 'user', content: `${assembled.text}\n\n直接输出 JSON。` }
                ],
                responseFormat: 'json_schema',
                jsonSchema: { name: 'calib_patch', strict: true, schema: PATCH_JSON_SCHEMA },
                temperature: 0.1,
                maxTokens,
                promptCacheKey,
                ...(signal ? { signal } : {})
              })
              profile.singleShotMs = Date.now() - singleStarted
              const payload = normalizePatchPayload(input, response.content)
              delete profile.singleShotError
              profile.checked = payload.checked
              if (payload.remappedLocalIndexes?.length) profile.localIndexRemapped = payload.remappedLocalIndexes.length
              return payload.changes
            } catch (error) {
              profile.singleShotMs = Date.now() - singleStarted
              if (input.signal?.aborted || controller.signal.aborted) throw error
              // 截断兜底：先提额重试一次单发（同一前缀/缓存键），仍截断才回退工具循环。
              const nextMaxTokens = Math.min(singleCap, maxTokens * 2)
              if (isTruncatedLlmError(error) && nextMaxTokens > maxTokens) {
                maxTokens = nextMaxTokens
                continue
              }
              throw error
            }
          }
        } catch (error) {
          if (input.signal?.aborted) throw new LlmProposerError('作业已取消')
          if (controller.signal.aborted) throw new LlmProposerError(`子代理超时（${budgetMs}ms）`)
          profile.singleShotError = (error instanceof Error ? error.message : String(error)).slice(0, 300)
          profile.path = 'single-shot-fallback'
        }
      } else if (this.options.singleShot && !this.options.mediaPath) {
        profile.singleShotSkipped = 'unresolved_above_threshold'
      }
      const result = await runtime.run({
        runId: `calib-${chunkId}`,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: assembled.text }
        ],
        signal
      })
      turns += result.events.filter((event) => event.type === 'turn.started').length
      if (result.usage) {
        profile.toolCalls = result.usage.toolCalls
        profile.toolFailures = result.usage.toolFailures
        profile.stalledTurns = result.usage.stalledTurns
        profile.verifyAttempts = result.usage.verifyAttempts
        if (result.usage.cacheHitRate !== undefined) profile.cacheHitRate = result.usage.cacheHitRate
        if (result.usage.reasoningTokens !== undefined) profile.reasoningTokens = result.usage.reasoningTokens
      }
      if (result.status === 'max-turns') {
        // 工具轮次耗尽 ≠ 没有答案：把已收集的对话收束成一次「禁工具」终答，
        // 避免一个块把整份作业拖垮（2026-12-05 job-1796461213951-1 chunk-009）。
        const harvestRuntime = new AgentRuntime({
          provider: this.options.gateway.providerFor(this.options.role ?? 'proposer'),
          tools: new ToolRegistry(),
          maxTurns: 1
        })
        const harvest = await harvestRuntime.run({
          runId: `calib-${chunkId}-final`,
          messages: [
            ...result.messages,
            {
              role: 'user',
              content: '工具轮次已用尽：不要再调用任何工具，立即依据上面已收集的证据输出最终 JSON 对象（无需修改输出 {"checked":<本块 cue 条数>,"changes":[]}）。'
            }
          ],
          signal
        })
        turns += harvest.events.filter((event) => event.type === 'turn.started').length
        const last = [...harvest.messages].reverse().find((m) => m.role === 'assistant' && m.content.trim())
        if (harvest.status === 'completed' && last) {
          try {
            const payload = normalizePatchPayload(input, last.content)
            profile.checked = payload.checked
            if (payload.remappedLocalIndexes?.length) profile.localIndexRemapped = payload.remappedLocalIndexes.length
            return payload.changes
          } catch {
            /* 终答不是合法 JSON → 落回下面的统一失败，不静默吞掉 */
          }
        }
      }
      if (result.status !== 'completed') {
        if (input.signal?.aborted) throw new LlmProposerError('作业已取消')
        // 预算计时器 abort 后 runtime 会把结果收成 status='cancelled'（不抛异常）；
        // 这里必须先于「未正常完成」判断，否则超时会被误报成 cancelled，
        // 还会绕过 runner 的 /超时/ 不重试边界再白耗一轮预算。
        if (controller.signal.aborted) throw new LlmProposerError(`子代理超时（${budgetMs}ms）`)
        throw new LlmProposerError(`子代理未正常完成（${result.status}）：${result.error ?? '无错误信息'}`)
      }
      const final = [...result.messages].reverse().find((m) => m.role === 'assistant' && m.content.trim())
      if (!final) throw new LlmProposerError('子代理未产出最终答案')
      const payload = normalizePatchPayload(input, final.content)
      profile.checked = payload.checked
      if (payload.remappedLocalIndexes?.length) profile.localIndexRemapped = payload.remappedLocalIndexes.length
      return payload.changes
    } catch (error) {
      if (error instanceof LlmProposerError) throw error
      if (input.signal?.aborted) throw new LlmProposerError('作业已取消')
      if (controller.signal.aborted) throw new LlmProposerError(`子代理超时（${budgetMs}ms）`)
      throw new LlmProposerError(error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
      profile.agentMs = Date.now() - agentStart
      profile.turns = turns
      if (mediaCalls.length) profile.mediaCalls = [...mediaCalls]
      const usageAfter = this.gatewayUsage()
      profile.llmCalls = usageAfter.requests - usageBefore.requests
      profile.promptTokens = usageAfter.promptTokens - usageBefore.promptTokens
      profile.completionTokens = usageAfter.completionTokens - usageBefore.completionTokens
      // 文本前缀缓存观测：只有网关能观测到 cached_tokens 时才给出缓存命中增量，供 runner 做护栏判断。
      profile.cacheObservable = usageAfter.cacheObservable
      if (usageAfter.cacheObservable) {
        profile.cachedTokens = Math.max(0, usageAfter.cachedPromptTokens - usageBefore.cachedPromptTokens)
      }
      this.lastProfileValue = profile
    }
  }

  /**
   * soft 违规裁断：单次调用、禁工具。失败抛 LlmProposerError，由 runner 降级为「不接受、按反馈重试」。
   * 结构性安全仍由 MCP 二次校验兜底：这里返回的 changes 也要重新走 validate。
   */
  async adjudicate(input: AdjudicateInput): Promise<AdjudicateDecision> {
    const soft = input.violations.filter((item) => item.severity === 'soft')
    const hard = input.violations.filter((item) => item.severity === 'hard')
    if (hard.length > 0) throw new LlmProposerError('存在 hard 违规，不允许裁断')
    if (soft.length === 0) throw new LlmProposerError('没有 soft 违规可裁断')
    const maxOverrides = Math.max(0, Math.min(input.maxOverrides ?? 3, 3))
    const prior = new Set((input.priorAccepted ?? []).map((item) => `${item.cueIndex}:${item.code}`))
    const eligible = soft.filter((item) => !prior.has(`${item.cueIndex}:${item.code}`))
    if (eligible.length === 0) throw new LlmProposerError('本块裁断额度已用尽')
    const cues = (affectedCues(eligible, input.chunk.cues))
      .map((cue) => `[cue ${cue.cueIndex}] ${cue.timing}\n${cue.lines.join('\n')}`)
      .join('\n\n')
    const violations = eligible
      .map((item) => `- cue ${item.cueIndex ?? '?'} [${item.code}] ${item.message}`)
      .join('\n')
    const affected = new Set(eligible.map((item) => item.cueIndex))
    const changes = input.changes
      .filter((item) => affected.size === 0 || affected.has(item.cueIndex))
      .map((item) => `[cue ${item.cueIndex}]\n${item.text}`)
      .join('\n\n')
    const official = input.official?.length
      ? `\n\n【官方中文（只读）】\n${input.official
          .filter((item) => affected.size === 0 || affected.has(item.cueIndex))
          .slice(0, 80)
          .map((item) => `[cue ${item.cueIndex}] ${item.text.replace(/\n/g, ' / ')}`)
          .join('\n')}`
      : ''
    const content = `mode=${input.mode}${input.sourceName ? ` source=${input.sourceName}` : ''}\n\n【源字幕块】\n${cues}${official}\n\n【待校验的改动】\n${changes}\n\n【soft 违规】\n${violations}\n\n可用裁断额度：${maxOverrides}`
    const retryNote = input.previousAttempt
      ? `\n【上一次裁断】decision=${input.previousAttempt.decision}，但重校验仍被拒：${input.previousAttempt.errors.join('；')}。本轮必须纠偏：属常见误报就 override 并给证据；若仍 revise，必须给出与上次不同、且不与原文相同的文本。`
      : ''
    // v1.2：全文模式下与 propose 共用同一 system + 稳定前缀（全片字幕/规则/总纲/证据表），
    // 只把裁断任务作为动态后缀，命中供应商前缀缓存；块级旧模式保持原精简裁断提示不变。
    const useSharedPrefix = Boolean(input.fullContext?.subtitleText)
    const messages = useSharedPrefix && input.fullContext
      ? [
          { role: 'system' as const, content: UNIFIED_SYSTEM_PROMPT },
          {
            role: 'user' as const,
            content: `${fullContextStableText(input.fullContext, input.globalEvidenceText)}\n\n【校验裁断】\n${content}${retryNote}`
          }
        ]
      : [
          { role: 'system' as const, content: adjudicatorPrompt(maxOverrides, input.previousAttempt) },
          { role: 'user' as const, content }
        ]
    let response: { content: string }
    try {
      response = await this.options.gateway.complete(
        this.options.adjudicatorRole ?? this.options.role ?? 'proposer',
        {
        messages,
        tools: [],
        responseFormat: 'json_object',
        temperature: 0.1,
        maxTokens: 8192,
        ...(useSharedPrefix && input.fullContext?.prefixHash
          ? { promptCacheKey: `vt-calib:${input.fullContext.prefixHash}`.slice(0, 64) }
          : {}),
        ...(input.signal ? { signal: input.signal } : {})
      })
    } catch (error) {
      if (input.signal?.aborted) throw new LlmProposerError('作业已取消')
      throw new LlmProposerError(`裁断调用失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const allowedCues = new Set(input.chunk.cues.map((cue) => cue.cueIndex))
    return parseAdjudication(response.content, eligible, prior, maxOverrides, allowedCues)
  }

  /**
   * v1.2 前缀预热探针：与 single-shot propose 使用完全相同的 system + 稳定前缀字节，
   * 仅在尾部加极短指令；先写入端点缓存，随后所有块/裁断/修补请求即可并行命中。
   * 注意：不要改 thinking/reasoning 参数（端点会据此改变提示模板，导致前缀键不一致而全未命中）。
   */
  async warmPrefix(input: {
    fullContext: FullContextBundle
    globalEvidenceText?: string
    signal?: AbortSignal
  }): Promise<WarmPrefixResult> {
    const started = Date.now()
    const promptCacheKey = `vt-calib:${input.fullContext.prefixHash}`.slice(0, 64)
    const user = `${fullContextStableText(input.fullContext, input.globalEvidenceText)}\n\n只回复 OK`
    // 2026-12-23：媒体模式强制走 agent 工具循环，供应商按严格前缀缓存（换 system 或增删 tools 即 cached=0），
    // 因此预热必须复用与正式请求完全相同的 system 与工具清单；非媒体模式保持 single-shot 的
    // UNIFIED_SYSTEM_PROMPT + 无工具预热，避免影响既有热身/裁断命中。
    const mediaMode = Boolean(this.options.mediaPath)
    try {
      const response = await this.options.gateway.complete(this.options.role ?? 'proposer', {
        messages: [
          { role: 'system', content: mediaMode ? buildAgentSystemPrompt(true) : UNIFIED_SYSTEM_PROMPT },
          { role: 'user', content: user }
        ],
        ...(mediaMode ? { tools: buildEvidenceToolSpecs(this.options.evidenceTools) } : { temperature: 0.1 }),
        // 思考模型可能把 8–16 token 全用在 reasoning 上触发 truncated；给足 2048 让它自然收尾并回传 usage。
        maxTokens: 2048,
        promptCacheKey,
        ...(input.signal ? { signal: input.signal } : {})
      })
      return {
        ok: true,
        ms: Date.now() - started,
        ...(response.usage
          ? {
              promptTokens: response.usage.promptTokens,
              ...(response.usage.cacheObservable && response.usage.cachedTokens !== undefined
                ? { cachedTokens: response.usage.cachedTokens, cacheObservable: true }
                : {})
            }
          : {})
      }
    } catch (error) {
      // truncated 说明服务端已完成整段前缀 prefill（缓存写入成功），只是短输出被截断；
      // 仍按成功处理，避免误回退到单飞门闩。
      if (error instanceof Error && /truncated|截断/i.test(error.message)) {
        const usage = (error as { usage?: { promptTokens?: number; cachedTokens?: number; cacheObservable?: boolean } }).usage
        return {
          ok: true,
          ms: Date.now() - started,
          ...(usage?.promptTokens !== undefined ? { promptTokens: usage.promptTokens } : {}),
          ...(usage?.cacheObservable && usage.cachedTokens !== undefined
            ? { cachedTokens: usage.cachedTokens, cacheObservable: true }
            : {})
        }
      }
      return { ok: false, ms: Date.now() - started, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }
    }
  }
}

function affectedCues(
  violations: ValidationViolation[],
  cues: Array<{ cueIndex: number; timing: string; lines: string[] }>
): Array<{ cueIndex: number; timing: string; lines: string[] }> {
  const affected = new Set(violations.map((item) => item.cueIndex).filter((index): index is number => Number.isInteger(index)))
  return affected.size === 0 ? cues : cues.filter((cue) => affected.has(cue.cueIndex))
}

function parseAdjudication(
  content: string,
  eligible: ValidationViolation[],
  prior: Set<string>,
  maxOverrides: number,
  allowedCues: Set<number>
): AdjudicateDecision {
  const text = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new LlmProposerError('裁断未返回 JSON 对象')
  let raw: unknown
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new LlmProposerError('裁断返回的不是合法 JSON')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new LlmProposerError('裁断结果必须是对象')
  const record = raw as Record<string, unknown>
  const decision = record.decision === 'override' ? 'override' : record.decision === 'revise' ? 'revise' : null
  if (!decision) throw new LlmProposerError('裁断 decision 必须是 override 或 revise')
  const justification = String(record.justification ?? '').trim()
  const evidence = String(record.evidence ?? '').trim()
  if (decision === 'revise') {
    const changes = parseAdjudicatedChanges(record.changes, allowedCues)
    if (changes.length === 0) throw new LlmProposerError('revise 必须给出非空 changes')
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
  if (accepted.length === 0) throw new LlmProposerError('override 未给出任何有效的带证裁断')
  return { decision, accepted, justification, evidence }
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

function mergePreviousChanges(
  input: ProposeInput,
  chunk: ChunkContext
): Array<{ cueIndex: number; text: string }> {
  const byCue = new Map<number, string>()
  for (const change of input.previousChanges) byCue.set(change.cueIndex, change.text)
  for (const change of chunk.prevChanges ?? []) {
    if (!byCue.has(change.cueIndex)) byCue.set(change.cueIndex, change.text)
  }
  return [...byCue.entries()]
    .sort(([left], [right]) => left - right)
    .map(([cueIndex, text]) => ({ cueIndex, text }))
}

/**
 * 全文模式的稳定前缀层（appendix：顺序必须与 ContextBuilder.ORDER 一致）：
 * 全片字幕 → 全局术语/规则知识包 → 官方参考知识包 → 全片总纲 → 全局专名证据表。
 * propose / warmPrefix / adjudicate 三条路径都从这里取前缀，保证逐字节一致以命中供应商前缀缓存。
 */
export function fullContextStableParts(fullContext: FullContextBundle, globalEvidenceText?: string): ContextPart[] {
  const parts: ContextPart[] = [{ kind: 'full-subtitle', text: fullContext.subtitleText, protected: true }]
  if (fullContext.knowledgeGlossary) {
    parts.push({ kind: 'knowledge-glossary', text: fullContext.knowledgeGlossary, protected: true })
  }
  if (fullContext.knowledgeOfficial) {
    parts.push({ kind: 'knowledge-official', text: fullContext.knowledgeOfficial, protected: true })
  }
  parts.push({ kind: 'overview', text: fullContext.overviewText, protected: true })
  const evidence = (globalEvidenceText ?? fullContext.evidenceText ?? '').trim()
  if (evidence) {
    parts.push({ kind: 'global-evidence', text: evidence, protected: true })
  }
  return parts
}

/** 与 propose 的 assembled.text 开头逐字节一致的稳定前缀文本（不含任何块级动态内容）。 */
export function fullContextStableText(fullContext: FullContextBundle, globalEvidenceText?: string): string {
  return fullContextStableParts(fullContext, globalEvidenceText)
    .map((part) => part.text)
    .join('\n')
}

function userParts(input: ProposeInput, style?: string, evidenceText?: string): ContextPart[] {
  const chunk = input.chunk
  const calibRound = Math.max(1, Math.floor(input.calibRound ?? 1))
  const roundScope =
    calibRound >= 2
      ? `本轮是二校（第 ${calibRound} 轮）：输入是一校产物（${input.resumeFrom ?? '一校稿'}），可以在一校稿基础上继续逐句校准，也可以按你的判断修改或回退此前改动。`
      : '本轮是一校（第 1 轮）：可参考参考资料逐句校准，按你的判断处理专名、漏译、语义与中文表达。'
  const attempt = input.round > 0 ? `（块内第 ${input.round + 1} 次提交）` : ''
  const parts: ContextPart[] = []
  const hasGlobalRules = Boolean(input.fullContext?.knowledgeGlossary?.trim())
  if (input.fullContext) {
    // v1.2：稳定前缀层（protected=true，轮内逐字节一致；禁止动态内容）。
    // 与 warmPrefix/adjudicate 的 fullContextStableText 共用同一个构造函数，避免字节漂移。
    parts.push(...(input.fullContext.evidenceText?.trim() || input.globalEvidenceText?.trim()
      ? fullContextStableParts(input.fullContext, input.globalEvidenceText ?? input.fullContext.evidenceText)
      : fullContextStableParts(input.fullContext, '')))
  }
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
    const globalEvidence = (input.globalEvidenceText ?? '').trim()
    if (input.fullContext && globalEvidence && evidenceText.trim() === globalEvidence) {
      // 已由 fullContextStableParts 放进共享前缀，不重复注入动态段。
    } else if (globalEvidence && evidenceText === globalEvidence) {
      // 块级模式：全局证据表按 ORDER 2.45 排在热规则/块字幕之前，跨块共享前缀。
      parts.push({ kind: 'global-evidence', text: evidenceText, relevance: 0.98 })
    } else {
      // 逐块预检得到的证据表只与本块相关：留在动态层，不污染跨块前缀。
      parts.push({ kind: 'term-evidence', relevance: 0.98, text: evidenceText })
    }
  }
  const rulesText = (chunk.rulesText ?? '').trim()
  if (rulesText && !hasGlobalRules) {
    // 块级模式或未构建全局规则时：权威引擎 select_rules_for_chunk 已按本块筛过，作为参考建议注入。
    parts.push({ kind: 'hot-rules', relevance: 0.95, text: `校准库参考规则（本块相关，仅供参考，可结合上下文取舍）：\n${rulesText}` })
  } else if (chunk.glossary.length && !hasGlobalRules) {
    parts.push({ kind: 'hot-rules', relevance: 0.9, text: `术语参考（仅供参考，可结合上下文取舍）：\n${chunk.glossary.map((g) => `- ${g}`).join('\n')}` })
  }
  if (input.digest) {
    parts.push({ kind: 'digest', text: `剧情记忆 digest（confirmed/unresolved 保真）：\n${JSON.stringify(input.digest)}` })
  }
  const previousChanges = mergePreviousChanges(input, chunk)
  if (previousChanges.length) {
    // 全量展示本块相关条目，作为参考信息，不限制模型继续修改。
    parts.push({
      kind: 'prev-changes',
      text: `【上一轮已保存的改动（仅供参考，可继续修改或回退）】\n${previousChanges
        .map((c) => `- cue ${c.cueIndex}: ${c.text.replace(/\n/g, ' / ')}`)
        .join('\n')}`
    })
  }
  // P0-2：动态块任务/字幕置于稳定共享层之后，避免打断前缀缓存。
  if (input.fullContext) {
    // D1 动态任务段：只保留块级最小信息（块号/编号范围/条数/提交次数），口径说明已在稳定层的总纲里；
    // 动态尾越短，单请求缓存命中率越高（稳定前缀约 14k tokens，动态尾 <150 tokens）。
    const firstIdx = chunk.cues[0]?.cueIndex
    const lastIdx = chunk.cues[chunk.cues.length - 1]?.cueIndex
    const rangeLabel = firstIdx !== undefined && lastIdx !== undefined ? `#${firstIdx}–#${lastIdx}` : chunk.chunkId
    const indexRule =
      firstIdx !== undefined && lastIdx !== undefined
        ? `cueIndex 取上方【全片字幕】行首全局 #N，本块只使用 #${firstIdx}–#${lastIdx}，不是 1..${chunk.cues.length} 的块内序号，也不要写 0。`
        : 'cueIndex 取上方【全片字幕】行首全局 #N，不要写成块内序号或 0。'
    parts.push({
      kind: 'chunk-cues',
      text: `【本块任务】${chunk.chunkId}（全片编号 ${rangeLabel}，${chunk.cues.length} 条，mode=${input.mode}）${attempt}${style ? `风格：${style}。` : ''}${input.feedback.length ? '按末尾反馈修正。' : ''}\n只校准本块；原文见上方【全片字幕】。${indexRule}\n只输出 JSON：{"checked":${chunk.cues.length},"changes":[[cueIndex,"改后的中文行"]]}；无需改动 changes 为空。`
    })
  } else {
    const lines = chunk.cues
      .map((cue) => `[cue ${cue.cueIndex}] ${cue.timing}\n${cue.lines.join('\n')}`)
      .join('\n\n')
    parts.push({
      kind: 'chunk-cues',
      text: `请校准以下字幕块（mode=${input.mode}）。${roundScope}${attempt}${style ? `风格要求：${style}。` : ''}\n${lines}\n\n收集必要证据后，只输出最终 JSON 对象（{"checked":本块 cue 条数,"changes":[[cueIndex,"改后的中文行"]]}）。`
    })
  }
  if (input.feedback.length) {
    parts.push({ kind: 'evidence', relevance: 0.6, text: `上一轮输出提示（仅供参考）：\n${input.feedback.map((f) => `- ${f}`).join('\n')}` })
  }
  return parts
}