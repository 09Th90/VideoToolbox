
import {
  isReferenceLine,
  type CalibCue,
  type CalibProposer,
  type ProposeInput,
  type ProposedChange
} from './proposer.js'

export interface LlmChatMessage {
  role: 'system' | 'user'
  content: string
}

export interface LlmCompleteRequest {
  messages: LlmChatMessage[]
  signal?: AbortSignal
}

/** 由宿主注入的真实模型调用；proposer 本身不绑定供应商、不读密钥。 */
export type LlmComplete = (request: LlmCompleteRequest) => Promise<string>

export interface LlmProposerOptions {
  complete: LlmComplete
  /** rewrite：允许理顺机翻；term：只做名词级术语替换。 */
  style?: 'rewrite' | 'term'
  /** JSON 无法解析时的总尝试次数（含首次）。 */
  maxAttempts?: number
}

export class LlmProposerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LlmProposerError'
  }
}

const SYSTEM_REWRITE = `你是字幕精校器，按人工精校标准修正机翻/ASR 字幕里的错译、漏译、专名错误和语病。
严格遵守：
1) 专名与术语以官方中文版本（官网 / 官方 wiki / 官方公告 / 官方中文文本）为唯一依据；官方没有中文译名的保留原样，不音译、不臆造；社区资料只能作低置信参考；
1.1) 台词内容没有官方中译时，以英文参考行为准重译；不得把模型记忆里的说法冒充官方；
2) 逐句对齐英文行核查：专名与官方译名不一致、英文有而中文缺失的漏译、错译、机翻硬伤；先定死名词再改句子；
2.1) 漏译必须补，不得以「不确定」为由跳过；专名查不到官方依据则保留原样，不得猜译；
2.2) 提示里有【校准库热规则】时，那是已确认的官方校准，命中必须替换，不得以「不确定」为由跳过；
3) 只改中文行；英文参考行是只读的，必须逐字保留，禁止翻译、改写或删除；
4) 每条 cue 的输出 text 必须包含该条的全部行，行数与行序和原文完全一致；EN(只读) 行必须原样复制到同一行号；
5) 保留 [方括号标记]、行首 >> 说话人标记、数字、标点和时间轴语义；不得改动时间轴，也不得改校准脚本；
6) 同一专名在本块内保持一致，缩写与全称不混用；按上下文优化中文语序、指代、断句与口语感，但不新增原文没有的信息，不合并、不拆分 cue，不改变 cue 顺序；
7) 只输出严格 JSON 数组，每个元素包含整数 "cueIndex" 和字符串 "text"；cueIndex 必须照抄本块该条行首的 #N（全片全局编号，不是块内序号），text 为该 cue 完整文本；
8) 不需要改的 cue 不要输出；全部无需改动时输出 []。不要输出解释、Markdown 代码围栏或任何前后缀。
9) 输出前逐条自检，不允许整块返回 [] 了事：专名是否与官方/片名一致、英文说了而中文漏掉的有没有补、中文是否读得通；发现问题就必须改。
10) 不得丢字减信息：只能等义改写，不能把「卡尔的」改成「卡尔」、不能把整句压成一个词；改写后中文信息量必须不少于原文。`

const SYSTEM_TERM = `你是字幕术语校准器，以官方中文版本为依据做名词级校准与漏校排查。
严格遵守：
1) 名词只允许替换成官方译名；没有官方依据就不要动，宁缺勿错；
1.1) 提示里有【校准库热规则】时，命中即必须替换（已确认的官方校准），不得跳过；
2) 逐条核查专名（角色、技能、地名、组织、活动名）是否与官方一致，并检查是否有整句漏译；
3) 英文参考行只读，必须逐字保留；
4) 每条 cue 的输出 text 必须包含该条的全部行，行数与行序和原文完全一致；EN(只读) 行必须原样复制到同一行号；
5) 保留 [方括号标记]、行首 >> 说话人标记、数字与标点；时间轴、序号、空行一律不动，也不改校准脚本；
6) 同一专名在本块内统一；只输出严格 JSON 数组，每个元素包含整数 "cueIndex" 和字符串 "text"；cueIndex 必须照抄本块该条行首的 #N（全片全局编号，不是块内序号）；
7) 不需要改的 cue 不要输出；全部无需改动时输出 []。不要输出解释或代码围栏。
8) 输出前逐条自检：专名逐个对照官方/片名，英文有而中文漏的补上；有问题就必须改，不允许整块返回 []。`

