
/**
 * 字幕导出（保存▾）与排布（译文在上▾）。
 *
 * 口径逐项照 Python 源仓，不做「更好」的改动：
 * - 格式集与顺序 = `vt_engine/entities.py` `OutputSubtitleFormatEnum`（srt/ass/vtt/json/txt）；
 * - 排布集与顺序：冻结自旧 Qt `vt_engine_ui/subtitle_interface.py:232`（源码已归档到 `archive/qt-ui-v4.26.1`）
 *   （译文在上 / 原文在上 / 仅译文 / 仅原文）；
 * - 文本拼装 = `engine_asr_data.ASRData._layout_text`；
 * - ASS 头与样式 = `ASRData._ASS_DEFAULT_STYLE` + `to_ass`；
 * - JSON 结构 = `to_json`（键为从 1 开始的字符串，时间是毫秒整数）；
 * - VTT = 与 SRT 共用 cues/布局/换行规则：前置 `WEBVTT` + 空行，时间戳毫秒
 *   分隔符由 `,` 改为 `.`（正文逗号原样保留），块间空行、UTF-8、无 BOM、LF。
 */
import type { CueDto } from './contracts/subtitle'

export const SUBTITLE_SAVE_FORMATS = ['srt', 'ass', 'vtt', 'json', 'txt'] as const

/**
 * 保存框默认文件名：只保留叶子名。
 *
 * 系统保存框把 `defaultPath` 里带目录/控制字符的串塞进文件名输入框时，
 * Windows 会以「指定路径不存在」拒绝保存（字幕名里常见 `[ ]` 与韩文，
 * 用户又习惯直接把整条路径贴进来）。这里统一削成 `名称.格式`。
 */
