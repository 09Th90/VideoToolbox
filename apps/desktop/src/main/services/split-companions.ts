/**
 * 视频切片附带文件同步切分（字幕 / 弹幕）。
 *
 * 视频按时间点或时长拆成多段时，同目录下与源视频同名的附带文件也按同一份段表切分：
 * - 字幕：`.srt`（双语 / 单语不限，文本行原样保留）；
 * - 弹幕：序号式弹幕 JSON（`{"1": {start_time, end_time, original_subtitle,
 *   translated_subtitle, …}, …}`，毫秒，如 `_弹幕.live_chat.zh.json`）与标准化弹幕
 *   JSONL（每行 `{t_ms, t, …}`）。
 *
 * 每段的切法与手工裁剪一致：删掉段窗口（半开区间 `[start, end)`）之外的内容，
 * 时间轴整体前移到段首 00:00:00，序号从 1 重新连续编号；跨段边界的条目保留并把
 * 起止点截到段边界（贴边裁剪）。编码（UTF-8 / 带 BOM / UTF-16LE·BE）、换行符
 * （CRLF / LF）、缩进与末尾换行全部沿用源文件，文本内容一字不改。
 *
 * 只做标准库 + fs 的纯逻辑与落盘，不触碰 ffmpeg。
 */
import fs from 'node:fs'
import path from 'node:path'
import { TextDecoder } from 'node:util'

import { uniquePath } from './split-core'
import type { SplitCompanionDto } from '../../shared/contracts/media'

/* ------------------------------------------------------------------ *
 * 类型与常量
 * ------------------------------------------------------------------ */

export type CompanionKind = 'subtitle' | 'danmaku'
export type CompanionFormat = 'srt' | 'danmaku-json' | 'danmaku-jsonl'
type BomKind = 'utf8' | 'utf16le' | 'utf16be' | null

export interface CompanionNote {
  level: 'dim' | 'warn'
  text: string
}

export interface SrtCue {
  startMs: number
  endMs: number
  /** 文本行（原文，不改）。 */
  lines: string[]
  /** 时间轴行尾随的定位/样式后缀（原样保留，常见为空串）。 */
  suffix: string
  /** 毫秒分隔符（原文件用 `,` 或 `.`，写回时沿用）。 */
  msSep: ',' | '.'
}

export interface SrtDocument {
  cues: SrtCue[]
  eol: '\n' | '\r\n'
  /** 文件末尾连续换行个数（原样保留，常见为 1）。 */
  trailingNewlines: number
}

export interface DanmakuJsonEntry {
  value: Record<string, unknown>
}

export interface DanmakuJsonDocument {
  entries: DanmakuJsonEntry[]
  eol: '\n' | '\r\n'
  /** 源文件缩进串（如两个空格）。 */
  indent: string
  trailingNewline: boolean
}

export interface DanmakuJsonlDocument {
  rows: Array<Record<string, unknown>>
  eol: '\n' | '\r\n'
  trailingNewline: boolean
}

interface CompanionBase {
  path: string
  name: string
  /** 去掉视频主名后的余下文件名，如 `_en.zh_calibrated.srt`。 */
  remainder: string
  bom: BomKind
}

export type LoadedCompanionSource =
  | (CompanionBase & { kind: 'subtitle'; format: 'srt'; doc: SrtDocument })
  | (CompanionBase & { kind: 'danmaku'; format: 'danmaku-json'; doc: DanmakuJsonDocument })
  | (CompanionBase & { kind: 'danmaku'; format: 'danmaku-jsonl'; doc: DanmakuJsonlDocument })

export interface LoadedCompanions {
  sources: LoadedCompanionSource[]
  notes: CompanionNote[]
}

export interface SliceWindowResult {
  text: string
  kept: number
  dropped: number
  clamped: number
}

