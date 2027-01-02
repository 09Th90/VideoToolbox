
/**
 * 字幕发布总结：把 reaction 直播的字幕整理成可直接投稿的物料。
 *
 * 口径（产品规则，不是模型自由发挥）：
 *   - 时间轴 10 段，起点 00:00:00，每段 ≥5 秒，间隔尽量均匀，切点落在内容转折处；
 *   - 分段标题 ≤16 字；
 *   - 10 个标签，与标题不重复；
 *   - 中文标题 ≤80 字，格式【游戏名】…【主播名】，基于主播评价，不出现「XX主播」。
 *
 * 生成走 `calib_mcp_server.py --llm-chat`（与 AI 校准共用设置服务下发的 AI 配置），
 * 本文件只负责「读字幕 → 组提示词 → 解析校验 → 落盘」，不接触密钥。
 */
import fs from 'node:fs'
import path from 'node:path'
import type { LlmChatMessage } from '@vt/shared'
import { completeLlmChat, type CalibLlmOptions } from './calib-llm'
import { parseCues } from './srt'
import type {
  Cue,
  SubtitleSummaryChapterView,
  SubtitleSummaryRunOptions,
  SubtitleSummaryRunResult,
  SubtitleSummaryView
} from '../../shared/contracts/subtitle'

const CHAPTER_COUNT = 10
const MIN_SEGMENT_SEC = 5
const MAX_LABEL_CHARS = 16
const MAX_TITLE_CHARS = 80
/** 喂给模型的字幕正文上限：双语字幕先剥离英文重复行并过滤纯语气词/音效后，2 小时直播全量通常在 3–6 万字，留足 10 万字避免抽样丢失热点与剧情转折。 */
const MAX_TRANSCRIPT_CHARS = 100000
const CJK_RE = /[\u4e00-\u9fff]/
const NOISE_LINE_RE =
  /^(?:\[[^\]]*\]|\([^)]*\)|（[^）]*）|♪+|~+|\.+|…+|um+|uh+|ah+|oh+|hmm+|erm+|okay|ok|yeah|yep|yup|no|nope|nah|yes|wow|lol|haha+|heh+|嗯+|啊+|哦+|呃+|哈+|哎+|嘿+)$/i

/** 发布总结功能的预设提示词；作为模型业务指令原文下发，输出仍由 JSON 契约机械校验。 */
export const SUMMARY_PRESET_PROMPT = [
  '时间轴，10段，00:00:00起点，每段5s以上，每节16字以内，尽可能均匀，按剧情裁切时间轴，可以直接复制粘贴的',
  '为该字幕内容总结提炼10个tag，与标题没有重复，并给出一个贴切的中文标题，基于主播评价总结，不要出现“XX主播”这种说法，参考英文原始标题，高点击率，不超过80字，格式【游戏名】XXXXXXXXXXXXXXX【主播名】'
].join('\n')

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

/** 秒 → HH:MM:SS（章节起点固定三位，便于直接贴到视频简介）。 */
export function clockOf(sec: number): string {
  const total = Math.max(0, Math.floor(sec))
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
}

/** HH:MM:SS / H:MM:SS / MM:SS → 秒；不合法返回 null。 */
function parseClock(text: string): number | null {
  const match = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(String(text ?? '').trim())
  if (!match) return null
  const first = Number(match[1])
  const second = Number(match[2])
  const third = match[3] == null ? null : Number(match[3])
  if (third == null) return first * 60 + second
  return first * 3600 + second * 60 + third
}

function cleanCueText(text: string): string {
  const rawLines = text
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (rawLines.length === 0) return ''
  // 双语字幕优先只保留含中文的行，避免英文重复行挤占上下文并导致后端抽样丢掉热点/剧情。
  const cjkLines = rawLines.filter((line) => CJK_RE.test(line))
  const chosen = cjkLines.length > 0 ? cjkLines : rawLines
  const joined = chosen.join(' / ').trim()
  if (!joined || NOISE_LINE_RE.test(joined)) return ''
  return joined
}

