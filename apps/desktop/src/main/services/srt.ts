
import { isUtf8 } from 'node:buffer'
import fs from 'node:fs'
import iconv from 'iconv-lite'
import type {
  Cue,
  CueDto
} from '../../shared/contracts/subtitle'

// 与 Python 端 TEXT_ENCODINGS 对齐
export const TEXT_ENCODINGS = ['utf8', 'gb18030', 'big5', 'shift_jis', 'latin1'] as const

/**
 * 把任意字节流解码成文本（尽量不抛异常）。BOM 优先：utf-32 > utf-16 > utf-8；
 * 无 BOM 依次 utf-8 -> gb18030 -> big5 -> shift_jis -> latin1。
 */
export function decodeAny(data: Buffer | string): string {
  if (typeof data === 'string') return data
  if (data.length === 0) return ''

  // UTF-32 BOM
  if (
    data.length >= 4 &&
    ((data[0] === 0xff && data[1] === 0xfe && data[2] === 0x00 && data[3] === 0x00) ||
      (data[0] === 0x00 && data[1] === 0x00 && data[2] === 0xfe && data[3] === 0xff))
  ) {
    const encoding = data[1] === 0x00 ? 'utf-32be' : 'utf-32le'
    try {
      return iconv.decode(data.subarray(4), encoding)
    } catch {
      /* 继续走后续探测 */
    }
  }

  // UTF-16 BOM
  if (data.length >= 2 && ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff))) {
    const body = data.subarray(2)
    if (data[0] === 0xff) return body.toString('utf16le')
    try {
      return iconv.decode(body, 'utf-16be')
    } catch {
      return body.toString('utf16le')
    }
  }

  // UTF-8 BOM
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return data.toString('utf8', 3)
  }

  // 严格 UTF-8 探测：按**字节**判定整段是否为合法 UTF-8（node:buffer 的 isUtf8）。
  //
  // 不能用「解出来有没有 U+FFFD」当判据：合法字幕正文里本来就可能带 U+FFFD
  // （上游 OCR / 翻译残留的坏字符）。2026-12-06 报障的 4221 条双语 SRT 只含 5 个
  // U+FFFD，就被误判成「不是 UTF-8」，一路回退 gb18030 → big5 → shift_jis → latin1，
  // 最终整份文件按单字节解码，界面上全是 "æ˜¯çš„" / "[éŸ³æ¥½]"。
  if (isUtf8(data)) return data.toString('utf8')

  for (const encoding of ['gb18030', 'big5', 'shift_jis'] as const) {
    try {
      const text = iconv.decode(data, encoding)
      // 解码后替换字符占比必须为零才采信（GB18030 几乎能映射任意字节）
      if (!text.includes('\ufffd')) return text
    } catch {
      /* 尝试下一种编码 */
    }
  }
  try {
    return data.toString('latin1')
  } catch {
    return data.toString('utf8')
  }
}

export function readTextAny(file: string): string {
  return decodeAny(fs.readFileSync(file))
}