export interface SegmentSliceRequest {
  /** 视频段序号（对应 SplitOutputDto.index）。 */
  index: number
  startSec: number
  endSec: number
  /** 该段视频产出文件名去掉扩展名（附带文件以它为前缀命名）。 */
  partBase: string
  outDir: string
}

export interface SegmentSliceOutcome {
  files: SplitCompanionDto[]
  notes: CompanionNote[]
}

/** 附带文件解析 / 格式不合法（用户可见中文原因）。 */
export class CompanionFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CompanionFormatError'
  }
}

const SUPPORTED_EXTS = new Set(['.srt', '.json', '.jsonl', '.ndjson'])
const UNSUPPORTED_EXTS = new Set(['.ass', '.ssa', '.vtt', '.lrc', '.smi'])

/* ------------------------------------------------------------------ *
 * 编码：UTF-8（可带 BOM）/ UTF-16LE / UTF-16BE
 * ------------------------------------------------------------------ */

function decodeUtf8Strict(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    throw new CompanionFormatError('不是有效的 UTF-8 / UTF-16 文本')
  }
}

function decodeUtf16Be(buf: Buffer): string {
  const swapped = Buffer.allocUnsafe(buf.length - (buf.length % 2))
  for (let i = 0; i + 1 < buf.length; i += 2) {
    swapped[i] = buf[i + 1]
    swapped[i + 1] = buf[i]
  }
  return swapped.toString('utf16le')
}

function encodeUtf16Be(text: string): Buffer {
  const le = Buffer.from(text, 'utf16le')
  const be = Buffer.allocUnsafe(le.length)
  for (let i = 0; i + 1 < le.length; i += 2) {
    be[i] = le[i + 1]
    be[i + 1] = le[i]
  }
  return be
}

function decodeText(buf: Buffer): { text: string; bom: BomKind } {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: decodeUtf8Strict(buf.subarray(3)), bom: 'utf8' }
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: buf.subarray(2).toString('utf16le'), bom: 'utf16le' }
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = buf.subarray(2)
    if (body.length % 2 !== 0) throw new CompanionFormatError('UTF-16BE 文本长度异常')
    return { text: decodeUtf16Be(body), bom: 'utf16be' }
  }
  return { text: decodeUtf8Strict(buf), bom: null }
}

function encodeText(text: string, bom: BomKind): Buffer {
  if (bom === 'utf16le') {
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
  }
  if (bom === 'utf16be') {
    return Buffer.concat([Buffer.from([0xfe, 0xff]), encodeUtf16Be(text)])
  }
  const body = Buffer.from(text, 'utf8')
  return bom === 'utf8' ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body
}

/* ------------------------------------------------------------------ *
 * SRT
 * ------------------------------------------------------------------ */

const SRT_TIMING_RE =
  /^(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})(.*)$/

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0')
}

