
/**
 * 视频切片纯函数核心（从源仓 `features/split/video_split.py` 逐行迁移）。
 *
 * 这里全是不做 IO 的纯函数：拆词 / 时间点·时长解析 / 方案规划 / 时间格式 /
 * 容器后缀白名单 / 重名后缀 / ffmpeg argv 拼装。进程执行、ffprobe 探测与
 * 逐段校验在 split-native.ts。
 *
 * 对齐口径（源仓 v3.4.0）：
 * - 常量 MIN_SEGMENT=1.0；mp4 直 copy 的视频/音频编码白名单；
 * - 切点去重排序、首点 <=0 忽略、p >= dur-1.0 报错、段长 <1.0s 报错；
 * - 时长模式累计超片长 0.5s 报错、片尾余 >=1.0s 追加一段、余 >0.05s 告警；
 * - argv 逐字节对齐 `_copy_cmd` / `_encode_cmd`，`_fmt` 三位小数去尾零。
 */
import path from 'node:path'

/** 最短一段（秒）。小于这个值的切点直接判非法。 */
export const MIN_SEGMENT = 1.0

/** mp4 容器能「直接 copy」的视频 / 音频编码白名单（不在名单先退 MKV，再退重编码）。 */
export const MP4_VCODECS = new Set(['h264', 'hevc', 'av1', 'vp9', 'mpeg4', 'mpeg2video'])
export const MP4_ACODECS = new Set(['aac', 'mp3', 'ac3', 'eac3', 'alac'])

const DUR_RE =
  /^(?:(\d+(?:\.\d+)?)\s*(?:h|时|小时))?(?:(\d+(?:\.\d+)?)\s*(?:m|分|分钟))?(?:(\d+(?:\.\d+)?)\s*(?:s|秒))?$/i

const SPLIT_RE = /[\s,，;；、|\n\r\t]+/

/** 对应 Python `SplitError`：输入 / 方案层面的用户可见错误。 */
export class SplitInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SplitInputError'
  }
}

/** 探测到的媒体信息（与 Python `probe_media` 返回 dict 同构）。 */
export interface MediaInfo {
  duration: number
  vcodec: string
  acodec: string
  width: number
  height: number
  hasVideo: boolean
  hasAudio: boolean
}

export interface SplitSegment {
  index: number
  start: number
  end: number
  dur: number
}

export interface SplitPlan {
  kind: 'points' | 'durations'
  duration: number
  tokens: string[]
  segments: SplitSegment[]
  warnings: string[]
}

/* ------------------------------------------------------------------ *
 * 一、输入解析
 * ------------------------------------------------------------------ */