/** 组带时间戳的正文；尽量全量保留，仅在极端超长时按等步长抽样（首尾必留）。 */
export function buildTranscript(cues: Cue[]): {
  text: string
  cueCount: number
  durationSec: number
  keptCount: number
  sampled: boolean
} {
  const lines: string[] = []
  for (const cue of cues) {
    const body = cleanCueText(cue.text)
    if (!body) continue
    lines.push(`[${clockOf(cue.startMs / 1000)}] ${body}`)
  }
  const totalChars = lines.reduce((sum, line) => sum + line.length + 1, 0)
  let picked = lines
  let sampled = false
  if (totalChars > MAX_TRANSCRIPT_CHARS && lines.length > 0) {
    sampled = true
    const stride = Math.ceil(totalChars / MAX_TRANSCRIPT_CHARS)
    picked = lines.filter((_, index) => index % stride === 0)
    const last = lines[lines.length - 1]
    if (picked[picked.length - 1] !== last) picked.push(last)
  }
  const durationSec = cues.length ? cues[cues.length - 1].endMs / 1000 : 0
  return {
    text: picked.join('\n'),
    cueCount: cues.length,
    durationSec,
    keptCount: picked.length,
    sampled
  }
}

export interface SidecarMetadata {
  creator?: string
  title?: string
  sourceFile?: string
}

const CREATOR_KEYS = [
  'channel',
  'uploader',
  'author',
  'creator',
  'artist',
  'channel_name',
  'uploader_name'
] as const
const NESTED_META_KEYS = ['info', 'meta', 'metadata', 'data'] as const
const SUBTITLE_DOT_SUFFIX_RE =
  /\.(?:calib\d*|zh(?:-cn|-tw|-hans|-hant)?|en|ja|ko|bi|bilingual|sub|raw|src|orig|translated|final|clean)$/i
const SUBTITLE_SEP_SUFFIX_RE =
  /[_-](?:双语|中文|英文|中英|校对|一校|二校|字幕|原片|zh|en|bi|bilingual|calib\d*)$/i

function stripSubtitleSuffixes(stem: string): string {
  let current = stem.trim()
  for (let i = 0; i < 6; i += 1) {
    const next = current
      .replace(SUBTITLE_DOT_SUFFIX_RE, '')
      .replace(SUBTITLE_SEP_SUFFIX_RE, '')
      .trim()
    if (!next || next === current) break
    current = next
  }
  return current
}

function cleanMetaText(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || /^https?:\/\//i.test(text)) return ''
  return text
}

function pickCreatorFromRecord(obj: Record<string, unknown>): string {
  for (const key of CREATOR_KEYS) {
    const hit = cleanMetaText(obj[key])
    if (hit) return hit
  }
  const owner = obj.owner
  if (owner && typeof owner === 'object') {
    const name = cleanMetaText((owner as Record<string, unknown>).name)
    if (name) return name
  }
  return ''
}

function pickTitleFromRecord(obj: Record<string, unknown>): string {
  return cleanMetaText(obj.fulltitle) || cleanMetaText(obj.title)
}