function fmtSrt(ms: number, msSep: ',' | '.' = ','): string {
  const value = Math.max(0, Math.round(ms))
  const h = Math.floor(value / 3600000)
  const m = Math.floor((value % 3600000) / 60000)
  const s = Math.floor((value % 60000) / 1000)
  const x = value % 1000
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${msSep}${pad(x, 3)}`
}

function timingToMs(h: string, m: string, s: string, frac: string): number {
  return (
    parseInt(h, 10) * 3600000 +
    parseInt(m, 10) * 60000 +
    parseInt(s, 10) * 1000 +
    parseInt(frac.padEnd(3, '0'), 10)
  )
}

/** 解析 SRT 文档（容忍 CRLF / LF / CR、`.``,` 毫秒分隔与时间轴后缀）。 */
export function parseSrtDocument(text: string): SrtDocument {
  const raw = text.replace(/^\uFEFF/, '')
  const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n'
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const trailingMatch = /\n*$/.exec(normalized)
  const trailingNewlines = trailingMatch ? trailingMatch[0].length : 0
  const lines = normalized.split('\n')
  const cues: SrtCue[] = []
  let i = 0
  while (i < lines.length) {
    while (i < lines.length && lines[i].trim() === '') i += 1
    if (i >= lines.length) break
    const block: string[] = []
    while (i < lines.length && lines[i].trim() !== '') {
      block.push(lines[i])
      i += 1
    }
    const order = cues.length + 1
    if (block.length < 3 || !/^\s*\d+\s*$/.test(block[0])) {
      throw new CompanionFormatError(`SRT 结构无法解析（第 ${order} 条）`)
    }
    const match = SRT_TIMING_RE.exec(block[1].trimEnd())
    if (!match) {
      throw new CompanionFormatError(`SRT 第 ${order} 条时间轴无法解析`)
    }
    const startMs = timingToMs(match[1], match[2], match[3], match[4])
    const endMs = timingToMs(match[5], match[6], match[7], match[8])
    if (endMs < startMs) {
      throw new CompanionFormatError(`SRT 第 ${order} 条时间轴倒置`)
    }
    cues.push({
      startMs,
      endMs,
      lines: block.slice(2),
      suffix: match[9],
      msSep: /\d\.\d/.test(block[1]) ? '.' : ','
    })
  }
  if (cues.length === 0) {
    throw new CompanionFormatError('SRT 内容为空')
  }
  return { cues, eol, trailingNewlines }
}

/** 按窗口 [startMs, endMs) 裁剪 SRT 文档：删段外、跨边界条目贴边截断、序号重排。 */
export function sliceSrtDocument(doc: SrtDocument, startMs: number, endMs: number): SliceWindowResult {
  const parts: string[] = []
  let kept = 0
  let dropped = 0
  let clamped = 0
  for (const cue of doc.cues) {
    if (cue.endMs <= startMs || cue.startMs >= endMs) {
      dropped += 1
      continue
    }
    const newStart = Math.max(cue.startMs, startMs) - startMs
    const newEnd = Math.min(cue.endMs, endMs) - startMs
    if (newEnd <= newStart) {
      dropped += 1
      continue
    }
    if (cue.startMs < startMs || cue.endMs > endMs) clamped += 1
    kept += 1
    parts.push([String(kept), `${fmtSrt(newStart, cue.msSep)} --> ${fmtSrt(newEnd, cue.msSep)}${cue.suffix}`, ...cue.lines].join('\n'))
  }
  if (kept === 0) return { text: '', kept: 0, dropped, clamped: 0 }
  const base = parts.join('\n\n')
  const withEol = doc.eol === '\r\n' ? base.replace(/\n/g, '\r\n') : base
  return {
    text: withEol + doc.eol.repeat(doc.trailingNewlines),
    kept,
    dropped,
    clamped
  }
}

/** SRT 文本一步裁剪（解析 + 裁剪 + 还原换行）。 */
export function sliceSrtText(text: string, startMs: number, endMs: number): SliceWindowResult {
  return sliceSrtDocument(parseSrtDocument(text), startMs, endMs)
}

/* ------------------------------------------------------------------ *
 * 弹幕：序号式 JSON（{序号: {start_time, end_time, …}}，毫秒）
 * ------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 解析序号式弹幕 JSON；格式不符时抛 CompanionFormatError（如原始直播聊天记录）。 */
export function parseDanmakuJsonDocument(text: string): DanmakuJsonDocument {
  const raw = text.replace(/^\uFEFF/, '')
  const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n'
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new CompanionFormatError('不是序号式弹幕 JSON（需要 {序号: {start_time, end_time, …}} 毫秒格式）')
  }
  if (!isPlainObject(parsed)) {
    throw new CompanionFormatError('不是序号式弹幕 JSON（顶层应为 {序号: {…}} 对象）')
  }
  const keys = Object.keys(parsed)
  if (keys.length === 0) {
    throw new CompanionFormatError('序号式弹幕 JSON 内容为空')
  }
  const entries: DanmakuJsonEntry[] = []
  for (const key of keys) {
    const value = parsed[key]
    if (!isPlainObject(value)) {
      throw new CompanionFormatError('不是序号式弹幕 JSON（条目应为对象）')
    }
    if (!isFiniteNumber(value.start_time) || value.start_time < 0) {
      throw new CompanionFormatError('不是序号式弹幕 JSON（条目缺少毫秒级 start_time）')
    }
    if (value.end_time !== undefined && !isFiniteNumber(value.end_time)) {
      throw new CompanionFormatError('序号式弹幕 JSON 的 end_time 不是数字')
    }
    entries.push({ value })
  }
  const indentMatch = /\r?\n([ \t]+)"/.exec(raw)
  const indent = indentMatch ? indentMatch[1] : '  '
  const trailingNewline = /\r?\n$/.test(raw)
  return { entries, eol, indent, trailingNewline }
}

/** 按窗口 [startMs, endMs) 裁剪序号式弹幕 JSON：删段外、贴边截断、序号从 1 重排。 */
export function sliceDanmakuJsonDocument(
  doc: DanmakuJsonDocument,
  startMs: number,
  endMs: number
): SliceWindowResult {
  const out: Record<string, Record<string, unknown>> = {}
  let kept = 0
  let dropped = 0
  let clamped = 0
  for (const { value } of doc.entries) {
    const start = value.start_time as number
    const rawEnd = isFiniteNumber(value.end_time) ? value.end_time : start
    const end = Math.max(start, rawEnd)
    const pointLike = end === start
    // 时间点条目（无时长或零时长）：起点落在窗口内才算本段；
    // 有持续时间的条目：与窗口有实际交集才保留。
    const hit = pointLike ? start >= startMs && start < endMs : end > startMs && start < endMs
    if (!hit) {
      dropped += 1
      continue
    }
    const newStart = Math.max(start, startMs) - startMs
    const newEnd = Math.max(newStart, Math.min(end, endMs) - startMs)
    if (!pointLike && newEnd <= newStart) {
      dropped += 1
      continue
    }
    if (start < startMs || end > endMs) clamped += 1
    kept += 1
    out[String(kept)] = { ...value, start_time: newStart, end_time: newEnd }
  }
  if (kept === 0) return { text: '', kept: 0, dropped, clamped: 0 }
  const body = JSON.stringify(out, null, doc.indent)
  const rendered = doc.eol === '\r\n' ? body.replace(/\n/g, '\r\n') : body
  return {
    text: rendered + (doc.trailingNewline ? doc.eol : ''),
    kept,
    dropped,
    clamped
  }
}

/** 序号式弹幕 JSON 文本一步裁剪。 */
export function sliceDanmakuJsonText(text: string, startMs: number, endMs: number): SliceWindowResult {
  return sliceDanmakuJsonDocument(parseDanmakuJsonDocument(text), startMs, endMs)
}

/* ------------------------------------------------------------------ *
 * 弹幕：标准化 JSONL（每行 {t_ms, t, …}）
 * ------------------------------------------------------------------ */

/** 与引擎 `normalize_chat.hhmmss` 同口径：毫秒 → HH:MM:SS.mmm。 */
export function hhmmss(ms: number): string {
  let value = Math.trunc(ms)
  const x = ((value % 1000) + 1000) % 1000
  value = (value - x) / 1000
  const s = ((value % 60) + 60) % 60
  value = (value - s) / 60
  const m = ((value % 60) + 60) % 60
  const h = (value - m) / 60
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(x, 3)}`
}