/**
 * 二校（R2）追加约束：输入是一校产物，任务是查残留而不是重做一校。
 * 一校系统提示词仍然生效（硬契约、只改中文行、JSON 协议），这里只加口径差。
 */
const SECOND_PASS_RULES = `

【本轮是二校（R2：一校稿 → 二校稿）——全片逐句二次校准】
1) 输入是一校产物，不是原始机翻源：禁止重做一校，禁止为了「更好听」重写一校已正确的句子；上一轮已确认改动不得回退。
2) 对当前块每一条 cue 逐句核查，顺序固定：专名官方写法 → 英文参考行是否漏译 → 中文语义是否偏离 → 上下文/指代/断句 → 标记与格式。
3) 官方中文依据优先级：提示里的【官方中文（只读，逐句依据）】>【专名证据表】/校准库已确认 > 官方页面逐字写法 > 未查证（保留原文，禁止猜译）。漏译不需要专名依据，必须补。
4) 允许最终输出 []，但必须是「逐句核查后确认无需改」；不得整块跳过、不得用 [] 逃避核查，也不允许为了凑改动而改写。
5) 只改文字：时间轴、序号、空行、英文只读行、[标记]、>> 说话人标记、行数与行序一律不动；不合并、不拆分 cue。
6) 同一专名在本块统一；块间差异由轮末一致性与审计兜底。`

function cueTable(cues: readonly CalibCue[]): string {
  return cues
    .map((cue) => {
      const rows = cue.lines.map((line, index) => {
        const role = isReferenceLine(line) ? 'EN(只读)' : 'ZH'
        return `${role}[${index + 1}]: ${line}`
      })
      return `#${cue.cueIndex} ${cue.timing}\n${rows.join('\n')}`
    })
    .join('\n\n')
}

function previousTable(input: ProposeInput): string {
  const byCue = new Map<number, string>()
  for (const change of input.previousChanges) byCue.set(change.cueIndex, change.text)
  for (const change of input.chunk.prevChanges ?? []) {
    if (!byCue.has(change.cueIndex)) byCue.set(change.cueIndex, change.text)
  }
  // 全量展示本块相关的一校已确认改动，避免模型看不到被硬保护的 cue 后反复改写。
  const rows = [...byCue.entries()]
    .sort(([left], [right]) => left - right)
    .map(([cueIndex, text]) => `#${cueIndex} ${text}`)
  if (!rows.length) return ''
  return `\n\n【已确认改动（只读硬约束，禁止改写/回退）】\n${rows.join('\n')}`
}

export function buildLlmProposePrompt(input: ProposeInput, style: 'rewrite' | 'term'): LlmChatMessage[] {
  const calibRound = Math.max(1, Math.floor(input.calibRound ?? 1))
  const secondPass = calibRound >= 2
  const system = (style === 'term' ? SYSTEM_TERM : SYSTEM_REWRITE) + (secondPass ? SECOND_PASS_RULES : '')
  const feedback = input.feedback.length
    ? `\n\n【上一次提交被校验拒绝，必须整改】\n${input.feedback.map((item) => `- ${item}`).join('\n')}`
    : ''
  const glossary = (input.chunk.glossary ?? []).filter((item) => item.trim())
  const rulesText = (input.chunk.rulesText ?? '').trim()
  const glossaryBlock = rulesText
    ? `\n\n【校准库命中规则（本块已筛好，必须逐条应用，命中即替换，不得跳过）】\n${rulesText}`
    : glossary.length
      ? `\n\n【校准库热规则（必须逐条应用，命中即替换，不得跳过）】\n${glossary.map((item) => `- ${item}`).join('\n')}`
      : ''
  const sourceName = (input.sourceName ?? '').trim()
  const titleBlock = sourceName
    ? `\n【片名线索（来自源字幕文件名，专名拼写以此为准）】\n${sourceName.replace(/\.(en|zh|srt|ass|vtt)$/gi, '').replace(/\.[a-z]{2}\.[a-z]{2}$/i, '')}`
    : ''
  const officialBlock = input.official?.length
    ? `\n\n【官方中文（只读，逐句依据；有它时以它为准）】\n${input.official
        .slice(0, 80)
        .map((item) => `#${item.cueIndex} ${item.text.replace(/\n/g, ' / ')}`)
        .join('\n')}`
    : ''
  const roundLabel = secondPass ? `二校（R2，起点：${input.resumeFrom ?? '一校产物'}）` : '一校（R1，源字幕 → 一校稿）'
  const attemptBlock = input.round > 0 ? `\n【块内校验尝试】第 ${input.round + 1} 次` : ''
  const user = `【片源模式】${input.mode}