export function saveFileName(format: string | undefined, suggestedName: string | undefined): string {
  const raw = String(suggestedName || 'subtitle').replace(/[\u0000-\u001f]/g, '')
  let leaf = (raw.split(/[\\/]/).pop() || 'subtitle').replace(/[\\/:*?"<>|]/g, '_').trim()
  // 连续点先压成一个（`GAME....zh.srt` → `GAME.zh.srt`），再去首尾的点与空格：
  // Windows 保存框会把文件名里的 `..` 当成上级目录解析，导致「指定路径不存在」。
  leaf = leaf.replace(/\.{2,}/g, '.').replace(/^[.\s]+|[.\s]+$/g, '')
  if (!leaf) leaf = 'subtitle'
  const stem = (leaf.replace(/\.[^.]+$/, '') || 'subtitle').slice(0, 96).replace(/[.\s]+$/g, '')
  const base = stem || 'subtitle'
  return format ? `${base}.${format}` : leaf
}

/**
 * 同目录重名时给出不覆盖的候选名：`a.srt` → `a (2).srt`。
 * `exists` 由调用方注入（渲染层用同步标记、主进程用 fs.existsSync），便于单测。
 */
export function uniqueSaveName(name: string, exists: (candidate: string) => boolean): string {
  if (!exists(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${stem} (${index})${ext}`
    if (!exists(candidate)) return candidate
  }
  return `${stem} (${Date.now()})${ext}`
}
export type SubtitleSaveFormat = (typeof SUBTITLE_SAVE_FORMATS)[number]

export const SUBTITLE_LAYOUTS = ['译文在上', '原文在上', '仅译文', '仅原文'] as const
export type SubtitleLayout = (typeof SUBTITLE_LAYOUTS)[number]

export const DEFAULT_SUBTITLE_LAYOUT: SubtitleLayout = '译文在上'

export function normalizeSubtitleLayout(value: unknown): SubtitleLayout {
  const text = String(value ?? '').trim()
  return (SUBTITLE_LAYOUTS as readonly string[]).includes(text)
    ? (text as SubtitleLayout)
    : DEFAULT_SUBTITLE_LAYOUT
}

export function normalizeSaveFormat(value: unknown): SubtitleSaveFormat {
  const text = String(value ?? '').trim().toLowerCase()
  return (SUBTITLE_SAVE_FORMATS as readonly string[]).includes(text)
    ? (text as SubtitleSaveFormat)
    : 'srt'
}

/** 同 `ASRData._layout_text`：有译文才拼两行，否则只给原文。 */
export function layoutText(
  original: string,
  translated: string | undefined,
  layout: SubtitleLayout
): string {
  const src = original ?? ''
  const dst = (translated ?? '').trim() ? (translated as string) : ''
  switch (layout) {
    case '原文在上':
      return dst ? `${src}\n${dst}` : src
    case '译文在上':
      return dst ? `${dst}\n${src}` : src
    case '仅原文':
      return src
    case '仅译文':
      return dst || src
    default:
      return src
  }
}

/** 同 `subtitle_editor_core.ms_to_ass`：H:MM:SS.cc（厘秒）。 */
export function msToAssTime(ms: number): string {
  const value = Math.max(0, Math.round(ms || 0))
  const h = Math.floor(value / 3600000)
  const rem = value % 3600000
  const m = Math.floor(rem / 60000)
  const s = Math.floor((rem % 60000) / 1000)
  const cs = Math.floor((rem % 1000) / 10)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`
}

function msToSrtTime(ms: number): string {
  const value = Math.max(0, Math.round(ms || 0))
  const h = Math.floor(value / 3600000)
  const m = Math.floor((value % 3600000) / 60000)
  const s = Math.floor((value % 60000) / 1000)
  const milli = value % 1000
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(milli, 3)}`
}

/** WebVTT 时间戳：与 SRT 同格式，仅毫秒分隔符为 `.`。 */
function msToVttTime(ms: number): string {
  return msToSrtTime(ms).replace(',', '.')
}

export const ASS_DEFAULT_STYLE = [
  '[V4+ Styles]',
  'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
  'Style: Default,MicrosoftYaHei-Bold,40,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,2,10,10,15,1',
  'Style: Secondary,MicrosoftYaHei-Bold,30,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,2,10,10,15,1'
].join('\n')

/** `HH:MM:SS,mmm` / `HH:MM:SS.mmm` → 毫秒；解析失败按 0。 */
export function cueTimeToMs(value: string | undefined): number {
  const match = /(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(String(value ?? '').trim())
  if (!match) return 0
  return (
    Number(match[1]) * 3600000 +
    Number(match[2]) * 60000 +
    Number(match[3]) * 1000 +
    Number((match[4] + '000').slice(0, 3))
  )
}

function cueStartMs(cue: CueDto): number {
  return cueTimeToMs(cue.start)
}

function cueEndMs(cue: CueDto): number {
  return cueTimeToMs(cue.end)
}

function serializeAss(cues: CueDto[], layout: SubtitleLayout): string {
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1280',
    'PlayResY: 720',
    '',
    ASS_DEFAULT_STYLE,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ''
  ].join('\n')

  const dialogue = (start: string, end: string, style: string, text: string) =>
    `Dialogue: 0,${start},${end},${style},,0,0,0,,${text}\n`

  let body = ''
  for (const cue of cues) {
    const start = msToAssTime(cueStartMs(cue))
    const end = msToAssTime(cueEndMs(cue))
    const original = (cue.text || '').replace(/\n/g, '\\N')
    const translated = (cue.translated || '').replace(/\n/g, '\\N')
    const hasTranslation = Boolean(translated && translated.trim())

    if (layout === '译文在上') {
      if (hasTranslation) {
        // Secondary(原文)先写（渲染在下），Default(译文)后写（渲染在上）
        body += dialogue(start, end, 'Secondary', original)
        body += dialogue(start, end, 'Default', translated)
      } else {
        body += dialogue(start, end, 'Default', original)
      }
    } else if (layout === '原文在上') {
      if (hasTranslation) {
        body += dialogue(start, end, 'Secondary', translated)
        body += dialogue(start, end, 'Default', original)
      } else {
        body += dialogue(start, end, 'Default', original)
      }
    } else if (layout === '仅原文') {
      body += dialogue(start, end, 'Default', original)
    } else {
      body += dialogue(start, end, 'Default', hasTranslation ? translated : original)
    }
  }
  return header + body
}

function serializeVtt(cues: CueDto[], layout: SubtitleLayout): string {
  const blocks = cues.map((cue) => {
    const start = msToVttTime(cueStartMs(cue))
    const end = msToVttTime(cueEndMs(cue))
    const text = layoutText(cue.text || '', cue.translated, layout)
    return `${start} --> ${end}\n${text}\n`
  })
  return `WEBVTT\n\n${blocks.join('\n')}`
}

function serializeJson(cues: CueDto[]): string {
  const payload: Record<string, unknown> = {}
  cues.forEach((cue, index) => {
    payload[String(index + 1)] = {
      start_time: Math.round(cueStartMs(cue)),
      end_time: Math.round(cueEndMs(cue)),
      original_subtitle: cue.text || '',
      translated_subtitle: cue.translated || ''
    }
  })
  return JSON.stringify(payload, null, 2)
}

/**
 * 生成导出文本（LF）。写盘时统一转 CRLF —— 对应 Python `open(..., 'w')`
 * 在 Windows 上把 `\n` 转成 `\r\n` 的行为。
 */
export function serializeSubtitle(
  cues: CueDto[],
  options: { format: SubtitleSaveFormat; layout?: SubtitleLayout }
): string {
  const layout = normalizeSubtitleLayout(options.layout)
  switch (options.format) {
    case 'srt': {
      const blocks = cues.map((cue, index) =>
        `${index + 1}\n${msToSrtTime(cueStartMs(cue))} --> ${msToSrtTime(cueEndMs(cue))}\n${layoutText(
          cue.text || '',
          cue.translated,
          layout
        )}\n`
      )
      return blocks.join('\n')
    }
    case 'txt':
      return cues.map((cue) => layoutText(cue.text || '', cue.translated, layout)).join('\n')
    case 'json':
      return serializeJson(cues)
    case 'ass':
      return serializeAss(cues, layout)
    case 'vtt':
      return serializeVtt(cues, layout)
    default:
      throw new Error(`Unsupported file extension: .${String(options.format)}`)
  }
}

/** Python 写盘时把 LF 归一成平台换行；Windows 下即 CRLF。 */
export function toPlatformEol(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
}

export function defaultFileNameFor(format: SubtitleSaveFormat, base: string): string {
  return `${base}.${format}`
}

export function saveFormatFilter(format: SubtitleSaveFormat): { name: string; extensions: string[] } {
  return { name: `${format.toUpperCase()} 字幕`, extensions: [format] }
}