/** 解析标准化弹幕 JSONL（每行一个带 t_ms 的 JSON 对象）。 */
export function parseDanmakuJsonlDocument(text: string): DanmakuJsonlDocument {
  const raw = text.replace(/^\uFEFF/, '')
  const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = /\r?\n$/.test(raw)
  const rows: Array<Record<string, unknown>> = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let obj: unknown
    try {
      obj = JSON.parse(trimmed)
    } catch {
      throw new CompanionFormatError('不是标准化弹幕 JSONL（每行应为带 t_ms 的 JSON 对象）')
    }
    if (!isPlainObject(obj) || !isFiniteNumber(obj.t_ms)) {
      throw new CompanionFormatError('不是标准化弹幕 JSONL（行缺少数字 t_ms）')
    }
    rows.push(obj)
  }
  if (rows.length === 0) {
    throw new CompanionFormatError('标准化弹幕 JSONL 内容为空')
  }
  return { rows, eol, trailingNewline }
}

/** 按窗口 [startMs, endMs) 裁剪标准化弹幕 JSONL：删段外、t_ms 前移并重算 t。 */
export function sliceDanmakuJsonlDocument(
  doc: DanmakuJsonlDocument,
  startMs: number,
  endMs: number
): SliceWindowResult {
  const outLines: string[] = []
  let kept = 0
  let dropped = 0
  for (const row of doc.rows) {
    const t = row.t_ms as number
    if (t < startMs || t >= endMs) {
      dropped += 1
      continue
    }
    const newT = t - startMs
    const next: Record<string, unknown> = { ...row, t_ms: newT }
    if (typeof row.t === 'string') next.t = hhmmss(newT)
    outLines.push(JSON.stringify(next))
    kept += 1
  }
  if (kept === 0) return { text: '', kept: 0, dropped, clamped: 0 }
  return {
    text: outLines.join(doc.eol) + (doc.trailingNewline ? doc.eol : ''),
    kept,
    dropped,
    clamped: 0
  }
}

