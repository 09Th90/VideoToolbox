// @version 4.22.5

import { isUtf8 } from 'node:buffer'
import fs from 'node:fs'
import iconv from 'iconv-lite'
import type { Cue, CueDto } from '../../shared/types'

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

export function timecodeToMs(tc: string): number {
  const m = /(\d+):(\d+):(\d+)[.,](\d+)/.exec(String(tc ?? '').trim())
  if (!m) return 0
  return (
    Number(m[1]) * 3600000 +
    Number(m[2]) * 60000 +
    Number(m[3]) * 1000 +
    Number((m[4] + '000').slice(0, 3))
  )
}

export function fmtClock(sec: number): string {
  const value = Math.max(0, sec || 0)
  const h = Math.floor(value / 3600)
  const m = Math.floor((value % 3600) / 60)
  const s = Math.floor(value % 60)
  return (h ? pad(h) + ':' : '') + pad(m) + ':' + pad(s)
}

/**
 * 解析 SRT 文本或文件为 cue 列表。
 * 若传入字符串但不是字幕正文，则按文件路径读取（兼容旧调用）。
 */
export function parseCues(input: string | Buffer): Cue[] {
  let text: string
  if (Buffer.isBuffer(input)) {
    text = decodeAny(input)
  } else if (/\r?\n-->|^\s*\d+\s*$/m.test(input)) {
    text = input
  } else if (fs.existsSync(input)) {
    text = readTextAny(input)
  } else {
    text = input
  }

  const norm = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const blocks = norm.split(/\n{2,}/)
  const cues: Cue[] = []

  blocks.forEach((block) => {
    const lines = block.split('\n')
    while (lines.length && lines[0].trim() === '') lines.shift()
    if (!lines.length) return

    let index = 0
    let no = 0
    if (/^\d+$/.test(lines[0].trim())) {
      no = parseInt(lines[0].trim(), 10)
      index = 1
    }
    const timeline = lines[index] || ''
    const match = /(.*?)\s*-->\s*(.*?)\s*$/.exec(timeline)
    if (!match) return

    const start = match[1].trim()
    const end = match[2].trim()
    const body = lines.slice(index + 1)
    cues.push({
      no: no || cues.length + 1,
      startMs: timecodeToMs(start),
      endMs: timecodeToMs(end),
      start,
      end,
      lines: body,
      text: body.join('\n')
    })
  })

  cues.forEach((cue, index) => {
    cue.no = index + 1
  })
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