【本轮】第 ${calibRound} 轮 · ${roundLabel}${attemptBlock}${titleBlock}${glossaryBlock}${officialBlock}

【本块字幕】
${cueTable(input.chunk.cues)}${previousTable(input)}${feedback}

请输出需要修改的 cue JSON 数组，每个元素包含 "cueIndex" 和 "text"；cueIndex 必须照抄【本块字幕】该条行首的 #N（全局编号，不是块内序号），text 必须是该 cue 的完整文本（含英文参考行原样）。`

  return [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ]
}

/** 从模型回复中截取第一个顶层 JSON 数组；容忍代码围栏和前后说明。 */
export function extractJsonArray(raw: string): unknown[] {
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) throw new LlmProposerError('模型返回空内容')

  let candidate = text
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fence) candidate = fence[1].trim()

  const start = candidate.indexOf('[')
  if (start < 0) throw new LlmProposerError(`模型回复不是 JSON 数组：${text.slice(0, 160)}`)

  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < candidate.length; index += 1) {
    const char = candidate[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '[') depth += 1
    if (char === ']') {
      depth -= 1
      if (depth === 0) {
        const slice = candidate.slice(start, index + 1)
        try {
          const parsed: unknown = JSON.parse(slice)
          if (!Array.isArray(parsed)) throw new LlmProposerError('模型回复的 JSON 不是数组')
          return parsed
        } catch (error) {
          if (error instanceof LlmProposerError) throw error
          throw new LlmProposerError(`模型返回的 JSON 无法解析：${(error as Error).message}`)
        }
      }
    }
  }
  throw new LlmProposerError('模型返回的 JSON 数组未闭合（可能被截断）')
}

function numberField(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
  return undefined
}

function textField(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value.join('\n')
  }
  return undefined
}

function stripRolePrefix(line: string): string {
  return line.replace(
    /^\s*(?:EN(?:\(只读\))?|ZH|中文|英文|English|Chinese)\s*(?:\[\d+\])?\s*[:：]\s*/i,
    ''
  )
}

export function preserveEnglishLines(source: readonly string[], proposed: readonly string[]): string {
  const cleaned = proposed.map(stripRolePrefix)
  if (source.length === cleaned.length) {
    return source
      .map((line, index) => (isReferenceLine(line) ? line : cleaned[index]))
      .join('\n')
  }
  // 模型常把「英文/韩文参考行 + 中文行」只回成中文行：按非参考行位置回填，参考行原样归位。
  // 只有中文行数量完全对得上才重建；否则保持原样交给 MCP 硬拒（不猜结构）。
  const chineseIndexes = source
    .map((line, index) => (isReferenceLine(line) ? -1 : index))
    .filter((index) => index >= 0)
  if (cleaned.length === chineseIndexes.length) {
    const rebuilt = [...source]
    chineseIndexes.forEach((sourceIndex, index) => {
      rebuilt[sourceIndex] = cleaned[index]
    })
    return rebuilt.join('\n')
  }
  return cleaned.join('\n')
}