/** 标准化弹幕 JSONL 文本一步裁剪。 */
export function sliceDanmakuJsonlText(text: string, startMs: number, endMs: number): SliceWindowResult {
  return sliceDanmakuJsonlDocument(parseDanmakuJsonlDocument(text), startMs, endMs)
}

/* ------------------------------------------------------------------ *
 * 发现同目录同名附带文件
 * ------------------------------------------------------------------ */

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 本工具已经产出的分段文件（再次切片时不得把它们当成源附带文件）。 */
function generatedPartPattern(stem: string): RegExp {
  return new RegExp(`^${escapeRegExp(stem)}_part\\d{2,}_\\d{2,}-\\d{2}-\\d{2}-\\d{2}-\\d{2}-\\d{2}`)
}

/** 列出候选附带文件名（已按文件名排序，排除已生成分段）。 */
export function listCompanionCandidates(src: string): string[] {
  const dir = path.dirname(src)
  const stem = path.basename(src, path.extname(src))
  const generated = generatedPartPattern(stem)
  let names: fs.Dirent[]
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of names) {
    if (!entry.isFile()) continue
    const name = entry.name
    if (!name.startsWith(stem) || name.length <= stem.length) continue
    const ext = path.extname(name).toLowerCase()
    if (!SUPPORTED_EXTS.has(ext) && !UNSUPPORTED_EXTS.has(ext)) continue
    if (generated.test(name)) continue
    out.push(name)
  }
  out.sort()
  return out
}