/** 把一整段输入拆成 token 列表（容忍各种分隔符与换行）。对应 `tokenize`。 */
export function tokenize(text: string): string[] {
  return (text || '').trim().split(SPLIT_RE).filter((t) => t)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** Python `round(x, 3)` 的等价近似（compare 侧数字容差 1e-6，半偶/半入差异可忽略）。 */
function round3(x: number): number {
  return Math.round((x + Number.EPSILON) * 1000) / 1000
}

/** Python 内置 `round()` 的半偶舍入（仅用于 hms 秒数取整，tie 时向偶数靠）。 */
function pyRoundInt(x: number): number {
  const r = Math.round(x)
  if (Math.abs(x - r) === 0.5) return r % 2 === 0 ? r : r - 1
  return r
}

/** Python `%.1f` / `%.0f` / `%.2f`（纯格式化，不做四舍五入语义上的金融级要求）。 */
function pyFixed(x: number, digits: number): string {
  const v = Math.max(0, x)
  return v.toFixed(digits)
}

function parseHmsNumber(token: string, part: string): number {
  if (!/^-?\d+(?:\.\d+)?$/.test(part)) {
    throw new SplitInputError(`时间点格式不对：${token}（应为 HH:MM:SS）`)
  }
  return part.includes('.') ? parseFloat(part) : parseInt(part, 10)
}

/** `HH:MM:SS`（也接受 `MM:SS` / `SS`）→ 秒（float）。对应 `parse_hms`。 */
export function parseHms(token: string): number {
  const raw = String(token).trim().replace(/：/g, ':').replace(/．/g, '.')
  if (!raw) throw new SplitInputError('时间点为空')
  const parts = raw.split(':')
  if (parts.length > 3) throw new SplitInputError(`时间点格式不对：${token}（应为 HH:MM:SS）`)
  let nums: number[]
  try {
    nums = parts.map((p) => parseHmsNumber(token, p))
  } catch (error) {
    if (error instanceof SplitInputError) throw error
    throw new SplitInputError(`时间点格式不对：${token}（应为 HH:MM:SS）`)
  }
  while (nums.length < 3) nums.unshift(0)
  const [h, m, s] = nums
  if (h < 0 || m < 0 || s < 0) throw new SplitInputError(`时间点不能为负：${token}`)
  if (m >= 60 || s >= 60) throw new SplitInputError(`时间点越界：${token}（分/秒必须 < 60）`)
  return h * 3600 + m * 60 + s
}

/** `xHyMzS` → 秒（float）。至少带一个单位，纯数字不猜。对应 `parse_duration`。 */
export function parseDuration(token: string): number {
  const raw = String(token).trim().replace(/：/g, ':').replace(/，/g, ',')
  if (!raw) throw new SplitInputError('时长片段为空')
  const match = DUR_RE.exec(raw)
  const groups = match ? [match[1], match[2], match[3]] : []
  if (!match || !groups.some((g) => g !== undefined)) {
    throw new SplitInputError(`时长格式不对：${token}（应形如 1h / 30m / 1h30m / 45s）`)
  }
  const h = groups[0] ? parseFloat(groups[0]) : 0
  const mi = groups[1] ? parseFloat(groups[1]) : 0
  const se = groups[2] ? parseFloat(groups[2]) : 0
  const total = h * 3600 + mi * 60 + se
  if (total <= 0) throw new SplitInputError(`时长必须大于 0：${token}`)
  return total
}

/** 判定整份输入的语法：`points`（时间点）还是 `durations`（时长）。对应 `classify`。 */
export function classify(tokens: string[]): 'points' | 'durations' {
  if (!tokens.length) throw new SplitInputError('没有可解析的切分输入')
  const hasColon = tokens.map((t) => t.includes(':') || t.includes('：'))
  if (hasColon.every(Boolean)) {
    for (const t of tokens) parseHms(t) // 逐个校验，坏的那个直接抛
    return 'points'
  }
  if (!hasColon.some(Boolean)) {
    for (const t of tokens) parseDuration(t)
    return 'durations'
  }
  const bad = tokens.find((_, i) => hasColon[i]) as string
  const other = tokens.find((_, i) => !hasColon[i]) as string
  throw new SplitInputError(
    `同一份输入里不要混用两种语法（既有时间点 ${bad}，又有 ${other}）；请统一成 HH:MM:SS 或 xHyMzS`
  )
}

/* ------------------------------------------------------------------ *
 * 二、切分方案
 * ------------------------------------------------------------------ */

/**
 * 根据总时长与用户输入生成切分方案。对应 `plan_split`。
 *
 * @param duration 源视频总时长（秒）
 * @param text     用户输入原文（可多行）
 * @param kind     `auto` / `points` / `durations`；空串与未传等价 `auto`（对齐 Python `kind in ("auto", "", None)`）
 */
export function planSplit(
  duration: number,
  text: string,
  kind: string = 'auto'
): SplitPlan {
  const dur = parseFloat(String(duration)) || 0
  if (dur <= 0) throw new SplitInputError('拿不到源视频时长（文件损坏或 ffprobe 不可用）')
  const tokens = tokenize(text)
  const normalized = kind === '' || kind === undefined ? 'auto' : kind
  const mode: 'points' | 'durations' =
    normalized === 'auto' ? classify(tokens) : (normalized as 'points' | 'durations')
  if (mode !== 'points' && mode !== 'durations') {
    throw new SplitInputError(`未知的切分方式：${kind}`)
  }

  const warnings: string[] = []
  const segs: Array<[number, number]> = []

  if (mode === 'points') {
    const raw = tokens.map((t) => round3(parseHms(t)))
    const points = [...new Set(raw)].sort((a, b) => a - b)
    if (raw.length !== new Set(raw).size) {
      warnings.push(`有重复时间点，已合并：${raw.length} 个 → ${points.length} 个`)
    } else if (!raw.every((v, i) => v === points[i])) {
      // 写反了顺序不报错（用户只是随手罗列），但必须告知已重排。
      warnings.push('时间点顺序写反了，已按由小到大重排')
    }
    if (points.length && points[0] <= 0) {
      // 用户习惯把「00:00:00」也写进列表：首段天然从 0 开始，这个点直接忽略。
      for (let i = points.length - 1; i >= 0; i -= 1) {
        if (points[i] <= 0) points.splice(i, 1)
      }
      warnings.push('已忽略 00:00:00（首段天然从 0 开始）')
    }
    if (!points.length) {
      throw new SplitInputError('没有有效的切点（只剩 00:00:00 等于不拆）')
    }
    for (const p of points) {
      if (p >= dur - MIN_SEGMENT) {
        throw new SplitInputError(`时间点 ${hms(p)} 已到/超过片尾（片长 ${hms(dur)}）`)
      }
    }
    const bounds = [0.0, ...points, dur]
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const s = bounds[i]
      const e = bounds[i + 1]
      if (e - s < MIN_SEGMENT - 1e-6) {
        throw new SplitInputError(
          `第 ${i + 1} 段只有 ${pyFixed(e - s, 1)} 秒（< ${pyFixed(MIN_SEGMENT, 0)} 秒），切点挨得太近：${hms(s)}`
        )
      }
      segs.push([s, e])
    }
    warnings.push(`按时间点切：${points.length} 个切点 → ${segs.length} 段`)
  } else {
    const spans = tokens.map((t) => parseDuration(t))
    let cursor = 0.0
    for (let i = 0; i < spans.length; i += 1) {
      const d = spans[i]
      if (d < MIN_SEGMENT) {
        throw new SplitInputError(
          `第 ${i + 1} 段只有 ${pyFixed(d, 1)} 秒（< ${pyFixed(MIN_SEGMENT, 0)} 秒），时长太短：${hms(d)}`
        )
      }
      if (cursor + d > dur + 0.5) {
        throw new SplitInputError(
          `第 ${i + 1} 段超出片长：累计需要 ${hms(cursor + d)}，片长只有 ${hms(dur)}`
        )
      }
      segs.push([cursor, cursor + d])
      cursor += d
    }
    const tail = dur - cursor
    if (tail >= MIN_SEGMENT) {
      segs.push([cursor, dur])
      warnings.push(`时长合计 ${hms(cursor)}，片尾余 ${hms(tail)} 已追加为第 ${segs.length} 段`)
    } else if (tail > 0.05) {
      warnings.push(`片尾余 ${pyFixed(tail, 2)} 秒（< ${pyFixed(MIN_SEGMENT, 0)} 秒）未单独成段`)
    }
  }

  const segments: SplitSegment[] = segs.map(([s, e], i) => ({
    index: i + 1,
    start: round3(s),
    end: round3(e),
    dur: round3(e - s)
  }))
  if (segments.length < 2) {
    throw new SplitInputError('只解析出 1 段——这不是拆分，请检查输入')
  }
  return { kind: mode, duration: dur, tokens, segments, warnings }
}