/**
 * 保留源行开头的 `>>` 说话人标记。
 *
 * 模型重写中文行时经常把 `>> 我们希望他们来` 变成 `我们希望他们来`，权威引擎
 * 会以「丢失行首 >> 说话人标记」硬拒；连续拒绝会导致整块被降级跳过。
 * 只在源/提案行数一致时按行回填，避免猜错结构。
 */
export function preserveSpeakerPrefix(source: readonly string[], proposed: readonly string[]): string {
  if (source.length !== proposed.length) return proposed.join('\n')
  return source
    .map((line, index) => {
      const match = line.match(/^(\s*>>\s*)/)
      const current = proposed[index]
      if (!match) {
        // P2-1：源行无说话人标记时，剥离模型/ASR 幻觉出的连续 3+ 个 `>` 脏前缀（如 `>>>>>>欢迎`）。
        return current.replace(/^\s*>{3,}\s*/, '')
      }
      if (/^\s*>>(?:\s|$)/.test(current)) return current
      // 源行有 `>>` 但提案输出了 `>>>>` / `>>>>>>` 脏前缀：折叠为源行原本的 `>>` 标记。
      const stripped = current.replace(/^\s*>+\s*/, '')
      return match[1] + stripped
    })
    .join('\n')
}

/**
 * 保留源行里的 `[...]` 标记（含不间断空格 `\u00a0`，如 YouTube 自动字幕的 `[ __ ]`）。
 *
 * 模型经常把 `[ __ ]` 归一化成普通空格 `[ __ ]` 或漏改内部空白，导致引擎校验
 * 连续拒绝 5 轮并跳过整块（实测 job-1797858651354-2 chunk-035/042/056/086）。
 * 按去空白规范形匹配并还原为源行原样字节；只在源/提案行数一致时按行处理。
 */
export function preserveBracketMarkers(source: readonly string[], proposed: readonly string[]): string {
  if (source.length !== proposed.length) return proposed.join('\n')
  return source
    .map((line, index) => {
      const markers = line.match(/\[[^\[\]\r\n]+\]/g)
      if (!markers?.length) return proposed[index]
      let current = proposed[index]
      for (const marker of markers) {
        if (current.includes(marker)) continue
        const normMarker = marker.replace(/\s+/g, '')
        const candidateMatch = (current.match(/\[[^\[\]\r\n]+\]/g) ?? []).find(
          (cand) => cand.replace(/\s+/g, '') === normMarker
        )
        if (candidateMatch) {
          current = current.replace(candidateMatch, marker)
        }
      }
      return current
    })
    .join('\n')
}

/** 英文行硬保护 + 说话人前缀保护 + 方括号标记（含 NBSP）保护的统一入口。 */
export function normalizeCueText(source: readonly string[], proposedText: string): string {
  const englishProtected = preserveEnglishLines(source, proposedText.split('\n'))
  const speakerProtected = preserveSpeakerPrefix(source, englishProtected.split('\n'))
  return preserveBracketMarkers(source, speakerProtected.split('\n'))
}

export interface NormalizeCueDiagnostics {
  /** 模型把块内局部序号 1..N 当 cueIndex 时，换算回全片全局 #N 的记录。 */
  remappedLocalIndexes: Array<{ from: number; to: number }>
}