/** 自动读取字幕同目录下的 .info.json / .meta.json / info.json / meta.json，提取频道/博主名与原视频标题。 */
export function readSidecarMetadata(sourcePath: string): SidecarMetadata {
  const dir = path.dirname(sourcePath)
  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return {}
  }
  const lowerMap = new Map<string, string>()
  const metaFiles: string[] = []
  for (const entry of entries) {
    const lower = entry.toLowerCase()
    if (!lower.endsWith('.json')) continue
    lowerMap.set(lower, entry)
    if (
      lower.endsWith('.info.json') ||
      lower.endsWith('.meta.json') ||
      lower === 'info.json' ||
      lower === 'meta.json'
    ) {
      metaFiles.push(entry)
    }
  }
  if (metaFiles.length === 0) return {}

  const stem = path.basename(sourcePath).replace(/\.[^.]+$/, '')
  const baseStem = stripSubtitleSuffixes(stem)
  const candidateNames = [
    `${stem}.info.json`,
    `${stem}.meta.json`,
    ...(baseStem && baseStem !== stem ? [`${baseStem}.info.json`, `${baseStem}.meta.json`] : []),
    'info.json',
    'meta.json'
  ]
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const name of candidateNames) {
    const actual = lowerMap.get(name.toLowerCase())
    if (actual && !seen.has(actual)) {
      seen.add(actual)
      ordered.push(actual)
    }
  }
  if (baseStem) {
    const baseLower = baseStem.toLowerCase()
    for (const entry of metaFiles) {
      if (!seen.has(entry) && entry.toLowerCase().startsWith(baseLower)) {
        seen.add(entry)
        ordered.push(entry)
      }
    }
  }
  if (ordered.length === 0 && metaFiles.length === 1) {
    ordered.push(metaFiles[0])
  }

  for (const fileName of ordered) {
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(dir, fileName), 'utf8'))
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const root = parsed as Record<string, unknown>
    let creator = pickCreatorFromRecord(root)
    let title = pickTitleFromRecord(root)
    if (!creator || !title) {
      for (const nestedKey of NESTED_META_KEYS) {
        const nested = root[nestedKey]
        if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue
        const rec = nested as Record<string, unknown>
        if (!creator) creator = pickCreatorFromRecord(rec)
        if (!title) title = pickTitleFromRecord(rec)
      }
    }
    if (creator || title) {
      return {
        ...(creator ? { creator } : {}),
        ...(title ? { title } : {}),
        sourceFile: fileName
      }
    }
  }
  return {}
}

function buildMessages(
  fileName: string,
  transcript: { text: string; cueCount: number; durationSec: number; keptCount: number; sampled: boolean },
  meta: SidecarMetadata = {}
): LlmChatMessage[] {
  const system: LlmChatMessage = {
    role: 'system',
    content:
      '你是字幕发布总结助手。严格按预设提示词完成任务，只输出一个 JSON 对象，不写解释、不写 Markdown 代码块。'
  }

  const titleCreatorRule = meta.creator
    ? `中文标题中的主播名必须原样使用已确认的博主名「${meta.creator}」，不要改动、翻译或臆造其他称呼；格式固定为【游戏名】正文【${meta.creator}】。`
    : '只有在字幕或文件名里明确出现频道名/人名时才在标题末尾加【主播名】，确认不了就直接省略末尾方括号，严禁编造或臆测身份。'

  const rules = [
    '【预设提示词】',
    SUMMARY_PRESET_PROMPT,
    '',
    '【补充约束】',
    titleCreatorRule,
    '参考英文原始标题；正文基于主播评价总结，不得夸大或曲解字幕事实；不要出现“XX主播”“主播说”这类说法。',
    '',
    '【输出格式】',
    '{"title":"…","tags":["…"],"chapters":[{"start":"HH:MM:SS","label":"…"}]}',
    'chapters 必须正好 10 项，第一项 start 为 00:00:00 且严格递增，每项 label ≤16 字；tags 必须正好 10 项且不与标题重复。除这个 JSON 外不要输出任何文字。'
  ].join('\n')

  const samplingNote = transcript.sampled
    ? `已抽样保留 ${transcript.keptCount}/${transcript.cueCount} 条有效字幕，时间戳仍然真实`
    : `已保留全部 ${transcript.keptCount} 条有效字幕（双语已去重英文重复行）`

  const header = [
    `素材：${fileName}`,
    ...(meta.creator ? [`博主/频道：${meta.creator}${meta.sourceFile ? `（来自 ${meta.sourceFile}）` : ''}`] : []),
    ...(meta.title ? [`原视频标题：${meta.title}`] : []),
    `时长：${clockOf(transcript.durationSec)}　字幕条数：${transcript.cueCount}（${samplingNote}）`
  ]

  const user: LlmChatMessage = {
    role: 'user',
    content: [
      ...header,
      '',
      rules,
      '',
      '【字幕正文】（格式：[起点] 内容）',
      transcript.text
    ].join('\n')
  }

  return [system, user]
}

/** 从模型回包里取 JSON：容忍 ```json 围栏与前后解释文字。 */
export function extractJson(raw: string): unknown | null {
  const text = String(raw ?? '').trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  const body = text.slice(start, end + 1)
  try {
    return JSON.parse(body)
  } catch {
    // 偶发尾逗号：只做这一种机械修复，不改写内容。
    try {
      return JSON.parse(body.replace(/,\s*([}\]])/g, '$1'))
    } catch {
      return null
    }
  }
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export interface NormalizedSummary {
  title: string
  tags: string[]
  chapters: SubtitleSummaryChapterView[]
  warnings: string[]
}