function buildSource(
  src: string,
  filePath: string
): { source: LoadedCompanionSource | null; note: CompanionNote | null } {
  const dir = path.dirname(src)
  const stem = path.basename(src, path.extname(src))
  const name = path.basename(filePath)
  const remainder = name.slice(stem.length)
  const ext = path.extname(name).toLowerCase()
  if (UNSUPPORTED_EXTS.has(ext)) {
    return {
      source: null,
      note: { level: 'dim', text: `[附带] 跳过 ${name}：暂不支持该格式（仅支持 .srt 字幕与弹幕 JSON / JSONL）` }
    }
  }
  let decoded: { text: string; bom: BomKind }
  try {
    decoded = decodeText(fs.readFileSync(filePath))
  } catch (error) {
    return {
      source: null,
      note: { level: 'dim', text: `[附带] 跳过 ${name}：${(error as Error).message}` }
    }
  }
  try {
    if (ext === '.srt') {
      const doc = parseSrtDocument(decoded.text)
      return {
        source: { path: filePath, name, remainder, bom: decoded.bom, kind: 'subtitle', format: 'srt', doc },
        note: null
      }
    }
    if (ext === '.json') {
      const doc = parseDanmakuJsonDocument(decoded.text)
      return {
        source: { path: filePath, name, remainder, bom: decoded.bom, kind: 'danmaku', format: 'danmaku-json', doc },
        note: null
      }
    }
    const doc = parseDanmakuJsonlDocument(decoded.text)
    return {
      source: { path: filePath, name, remainder, bom: decoded.bom, kind: 'danmaku', format: 'danmaku-jsonl', doc },
      note: null
    }
  } catch (error) {
    if (error instanceof CompanionFormatError) {
      return { source: null, note: { level: 'dim', text: `[附带] 跳过 ${name}：${error.message}` } }
    }
    return { source: null, note: { level: 'dim', text: `[附带] 跳过 ${name}：${(error as Error).message}` } }
  }
}

/** 读取并校验同目录同名附带文件；不支持的格式写入 notes（dim）。 */
export function loadCompanionSources(src: string): LoadedCompanions {
  const abs = path.resolve(src)
  const dir = path.dirname(abs)
  const sources: LoadedCompanionSource[] = []
  const notes: CompanionNote[] = []
  for (const name of listCompanionCandidates(abs)) {
    const { source, note } = buildSource(abs, path.join(dir, name))
    if (note) notes.push(note)
    if (source) sources.push(source)
  }
  return { sources, notes }
}

/** 按段窗口切分单个附带源（纯内存，不落盘）。 */
export function sliceSourceForWindow(
  source: LoadedCompanionSource,
  startMs: number,
  endMs: number
): SliceWindowResult {
  if (source.format === 'srt') return sliceSrtDocument(source.doc, startMs, endMs)
  if (source.format === 'danmaku-json') return sliceDanmakuJsonDocument(source.doc, startMs, endMs)
  return sliceDanmakuJsonlDocument(source.doc, startMs, endMs)
}

/**
 * 为一段已产出的视频切分全部附带文件并写入 outDir。
 * 输出名 = 视频段文件名（去扩展名）+ 原附带文件名去掉视频主名后的余部，
 * 例如 `ep_part02_01-27-30-08-32-08_en.zh_calibrated.srt`。
 */
export function sliceCompanionsForSegment(
  sources: LoadedCompanionSource[],
  request: SegmentSliceRequest
): SegmentSliceOutcome {
  const files: SplitCompanionDto[] = []
  const notes: CompanionNote[] = []
  const startMs = Math.round(request.startSec * 1000)
  const endMs = Math.round(request.endSec * 1000)
  if (endMs <= startMs) return { files, notes }
  for (const source of sources) {
    try {
      const window = sliceSourceForWindow(source, startMs, endMs)
      if (window.kept === 0) {
        notes.push({
          level: 'dim',
          text: `[附带] 第 ${request.index} 段：${source.name} 无内容落入本段，未产出`
        })
        continue
      }
      const target = uniquePath(
        path.join(request.outDir, `${request.partBase}${source.remainder}`),
        (candidate) => fs.existsSync(candidate)
      )
      const buffer = encodeText(window.text, source.bom)
      fs.writeFileSync(target, buffer)
      files.push({
        index: request.index,
        kind: source.kind,
        source: source.path,
        path: target,
        kept: window.kept,
        dropped: window.dropped,
        clamped: window.clamped,
        size: buffer.length
      })
    } catch (error) {
      notes.push({
        level: 'warn',
        text: `[附带] 第 ${request.index} 段：${source.name} 切分失败：${(error as Error).message}`
      })
    }
  }
  return { files, notes }
}