/** 把模型输出的 JSON 数组归一化为 ProposedChange[]；英文参考行代码侧硬保护。 */
export function normalizeProposedChanges(
  input: ProposeInput,
  parsed: unknown[],
  diagnostics?: NormalizeCueDiagnostics
): ProposedChange[] {
  const byCue = new Map(input.chunk.cues.map((cue) => [cue.cueIndex, cue]))
  const firstCueIndex = input.chunk.cues[0]?.cueIndex
  const canRemapLocalOrdinal = Number.isInteger(firstCueIndex) && Number(firstCueIndex) >= 1
  const changes = new Map<number, ProposedChange>()
  const outOfBlock: number[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new LlmProposerError('模型返回的数组元素不是对象')
    }
    const record = item as Record<string, unknown>
    const cueIndex = numberField(record.cueIndex ?? record.num ?? record.index)
    const text = textField(record.text ?? record.new_zh ?? record.newText)
    if (cueIndex === undefined) throw new LlmProposerError('模型返回的改动缺少 cueIndex')
    if (text === undefined) throw new LlmProposerError(`cue ${cueIndex} 的改动缺少 text`)
    let cue = byCue.get(cueIndex)
    let resolvedCueIndex = cueIndex
    if (!cue && canRemapLocalOrdinal && cueIndex >= 1 && cueIndex <= input.chunk.cues.length) {
      // 全量投喂时模型偶发把块内第几条（1..N）当成 cueIndex；块顺序确定，
      // 可无损换算回该条在全片字幕里的 #N（如 #300–#399 块里的 12 → #311）。
      const localCue = input.chunk.cues[cueIndex - 1]
      if (localCue && byCue.has(localCue.cueIndex)) {
        cue = localCue
        resolvedCueIndex = localCue.cueIndex
        diagnostics?.remappedLocalIndexes.push({ from: cueIndex, to: resolvedCueIndex })
      }
    }
    if (!cue) {
      outOfBlock.push(cueIndex)
      continue
    }
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    if (!normalized.trim()) throw new LlmProposerError(`cue ${resolvedCueIndex} 的 text 为空`)
    // 英文参考行由代码侧硬保护：即使模型误译/误删，也按行号回填原文；
    // 同时保留 `>>` 说话人前缀，避免 cue 271 一类块被引擎连续硬拒后跳过。
    const merged = normalizeCueText(cue.lines, normalized)
    if (merged === cue.lines.join('\n')) continue
    changes.set(resolvedCueIndex, { cueIndex: resolvedCueIndex, text: merged })
  }
  // 绝不静默丢弃：局部序号已在上方换算；仍越界的编号说明协议错乱，整块硬失败，
  // 避免「混合全局/局部编号时悄悄漏改」被当成成功提交。
  if (outOfBlock.length) {
    const first = input.chunk.cues[0]?.cueIndex
    const last = input.chunk.cues[input.chunk.cues.length - 1]?.cueIndex
    const range = first !== undefined && last !== undefined ? `本块 #${first}–#${last}，共 ${input.chunk.cues.length} 条` : `共 ${input.chunk.cues.length} 条`
    throw new LlmProposerError(
      `模型返回了不属于本块的 cue ${outOfBlock[0]}（${range}；越界 ${outOfBlock.length} 项，既非本块全局编号也非 1..${input.chunk.cues.length} 的块内序号）`
    )
  }
  return [...changes.values()]
}

/**
 * 从模型回复里提取第一个平衡的 JSON 值（对象或数组）；容忍代码围栏与前后说明。
 * 紧凑 Diff 协议的根是 `{"checked":n,"changes":[...]}` 对象，旧协议是裸数组，两条都吃。
 */
export function extractJsonPayload(raw: string): unknown {
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) throw new LlmProposerError('模型返回空内容')

  let candidate = text
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fence) candidate = fence[1].trim()

  const objStart = candidate.indexOf('{')
  const arrStart = candidate.indexOf('[')
  let start = -1
  if (objStart >= 0 && arrStart >= 0) start = Math.min(objStart, arrStart)
  else start = Math.max(objStart, arrStart)
  if (start < 0) throw new LlmProposerError(`模型回复不是合法 JSON：${text.slice(0, 160)}`)

  const open = candidate[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < candidate.length; index += 1) {
    const char = candidate[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) {
        const slice = candidate.slice(start, index + 1)
        try {
          const parsed: unknown = JSON.parse(slice)
          if (!parsed || typeof parsed !== 'object') throw new LlmProposerError('模型回复的 JSON 不是对象或数组')
          return parsed
        } catch (error) {
          if (error instanceof LlmProposerError) throw error
          throw new LlmProposerError(`模型返回的 JSON 无法解析：${(error as Error).message}`)
        }
      }
    }
  }
  throw new LlmProposerError('模型返回的 JSON 未闭合（可能被截断）')
}