export function inspectRaw(file: string): { raw: Buffer; crlf: boolean; bom: boolean } {
  const raw = fs.readFileSync(file)
  return {
    raw,
    crlf: raw.includes(Buffer.from('\r\n', 'binary')),
    bom: raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
  }
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

export function msToTimecode(ms: number): string {
  const value = Math.max(0, Math.round(ms))
  const h = Math.floor(value / 3600000)
  const m = Math.floor((value % 3600000) / 60000)
  const s = Math.floor((value % 60000) / 1000)
  const mmm = value % 1000
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(mmm, 3)}`
}

const TIMECODE_PART_RE =
  /(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,:](\d{1,3}))?/

function parseSingleTimecodeMs(raw: string): { ms: number; tc: string } | null {
  const normalized = String(raw ?? '')
    .trim()
    .replace(/：/g, ':')
    .replace(/，/g, ',')
    .replace(/。/g, '.')
  if (!normalized) return null
  const full = /^(\d+):(\d{1,2}):(\d{1,2})(?:[.,:](\d{1,3}))?$/.exec(normalized)
  if (full) {
    const h = Number(full[1])
    const m = Number(full[2])
    const s = Number(full[3])
    const ms = full[4] ? Number((full[4] + '000').slice(0, 3)) : 0
    const total = h * 3600000 + m * 60000 + s * 1000 + ms
    return { ms: total, tc: msToTimecode(total) }
  }
  const short = /^(\d{1,2}):(\d{1,2})(?:[.,:](\d{1,3}))?$/.exec(normalized)
  if (short) {
    const m = Number(short[1])
    const s = Number(short[2])
    const ms = short[3] ? Number((short[3] + '000').slice(0, 3)) : 0
    const total = m * 60000 + s * 1000 + ms
    return { ms: total, tc: msToTimecode(total) }
  }
  const embedded = TIMECODE_PART_RE.exec(normalized)
  if (!embedded) return null
  const h = Number(embedded[1] ?? 0)
  const m = Number(embedded[2])
  const s = Number(embedded[3])
  const ms = embedded[4] ? Number((embedded[4] + '000').slice(0, 3)) : 0
  const total = h * 3600000 + m * 60000 + s * 1000 + ms
  return { ms: total, tc: msToTimecode(total) }
}

export function timecodeToMs(tc: string): number {
  return parseSingleTimecodeMs(tc)?.ms ?? 0
}

export function fmtClock(sec: number): string {
  const value = Math.max(0, sec || 0)
  const h = Math.floor(value / 3600)
  const m = Math.floor((value % 3600) / 60)
  const s = Math.floor(value % 60)
  return (h ? pad(h) + ':' : '') + pad(m) + ':' + pad(s)
}

/**
 * 解析 SRT / VTT / ASS / SSA / JSON 文本或文件为 cue 列表。
 *
 * 兼容：
 * - `.srt`：标准及常见变体时间轴（支持缺空行/缺序号/全角标点/尾随样式）；
 * - `.vtt`：WebVTT（跳过 `WEBVTT` / `NOTE` / `STYLE` / `REGION` 头，支持省略小时位 `MM:SS.mmm`，剥离内联标签与 YouTube `<c>` 逐词时间戳）；
 * - `.ass` / `.ssa`：解析 `[Events]` 的 `Format:` 与 `Dialogue:` 行，剥离 `{...}` 特效标签、`\N`/`\n` 转换行、`\h` 转空格，并在同时存在 `Default` 与 `Secondary` 样式时按时间键配对成原文/译文；
 * - `.json`：兼容本应用 `to_json` 字典格式（`{ "1": { start_time, end_time, original_subtitle, translated_subtitle } }`）及常见数组/segments 格式。
 *
 * 若传入字符串且不是路径，则按内容特征自动识别格式。
 */
export function parseCues(input: string | Buffer, hintExt?: string): Cue[] {
  let text: string
  let ext = (hintExt || '').trim().toLowerCase()
  if (ext && !ext.startsWith('.')) ext = `.${ext}`

  if (Buffer.isBuffer(input)) {
    text = decodeAny(input)
  } else if (
    !input.includes('\n') &&
    !input.includes('\r') &&
    input.length <= 1024 &&
    fs.existsSync(input)
  ) {
    if (!ext) {
      const m = /(\.[^.\\/]+)$/.exec(input)
      ext = m ? m[1].toLowerCase() : ''
    }
    text = readTextAny(input)
  } else {
    text = input
  }

  const norm = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const detected = ext || detectSubtitleFormat(norm)

  let cues: Cue[]
  switch (detected) {
    case '.vtt':
      cues = parseVttCues(norm)
      break
    case '.ass':
    case '.ssa':
      cues = parseAssCues(norm)
      break
    case '.json':
      cues = parseJsonCues(norm)
      break
    case '.srt':
    default:
      cues = parseSrtCues(norm)
      break
  }

  cues.forEach((cue, index) => {
    cue.no = index + 1
  })
  return cues
}

function detectSubtitleFormat(norm: string): string {
  const head = norm.trimStart()
  if (/^WEBVTT(?:\s|$)/i.test(head)) return '.vtt'
  if (/^\[Script Info\]/i.test(head) || /^Dialogue:/im.test(head)) return '.ass'
  if (head.startsWith('{') || head.startsWith('[')) return '.json'
  return '.srt'
}

function normalizeVttTimecode(raw: string): { tc: string; ms: number } | null {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(raw.trim())
  if (!m) return null
  const h = Number(m[1] ?? 0)
  const min = Number(m[2])
  const sec = Number(m[3])
  const msPart = Number((m[4] + '000').slice(0, 3))
  const ms = h * 3600000 + min * 60000 + sec * 1000 + msPart
  return { tc: msToTimecode(ms), ms }
}

function stripVttTags(text: string): string {
  return text
    .replace(/<\d{1,2}:\d{2}:\d{2}\.\d{1,3}>/g, '')
    .replace(/<\d{1,2}:\d{2}\.\d{1,3}>/g, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim()
}

const SRT_TIMELINE_RE =
  /^\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,:]\d{1,3})?)\s*(?:-->|->|—>|–>)\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,:]\d{1,3})?)(?:\s.*)?$/

function normalizeTimelineLine(line: string): string {
  return line.replace(/：/g, ':').replace(/，/g, ',').replace(/。/g, '.')
}

function parseSrtCues(norm: string): Cue[] {
  const lines = norm.split('\n')
  const cues: Cue[] = []

  let curStart: { ms: number; tc: string } | null = null
  let curEnd: { ms: number; tc: string } | null = null
  let curBody: string[] = []
  let curNo = 0

  const flush = (): void => {
    if (!curStart || !curEnd) return
    while (curBody.length && curBody[curBody.length - 1].trim() === '') curBody.pop()
    while (curBody.length && curBody[0].trim() === '') curBody.shift()
    if (curBody.length === 0) {
      curStart = null
      curEnd = null
      return
    }
    cues.push({
      no: curNo || cues.length + 1,
      startMs: curStart.ms,
      endMs: curEnd.ms,
      start: curStart.tc,
      end: curEnd.tc,
      lines: curBody.slice(),
      text: curBody.join('\n')
    })
    curStart = null
    curEnd = null
    curBody = []
    curNo = 0
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    const match = SRT_TIMELINE_RE.exec(normalizeTimelineLine(raw))
    if (match) {
      const nextStart = parseSingleTimecodeMs(match[1])
      const nextEnd = parseSingleTimecodeMs(match[2])
      if (nextStart && nextEnd) {
        let nextNo = 0
        if (curStart) {
          while (curBody.length && curBody[curBody.length - 1].trim() === '') curBody.pop()
          if (curBody.length && /^\d+$/.test(curBody[curBody.length - 1].trim())) {
            nextNo = parseInt(curBody.pop()!.trim(), 10)
          }
          flush()
        } else if (curBody.length) {
          const prevTrimmed = curBody[curBody.length - 1].trim()
          if (/^\d+$/.test(prevTrimmed)) {
            nextNo = parseInt(prevTrimmed, 10)
          }
          curBody = []
        }
        curStart = nextStart
        curEnd = nextEnd
        curNo = nextNo
        continue
      }
    }

    if (curStart) {
      if (raw.trim() === '') {
        flush()
      } else {
        curBody.push(raw)
      }
    } else if (raw.trim() !== '') {
      curBody.push(raw)
    } else {
      curBody = []
    }
  }

  flush()
  return cues
}

function parseVttCues(norm: string): Cue[] {
  const blocks = norm.split(/\n{2,}/)
  const cues: Cue[] = []
  let headerDone = false

  for (const block of blocks) {
    const trimmed = block.trim()
    if (!trimmed) continue
    if (!headerDone) {
      if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/i.test(trimmed)) continue
      headerDone = true
    } else if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(trimmed)) {
      continue
    }

    const lines = trimmed.split('\n')
    let tsIndex = -1
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].includes('-->')) {
        tsIndex = i
        break
      }
    }
    if (tsIndex < 0) continue

    const tsLine = lines[tsIndex].trim()
    const match = /^((?:\d+:)?\d{1,2}:\d{1,2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}[.,]\d{1,3})/.exec(
      tsLine
    )
    if (!match) continue

    const startInfo = normalizeVttTimecode(match[1])
    const endInfo = normalizeVttTimecode(match[2])
    if (!startInfo || !endInfo) continue

    const rawBody = lines.slice(tsIndex + 1).join('\n')
    const cleaned = stripVttTags(rawBody)
    if (!cleaned) continue

    const bodyLines = cleaned.split('\n').map((line) => line.trim()).filter(Boolean)
    if (!bodyLines.length) continue

    const prev = cues[cues.length - 1]
    if (
      prev &&
      /<c>/i.test(rawBody) &&
      bodyLines.length >= 2 &&
      prev.text.endsWith(bodyLines[0])
    ) {
      const deduped = bodyLines.slice(1)
      if (!deduped.length) continue
      cues.push({
        no: cues.length + 1,
        startMs: startInfo.ms,
        endMs: endInfo.ms,
        start: startInfo.tc,
        end: endInfo.tc,
        lines: deduped,
        text: deduped.join('\n')
      })
      continue
    }

    cues.push({
      no: cues.length + 1,
      startMs: startInfo.ms,
      endMs: endInfo.ms,
      start: startInfo.tc,
      end: endInfo.tc,
      lines: bodyLines,
      text: bodyLines.join('\n')
    })
  }

  return cues
}

function parseAssTimeToMs(raw: string): number {
  const m = /(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(raw.trim())
  if (!m) return 0
  const hours = Number(m[1])
  const minutes = Number(m[2])
  const seconds = Number(m[3])
  const frac = m[4]
  const ms = frac.length === 2 ? Number(frac) * 10 : Number((frac + '000').slice(0, 3))
  return hours * 3600000 + minutes * 60000 + seconds * 1000 + ms
}

function cleanAssText(raw: string): string {
  return raw
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .trim()
}

function parseAssCues(norm: string): Cue[] {
  const lines = norm.split('\n')
  let inEvents = false
  let fields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text']
  let seenDefault = false
  let seenSecondary = false

  const rawRows: Array<{
    startMs: number
    endMs: number
    style: string
    text: string
  }> = []

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^\[.+\]$/.test(line)) {
      inEvents = /^\[Events\]$/i.test(line)
      continue
    }
    if (inEvents && /^Format:/i.test(line)) {
      const parsed = line
        .slice('Format:'.length)
        .split(',')
        .map((item) => item.trim().toLowerCase())
      if (parsed.length >= 4 && parsed.includes('start') && parsed.includes('end') && parsed.includes('text')) {
        fields = parsed
      }
      continue
    }
    if (!/^Dialogue:/i.test(line)) continue

    const payload = line.slice('Dialogue:'.length).trimStart()
    const parts = payload.split(',')
    if (parts.length < fields.length) continue

    const textIdx = fields.indexOf('text')
    const startIdx = fields.indexOf('start')
    const endIdx = fields.indexOf('end')
    const styleIdx = fields.indexOf('style')
    if (startIdx < 0 || endIdx < 0 || textIdx < 0) continue

    const startMs = parseAssTimeToMs(parts[startIdx] || '')
    const endMs = parseAssTimeToMs(parts[endIdx] || '')
    const style = styleIdx >= 0 ? (parts[styleIdx] || '').trim() : ''
    const textRaw =
      textIdx === fields.length - 1 ? parts.slice(textIdx).join(',') : parts[textIdx] || ''
    const text = cleanAssText(textRaw)
    if (!text) continue

    const lowerStyle = style.toLowerCase()
    if (lowerStyle === 'default') seenDefault = true
    if (lowerStyle === 'secondary') seenSecondary = true
    rawRows.push({ startMs, endMs, style, text })
  }

  // 与 Python ASRData.from_ass 保持一致：同时存在 Default 与 Secondary 样式时按时间键配对
  if (seenDefault && seenSecondary) {
    const cues: Cue[] = []
    const pending = new Map<string, Cue>()

    for (const row of rawRows) {
      const key = `${row.startMs}-${row.endMs}`
      const existing = pending.get(key)
      const isDefault = row.style.toLowerCase() === 'default'
      if (existing) {
        if (isDefault) {
          existing.text = row.text
          existing.lines = row.text.split('\n')
        } else {
          existing.translated = row.text
        }
        cues.push(existing)
        pending.delete(key)
      } else {
        const cue: Cue = {
          no: 0,
          startMs: row.startMs,
          endMs: row.endMs,
          start: msToTimecode(row.startMs),
          end: msToTimecode(row.endMs),
          lines: isDefault ? row.text.split('\n') : [],
          text: isDefault ? row.text : '',
          translated: isDefault ? undefined : row.text
        }
        pending.set(key, cue)
      }
    }

    for (const leftover of pending.values()) {
      if (!leftover.text && leftover.translated) {
        leftover.text = leftover.translated
        leftover.lines = leftover.text.split('\n')
        leftover.translated = undefined
      }
      cues.push(leftover)
    }

    cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
    return cues
  }

  return rawRows.map((row, index) => ({
    no: index + 1,
    startMs: row.startMs,
    endMs: row.endMs,
    start: msToTimecode(row.startMs),
    end: msToTimecode(row.endMs),
    lines: row.text.split('\n'),
    text: row.text
  }))
}

function toMsField(value: unknown, assumeSeconds = false): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const scaled = assumeSeconds ? value * 1000 : value
    return Math.max(0, Math.round(scaled))
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return 0
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed)
      return Math.max(0, Math.round(assumeSeconds ? num * 1000 : num))
    }
    return timecodeToMs(trimmed)
  }
  return 0
}

function detectJsonSecondsMode(items: readonly unknown[]): boolean {
  let numericCount = 0
  let hasFloat = false
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (
      item.start_time !== undefined ||
      item.end_time !== undefined ||
      item.startMs !== undefined ||
      item.endMs !== undefined ||
      item.start_ms !== undefined ||
      item.end_ms !== undefined
    ) {
      return false
    }
    for (const candidate of [item.start, item.end, item.from, item.to]) {
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        numericCount += 1
        if (!Number.isInteger(candidate)) hasFloat = true
      }
    }
  }
  return numericCount > 0 && hasFloat
}

function parseJsonEntry(raw: unknown, genericInSeconds: boolean): Cue | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>

  let startMs = 0
  let endMs = 0
  if (item.start_time !== undefined || item.startMs !== undefined || item.start_ms !== undefined) {
    startMs = toMsField(item.start_time ?? item.startMs ?? item.start_ms ?? 0, false)
  } else if (item.start_sec !== undefined || item.startSec !== undefined) {
    startMs = toMsField(item.start_sec ?? item.startSec ?? 0, true)
  } else if (Array.isArray(item.timestamp) && item.timestamp.length >= 1) {
    startMs = toMsField(item.timestamp[0], true)
  } else {
    startMs = toMsField(item.start ?? item.from ?? 0, genericInSeconds)
  }

  if (item.end_time !== undefined || item.endMs !== undefined || item.end_ms !== undefined) {
    endMs = toMsField(item.end_time ?? item.endMs ?? item.end_ms ?? 0, false)
  } else if (item.end_sec !== undefined || item.endSec !== undefined) {
    endMs = toMsField(item.end_sec ?? item.endSec ?? 0, true)
  } else if (Array.isArray(item.timestamp) && item.timestamp.length >= 2) {
    endMs = toMsField(item.timestamp[1], true)
  } else {
    endMs = toMsField(item.end ?? item.to ?? 0, genericInSeconds)
  }

  const textRaw =
    item.original_subtitle ?? item.text ?? item.source ?? item.content ?? item.original ?? ''
  const text = String(textRaw ?? '')
  const translatedRaw = item.translated_subtitle ?? item.translated ?? item.translation ?? ''
  const translated = String(translatedRaw ?? '').trim()

  if (!text.trim() && !translated) return null
  return {
    no: 0,
    startMs,
    endMs,
    start: msToTimecode(startMs),
    end: msToTimecode(endMs),
    lines: text.split('\n'),
    text,
    translated: translated || undefined
  }
}

function parseConcatenatedOrJsonl(norm: string): unknown[] | null {
  const nonEmptyLines = norm
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  if (nonEmptyLines.length > 1) {
    const lineItems: unknown[] = []
    let allLinesValid = true
    for (const line of nonEmptyLines) {
      try {
        lineItems.push(JSON.parse(line))
      } catch {
        allLinesValid = false
        break
      }
    }
    if (allLinesValid) return lineItems
  }

  // 兼容多行拼接 JSON 对象/数组（如 {...}\n{...}）
  const streamItems: unknown[] = []
  const len = norm.length
  let pos = 0
  while (pos < len) {
    while (pos < len && /\s/.test(norm[pos])) pos += 1
    if (pos >= len) break
    const opener = norm[pos]
    if (opener !== '{' && opener !== '[') return null
    const closer = opener === '{' ? '}' : ']'
    let depth = 0
    let inString = false
    let escaped = false
    let end = -1
    for (let i = pos; i < len; i += 1) {
      const ch = norm[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') inString = true
      else if (ch === opener) depth += 1
      else if (ch === closer) {
        depth -= 1
        if (depth === 0) {
          end = i + 1
          break
        }
      }
    }
    if (end < 0) return null
    try {
      streamItems.push(JSON.parse(norm.slice(pos, end)))
    } catch {
      return null
    }
    pos = end
  }
  return streamItems.length > 0 ? streamItems : null
}

function extractYoutubeLiveChatRuns(runs: unknown): string {
  if (!Array.isArray(runs)) return ''
  const parts: string[] = []
  for (const run of runs) {
    if (!run || typeof run !== 'object') continue
    const r = run as Record<string, unknown>
    if (typeof r.text === 'string') {
      parts.push(r.text)
    } else if (r.emoji && typeof r.emoji === 'object') {
      const emoji = r.emoji as Record<string, unknown>
      const shortcuts = Array.isArray(emoji.shortcuts) ? emoji.shortcuts : []
      if (emoji.isCustomEmoji && typeof shortcuts[0] === 'string') {
        parts.push(shortcuts[0])
      } else if (typeof emoji.emojiId === 'string') {
        parts.push(emoji.emojiId)
      } else if (typeof shortcuts[0] === 'string') {
        parts.push(shortcuts[0])
      }
    }
  }
  return parts.join('')
}

function parseYoutubeLiveChatEntry(raw: unknown): Cue[] {
  if (!raw || typeof raw !== 'object') return []
  const rcia = (raw as Record<string, unknown>).replayChatItemAction
  if (!rcia || typeof rcia !== 'object') return []
  const actionObj = rcia as Record<string, unknown>
  const offsetNum = Number(actionObj.videoOffsetTimeMsec ?? 0)
  const startMs = Number.isFinite(offsetNum) ? Math.max(0, Math.round(offsetNum)) : 0
  const endMs = startMs + 3000
  const actions = Array.isArray(actionObj.actions) ? actionObj.actions : []
  const cues: Cue[] = []

  for (const act of actions) {
    if (!act || typeof act !== 'object') continue
    const addItem = (act as Record<string, unknown>).addChatItemAction
    if (!addItem || typeof addItem !== 'object') continue
    const item = (addItem as Record<string, unknown>).item
    if (!item || typeof item !== 'object') continue
    const itemObj = item as Record<string, unknown>
    const rendererRaw =
      itemObj.liveChatTextMessageRenderer ?? itemObj.liveChatPaidMessageRenderer
    if (!rendererRaw || typeof rendererRaw !== 'object') continue
    const renderer = rendererRaw as Record<string, unknown>
    const msg = renderer.message && typeof renderer.message === 'object'
      ? (renderer.message as Record<string, unknown>)
      : {}
    let text = extractYoutubeLiveChatRuns(msg.runs).trim()
    const amountObj = renderer.purchaseAmountText && typeof renderer.purchaseAmountText === 'object'
      ? (renderer.purchaseAmountText as Record<string, unknown>)
      : null
    const amount = typeof amountObj?.simpleText === 'string' ? amountObj.simpleText.trim() : ''
    if (amount) {
      text = text ? `[${amount}] ${text}` : `[${amount}]`
    }
    if (!text) continue
    cues.push({
      no: 0,
      startMs,
      endMs,
      start: msToTimecode(startMs),
      end: msToTimecode(endMs),
      lines: text.split('\n'),
      text
    })
  }
  return cues
}

function parseJsonCues(norm: string): Cue[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(norm)
  } catch (error) {
    const fallback = parseConcatenatedOrJsonl(norm)
    if (!fallback) {
      throw new Error('JSON 字幕格式错误：' + (error instanceof Error ? error.message : String(error)))
    }
    parsed = fallback
  }

  let items: unknown[] = []
  if (Array.isArray(parsed)) {
    items = parsed
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.segments)) {
      items = obj.segments
    } else if (Array.isArray(obj.cues)) {
      items = obj.cues
    } else if (obj.replayChatItemAction) {
      items = [obj]
    } else {
      const keys = Object.keys(obj).sort((a, b) => {
        const na = Number(a)
        const nb = Number(b)
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
        return a.localeCompare(b)
      })
      items = keys.map((key) => obj[key])
    }
  }

  const genericInSeconds = detectJsonSecondsMode(items)
  const cues: Cue[] = []
  for (const item of items) {
    if (item && typeof item === 'object' && 'replayChatItemAction' in (item as Record<string, unknown>)) {
      cues.push(...parseYoutubeLiveChatEntry(item))
      continue
    }
    const cue = parseJsonEntry(item, genericInSeconds)
    if (cue) cues.push(cue)
  }
  return cues
}

/** cue 列表序列化为 SRT 字符串（默认 CRLF，符合常见播放器习惯）。 */
export function serializeCues(
  cues: Array<Cue | CueDto>,
  opts: { eol?: string; mode?: 'source' | 'translated' | 'bilingual' } = {}
): string {
  const eol = opts.eol || '\r\n'
  const out: string[] = []
  cues.forEach((cue, index) => {
    const start = cue.start || msToTimecode('startMs' in cue ? cue.startMs : 0)
    const end = cue.end || msToTimecode('endMs' in cue ? cue.endMs : 0)
    const text = cue.text
    const translated = 'translated' in cue ? cue.translated : undefined
    let body: string
    if (opts.mode === 'bilingual' && translated) {
      body = text + eol + translated
    } else if (opts.mode === 'source') {
      body = text
    } else {
      body = translated != null && translated !== '' ? translated : text
    }
    out.push(`${index + 1}${eol}${start} --> ${end}${eol}${body}`)
  })
  return out.join(eol + eol) + eol
}

/** 从 ASR segments（秒）构造 cue 列表。 */
export function cuesFromSegments(
  segments: Array<{ start?: number; end?: number; startMs?: number; endMs?: number; text?: string }>
): Cue[] {
  return segments
    .map((segment, index) => {
      const startSec = typeof segment.start === 'number' ? segment.start : (segment.startMs || 0) / 1000
      const endSec = typeof segment.end === 'number' ? segment.end : (segment.endMs || 0) / 1000
      const startMs = Math.round(startSec * 1000)
      const endMs = Math.round(endSec * 1000)
      const text = String(segment.text || '').trim()
      return {
        no: index + 1,
        startMs,
        endMs,
        start: msToTimecode(startMs),
        end: msToTimecode(endMs),
        lines: text.split('\n'),
        text
      }
    })
    .filter((cue) => cue.text)
}
