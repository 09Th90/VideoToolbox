// @version 4.22.5

/**
 * 字幕导出 TS 侧「实际值」：用与 oracle 相同的三段字幕，跑四种排布 × 五种格式。
 *
 * 语义（与 oracle 对齐）：
 * - 文本统一 LF 归一后比对；
 * - json 解析成对象比对（避免缩进差异误报，但结构与值必须逐键相同）；
 * - vtt 记录失败类型与报文，验证与 Python 同样「不支持」。
 */
import {
  ASS_DEFAULT_STYLE,
  SUBTITLE_LAYOUTS,
  SUBTITLE_SAVE_FORMATS,
  serializeSubtitle
} from '../../apps/desktop/src/shared/subtitle-export'
import type { CueDto } from '../../apps/desktop/src/shared/types'

const SEGMENTS = [
  { start: 0, end: 1500, text: 'Hello world', translated: '你好，世界' },
  { start: 2000, end: 4200, text: 'Second line\nwith break', translated: '第二行\n带换行' },
  { start: 5000, end: 6000, text: 'Original only', translated: '' }
]

function srtTime(ms: number): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`
}

const CUES: CueDto[] = SEGMENTS.map((segment, index) => ({
  no: index + 1,
  start: srtTime(segment.start),
  end: srtTime(segment.end),
  text: segment.text,
  translated: segment.translated
}))

const norm = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

const cases: Record<string, Record<string, unknown>> = {}
for (const layout of SUBTITLE_LAYOUTS) {
  const entry: Record<string, unknown> = {}
  entry.srt = norm(serializeSubtitle(CUES, { format: 'srt', layout }))
  entry.txt = norm(serializeSubtitle(CUES, { format: 'txt', layout }))
  entry.ass = norm(serializeSubtitle(CUES, { format: 'ass', layout }))
  entry.json = JSON.parse(serializeSubtitle(CUES, { format: 'json', layout }))
  try {
    serializeSubtitle(CUES, { format: 'vtt', layout })
    entry.vtt = { ok: true }
  } catch (error) {
    const reason = /Unsupported file extension/.test((error as Error).message)
      ? 'unsupported-extension'
      : (error as Error).name
    entry.vtt = { ok: false, reason }
  }
  cases[layout] = entry
}

const payload = {
  layouts: [...SUBTITLE_LAYOUTS],
  formats: [...SUBTITLE_SAVE_FORMATS],
  cases,
  probe: {
    segment_count: SEGMENTS.length,
    ass_default_style_lines: ASS_DEFAULT_STYLE.split('\n').length
  }
}

process.stdout.write(JSON.stringify(payload, null, 1))