export interface PatchPayloadResult {
  changes: ProposedChange[]
  /** 模型自报的核查条数（用于观测省略偏置，缺失不报错）。 */
  checked?: number
  /** 局部序号自动换算记录；为空表示模型直接使用了全局 #N。 */
  remappedLocalIndexes?: Array<{ from: number; to: number }>
}

/**
 * 极简 Diff 协议的本地无损拼装入口：
 * - 兼容 `{"checked":n,"changes":[[cueIndex,"改后的中文行"],…]}`、裸数组、旧 `[{cueIndex,text}]`；
 * - 二元组只带中文行，这里转成 `{cueIndex,text}` 后复用 normalizeProposedChanges：
 *   英文参考行 / `>>` 说话人标记 / `[...]` 标记由代码按原行号回填，行数行序不变。
 */
export function normalizePatchPayload(input: ProposeInput, raw: string): PatchPayloadResult {
  return normalizePatchItems(input, extractJsonPayload(raw))
}

export function normalizePatchItems(input: ProposeInput, payload: unknown): PatchPayloadResult {
  let items: unknown[]
  let checked: number | undefined
  if (Array.isArray(payload)) {
    items = payload
  } else if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    checked = numberField(record.checked)
    const rawChanges = record.changes ?? record.patches ?? record.items
    if (rawChanges === undefined) throw new LlmProposerError('模型返回的 JSON 缺少 changes 字段')
    if (!Array.isArray(rawChanges)) throw new LlmProposerError('模型返回的 changes 必须是数组')
    items = rawChanges
  } else {
    throw new LlmProposerError('模型返回的 JSON 不是对象或数组')
  }

  const mapped: Array<{ cueIndex: number; text: string }> = []
  for (const item of items) {
    if (Array.isArray(item)) {
      const cueIndex = numberField(item[0])
      const text = typeof item[1] === 'string' ? item[1] : undefined
      if (cueIndex === undefined || text === undefined) {
        throw new LlmProposerError('模型返回的改动二元组必须是 [cueIndex, "中文行"]')
      }
      mapped.push({ cueIndex, text })
    } else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const cueIndex = numberField(record.cueIndex ?? record.num ?? record.index)
      const text = textField(record.text ?? record.new_zh ?? record.zh ?? record.newText)
      if (cueIndex === undefined) throw new LlmProposerError('模型返回的改动缺少 cueIndex')
      if (text === undefined) throw new LlmProposerError(`cue ${cueIndex} 的改动缺少 text`)
      mapped.push({ cueIndex, text })
    } else {
      throw new LlmProposerError('模型返回的数组元素不是对象或二元组')
    }
  }
  const diagnostics: NormalizeCueDiagnostics = { remappedLocalIndexes: [] }
  const changes = mapped.length ? normalizeProposedChanges(input, mapped, diagnostics) : []
  return {
    changes,
    ...(checked !== undefined ? { checked } : {}),
    ...(diagnostics.remappedLocalIndexes.length ? { remappedLocalIndexes: diagnostics.remappedLocalIndexes } : {})
  }
}

export class LlmProposer implements CalibProposer {
  private readonly style: 'rewrite' | 'term'
  private readonly maxAttempts: number

  constructor(private readonly options: LlmProposerOptions) {
    this.style = options.style ?? 'rewrite'
    this.maxAttempts = Math.max(1, Math.min(3, options.maxAttempts ?? 2))
  }

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    const messages = buildLlmProposePrompt(input, this.style)
    let lastError: Error | undefined

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      let raw = ''
      try {
        raw = await this.options.complete({ messages, signal: input.signal })
        const parsed = extractJsonArray(raw)
        return normalizeProposedChanges(input, parsed)
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        if (attempt < this.maxAttempts) {
          messages.push({ role: 'user', content: `上一次回复无法采用：${lastError.message}\n请只重新输出合法 JSON 数组，不要解释。` })
        }
      }
    }

    throw lastError ?? new LlmProposerError('模型没有返回可用结果')
  }
}