/**
 * 机械校验 + 可解释修复：
 *   - 起点排序、首段归零、相邻 <5 秒向后夹紧（幅度只有几秒，不改变切点意图）；
 *   - 标题/标签按规则截断或去重，并逐条记 warning；
 *   - 结构性错误（不是 10 段 / 标题为空 / 切点越过片尾）直接失败，不伪造。
 */
export function normalizeSummary(
  raw: unknown,
  durationSec: number
): { summary?: NormalizedSummary; error?: string } {
  if (!raw || typeof raw !== 'object') return { error: '模型返回的不是 JSON 对象' }
  const obj = raw as Record<string, unknown>
  const warnings: string[] = []

  let title = asString(obj.title)
  if (!title) return { error: '模型没有给出标题' }
  if (title.length > MAX_TITLE_CHARS) {
    title = title.slice(0, MAX_TITLE_CHARS)
    warnings.push(`标题超过 ${MAX_TITLE_CHARS} 字，已截断`)
  }
  if (!title.includes('【')) warnings.push('标题没有按【游戏名】…【主播名】格式输出')

  const rawTags = Array.isArray(obj.tags) ? obj.tags : []
  const seen = new Set<string>()
  const tags: string[] = []
  for (const item of rawTags) {
    const tag = asString(item)
    if (!tag || seen.has(tag)) continue
    if (title.includes(tag)) {
      warnings.push(`标签「${tag}」与标题重复，已剔除`)
      continue
    }
    seen.add(tag)
    tags.push(tag)
    if (tags.length >= 10) break
  }
  if (tags.length !== 10) warnings.push(`标签只有 ${tags.length} 个（要求 10 个）`)

  const rawChapters = Array.isArray(obj.chapters) ? obj.chapters : []
  const parsed: Array<{ sec: number; label: string }> = []
  for (const item of rawChapters) {
    if (!item || typeof item !== 'object') continue
    const chapter = item as Record<string, unknown>
    const start = asString(chapter.start)
    let label = asString(chapter.label)
    const sec = parseClock(start)
    if (sec == null || !label) continue
    if (label.length > MAX_LABEL_CHARS) {
      label = label.slice(0, MAX_LABEL_CHARS)
      warnings.push(`分段「${label}」超过 ${MAX_LABEL_CHARS} 字，已截断`)
    }
    parsed.push({ sec, label })
  }
  if (parsed.length !== CHAPTER_COUNT) {
    return { error: `模型给出了 ${parsed.length} 段（要求正好 ${CHAPTER_COUNT} 段）` }
  }

  parsed.sort((a, b) => a.sec - b.sec)
  for (let index = 0; index < parsed.length; index += 1) {
    if (index === 0) {
      if (parsed[0].sec !== 0) {
        parsed[0].sec = 0
        warnings.push('首段起点不是 00:00:00，已校正')
      }
      continue
    }
    const minStart = parsed[index - 1].sec + MIN_SEGMENT_SEC
    if (parsed[index].sec < minStart) {
      parsed[index].sec = minStart
      warnings.push(`第 ${index + 1} 段起点距上一段不足 ${MIN_SEGMENT_SEC} 秒，已向后夹紧`)
    }
  }
  if (durationSec > 0 && parsed[parsed.length - 1].sec > durationSec - MIN_SEGMENT_SEC) {
    return { error: '最后一段切点太靠近片尾（不足 5 秒），请重试' }
  }

  // 「尽可能均匀」只在明显失衡时提示，不自动改切点——切点由剧情决定，模型和人都不该被秒数绑架。
  if (durationSec > 0) {
    const average = durationSec / CHAPTER_COUNT
    const starts = parsed.map((chapter) => chapter.sec)
    const spans = starts.slice(1).map((start, index) => start - starts[index])
    spans.push(durationSec - starts[starts.length - 1])
    if (spans.some((span) => span > average * 1.6 || span < average * 0.5)) {
      warnings.push('分段间隔偏离平均值较多（总时长/10），请人工复核切点')
    }
  }

  const chapters: SubtitleSummaryChapterView[] = parsed.map((chapter) => ({
    start: clockOf(chapter.sec),
    label: chapter.label
  }))
  return { summary: { title, tags, chapters, warnings } }
}