/* ------------------------------------------------------------------ *
 * 三、时间 / 后缀 / 命名 / argv
 * ------------------------------------------------------------------ */

/** 秒 → `HH:MM:SS`（frac=True 时保留毫秒后两位）。对应 `hms`。 */
export function hms(seconds: number, frac = false): string {
  const s = Math.max(0.0, parseFloat(String(seconds)) || 0)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s - h * 3600 - m * 60
  if (frac) {
    return `${pad2(h)}:${pad2(m)}:${sec.toFixed(2).padStart(5, '0')}`
  }
  return `${pad2(h)}:${pad2(m)}:${pad2(pyRoundInt(sec))}`
}

/** 文件名用的时间戳：`01-00-00`（Windows 不接受冒号）。对应 `stamp`。 */
export function stamp(seconds: number): string {
  return hms(seconds).replace(/:/g, '-')
}

/** `_fmt`：三位小数去尾零，空串回 "0"。 */
function fmtArgv(sec: number): string {
  const text = Math.max(0.0, parseFloat(String(sec)) || 0).toFixed(3)
  const trimmed = text.replace(/0+$/, '').replace(/\.$/, '')
  return trimmed || '0'
}

/** 按编码白名单决定 copy 模式的容器后缀。对应 `_target_ext`。 */
export function targetExt(info: MediaInfo, preferMp4 = true): '.mp4' | '.mkv' {
  if (!preferMp4) return '.mkv'
  if (MP4_VCODECS.has(info.vcodec) && (!info.hasAudio || MP4_ACODECS.has(info.acodec))) {
    return '.mp4'
  }
  return '.mkv'
}

/** 冲突后缀从 `_2` 起。对应 `_unique`。 */
export function uniquePath(p: string, exists: (candidate: string) => boolean): string {
  if (!exists(p)) return p
  const ext = path.extname(p)
  const stem = p.slice(0, p.length - ext.length)
  let i = 2
  while (exists(`${stem}_${i}${ext}`)) i += 1
  return `${stem}_${i}${ext}`
}

/** copy 无损快切 argv。对应 `_copy_cmd`（逐字节对齐）。 */
export function buildCopyArgv(ffmpeg: string, src: string, out: string, start: number, dur: number): string[] {
  return [
    ffmpeg,
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-ss',
    fmtArgv(start),
    '-i',
    src,
    '-t',
    fmtArgv(dur),
    '-map',
    '0:v:0?',
    '-map',
    '0:a?',
    '-c',
    'copy',
    '-avoid_negative_ts',
    'make_zero',
    out
  ]
}

/** encode 精确重编码 argv。优化压缩比与边缘清晰度（aq-mode=3 + deblock=-1,-1 + faststart）。 */
export function buildEncodeArgv(ffmpeg: string, src: string, out: string, start: number, dur: number): string[] {
  return [
    ffmpeg,
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-ss',
    fmtArgv(start),
    '-i',
    src,
    '-t',
    fmtArgv(dur),
    '-map',
    '0:v:0?',
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '20',
    '-threads',
    '0',
    '-profile:v',
    'high',
    '-x264-params',
    'aq-mode=3:deblock=-1,-1:psy-rd=1.0,0.15',
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    ...(out.toLowerCase().endsWith('.mp4') ? ['-movflags', '+faststart'] : []),
    out
  ]
}