function renderMarkdown(
  summary: SubtitleSummaryView,
  fileName: string
): string {
  const lines = [
    `# ${summary.title}`,
    '',
    `- 标签：${summary.tags.join(' / ')}`,
    `- 素材：${fileName}`,
    `- 源字幕：${summary.sourcePath}`,
    `- 时长：${clockOf(summary.durationSec)} · 字幕 ${summary.cueCount} 条`,
    `- 生成时间：${summary.generatedAt}`,
    '',
    '## 时间轴',
    '',
    '| # | 起点 | 分段 |',
    '|---|---|---|',
    ...summary.chapters.map(
      (chapter, index) => `| ${index + 1} | ${chapter.start} | ${chapter.label.replace(/\|/g, '｜')} |`
    )
  ]
  if (summary.warnings.length) {
    lines.push('', '## 规则提示', '', ...summary.warnings.map((warning) => `- ${warning}`))
  }
  return lines.join('\n') + '\n'
}

/** 总结落盘位置：与源字幕同目录、同主名，后缀 `.总结.md`。 */
export function summaryPathFor(sourcePath: string): string {
  const dir = path.dirname(sourcePath)
  const base = path.basename(sourcePath).replace(/\.[^.]+$/, '')
  return path.join(dir, `${base}.总结.md`)
}

export async function runSubtitleSummary(
  options: SubtitleSummaryRunOptions,
  llm: CalibLlmOptions
): Promise<SubtitleSummaryRunResult> {
  const sourcePath = String(options.path ?? '').trim()
  if (!sourcePath) return { ok: false, error: '没有字幕文件路径' }
  if (!fs.existsSync(sourcePath)) return { ok: false, error: '字幕文件不存在：' + sourcePath }

  let cues: Cue[]
  try {
    cues = parseCues(sourcePath)
  } catch (error) {
    return { ok: false, error: '字幕解析失败：' + (error as Error).message }
  }
  if (cues.length === 0) return { ok: false, error: '字幕里没有可用的条目：' + sourcePath }

  const fileName = path.basename(sourcePath)
  const transcript = buildTranscript(cues)
  const sidecarMeta = readSidecarMetadata(sourcePath)
  // 总结是结构化整理，不需要长思考链：思考型模型会把 token 全花在 reasoning 上，
  // 出现 finish_reason=length / 正文为空（实测 glm-4.7-flash 22k 字符思考后空回包）。
  const llmOptions = {
    ...llm,
    env: { ...(llm.env ?? process.env), VT_CALIB_LLM_THINKING: '0' }
  }
  let content = ''
  try {
    content = await completeLlmChat(llmOptions, buildMessages(fileName, transcript, sidecarMeta), {
      maxTokens: 16384,
      temperature: 0.2,
      timeoutMs: 180000
    })
  } catch (error) {
    return { ok: false, error: 'AI 生成失败：' + (error as Error).message }
  }

  const raw = extractJson(content)
  if (!raw) {
    return {
      ok: false,
      error: 'AI 返回的内容不是 JSON：' + content.slice(0, 200)
    }
  }
  const normalized = normalizeSummary(raw, transcript.durationSec)
  if (!normalized.summary) return { ok: false, error: normalized.error ?? '总结校验失败' }

  const view: SubtitleSummaryView = {
    title: normalized.summary.title,
    tags: normalized.summary.tags,
    chapters: normalized.summary.chapters,
    sourcePath,
    cueCount: transcript.cueCount,
    durationSec: Math.round(transcript.durationSec),
    path: summaryPathFor(sourcePath),
    generatedAt: new Date().toISOString(),
    warnings: normalized.summary.warnings
  }

  try {
    fs.writeFileSync(view.path, renderMarkdown(view, fileName), 'utf8')
  } catch (error) {
    return { ok: false, error: '总结已生成但落盘失败：' + (error as Error).message }
  }

  return { ok: true, summary: view }
}
