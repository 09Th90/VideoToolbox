
/**
 * 音画合并（merge-run）纯函数核心。
 *
 * 逐项对齐源仓 Python v3.4.0，本模块不 spawn 任何进程：
 * - 扫描：`core/download/media.py:scan_media`（MERGE_VIDEO_EXTS 多容器，排序按文件名小写）；
 * - 配对：`core/download/media.py:smart_pair`（阶段1同名 m4a 优先，阶段2按时长；
 *   perfect / duration / name_only 三态，DURATION_THRESHOLD=1.0s）；
 * - 字幕归一：`features/_media_service.py:_resolve_sub`（ssa→ass；非 srt/ass 丢弃并记 warning；
 *   ass + ignore 丢弃并记 warning）；
 * - 输出命名：`features/_media_service.py:_unique_merge_out`（`<base>_merged.mp4`，冲突 `_1`、`_2`… 从 1 起）；
 * - argv：`core/download/media.py:merge_pair` 四条分支（无字幕 / srt 软字幕 / ass+burn 烧录 /
 *   ass+mkv 封装），参数顺序与转义逐字节对齐。
 *
 * 进程执行、ffprobe 探测与 DTO 组装在 merge-native.ts。
 */
import fs from 'node:fs'
import path from 'node:path'

import type {
  MergePairDto,
  MergeRunOptions
} from '../../shared/contracts/media'
import { burnCodecArgs, DEFAULT_BURN_PROFILE } from './compose-core'

export type AssMode = 'burn' | 'mkv' | 'ignore'

/** 自动配对接受的视频容器（与 MERGE_VIDEO_EXTS 逐字一致；webm 输入也允许，兼容度由 copy/重编码兜底）。 */
export const MERGE_VIDEO_EXTS = [
  '.mp4', '.mkv', '.webm', '.mov', '.m4v',
  '.avi', '.flv', '.ts', '.m4s', '.wmv', '.f4v'
] as const

/** 时长阈值（src/core/download/urls.py: DURATION_THRESHOLD = 1.0）。 */
export const DURATION_THRESHOLD = 1.0

/** 字幕语言后缀：`xxx_ja.srt` / `xxx_zh-Hans.srt` 里 `_` 后面那段。 */
const SUB_LANG_SUFFIX_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/

export type MergeAudioType = 'm4a' | 'weba'
export type MergeSubType = 'srt' | 'ass'
export type MatchType = 'perfect' | 'duration' | 'name_only' | 'manual'

/** smart_pair 七元组的 TS 形态（video, audio, audioType, matchType, diff, sub, subType）。 */
export interface MergePairRow {
  video: string
  audio: string
  audioType: MergeAudioType
  matchType: MatchType
  diff: number
  sub: string | null
  subType: MergeSubType | null
}

export interface MergeCoreDeps {
  now?: () => Date
}

export interface ScanResult {
  videos: string[]
  m4as: string[]
  webas: string[]
  srts: string[]
  asss: string[]
}

export interface PairResult {
  pairs: MergePairRow[]
  remainingVideo: string[]
  remainingM4a: string[]
  remainingWeba: string[]
}

/* ------------------------------------------------------------------ *
 * 输入校验（原 media-python 适配层前置校验同口径，现为 merge 入口唯一校验）
 * ------------------------------------------------------------------ */

/** 归一空白字符串；空串/空白 → null（nullableString 口径）。 */
function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function validateMergeOptions(
  options: MergeRunOptions
): { ok: true } | { ok: false; message: string } {
  const mode = options.mode === 'manual' ? 'manual' : options.mode === 'auto' ? 'auto' : null
  if (!mode) {
    return { ok: false, message: '合并模式必须是 auto 或 manual。' }
  }

  const inputDir = nullableString(options.inputDir)
  const pairOptions = Array.isArray(options.pairs) ? options.pairs : []
  const selection = Array.isArray(options.selection)
    ? options.selection.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : []

  if (mode === 'auto') {
    if (!inputDir) {
      return { ok: false, message: '自动模式必须提供待合并目录 inputDir。' }
    }
    if (pairOptions.length > 0) {
      return { ok: false, message: '自动模式不允许传入 pairs。' }
    }
  } else {
    if (inputDir) {
      return { ok: false, message: '手动模式不允许传入 inputDir。' }
    }
    if (pairOptions.length < 1) {
      return { ok: false, message: '手动模式至少需要一对视频与音轨。' }
    }
    if (selection.length > 0) {
      return { ok: false, message: '手动模式不允许传入 selection。' }
    }
    if (options.force === true) {
      return { ok: false, message: '手动模式不允许 force=true。' }
    }
  }

  for (let index = 0; index < pairOptions.length; index += 1) {
    const pair: MergePairDto = pairOptions[index]
    const video = (pair.video || '').trim()
    const audio = (pair.audio || '').trim()
    if (!video || !audio) {
      return { ok: false, message: `第 ${index + 1} 对缺少视频或音轨路径。` }
    }
  }

  return { ok: true }
}

/* ------------------------------------------------------------------ *
 * 扫描（scan_media）
 * ------------------------------------------------------------------ */

function sortByNameLower(items: string[]): string[] {
  return [...items].sort((a, b) => path.basename(a).toLowerCase() < path.basename(b).toLowerCase() ? -1 : 1)
}

function globExt(folder: string, ext: string): string[] {
  const out: string[] = []
  let entries: string[] = []
  try {
    entries = fs.readdirSync(folder)
  } catch {
    return out
  }
  // 对齐 Python glob：Windows 大小写不敏感，`*.m4a` 与 `*.M4A` 都会命中同一真实文件名，
  // 两条模式各自追加（不跨模式去重；视频列表的跨扩展名去重在 scanMediaDir 做）。
  for (const suffix of [ext, ext.toUpperCase()]) {
    for (const name of entries) {
      if (path.extname(name).toLowerCase() === suffix.toLowerCase()) {
        out.push(path.join(folder, name))
      }
    }
  }
  return sortByNameLower(out)
}

export function scanMediaDir(dir: string): ScanResult {
  const videos: string[] = []
  for (const ext of MERGE_VIDEO_EXTS) {
    for (const p of globExt(dir, ext)) {
      if (!videos.includes(p)) videos.push(p)
    }
  }
  const m4as = globExt(dir, '.m4a')
  const webas = globExt(dir, '.weba')
  const srts = globExt(dir, '.srt')
  const asss = globExt(dir, '.ass')
  return { videos, m4as, webas, srts, asss }
}

/* ------------------------------------------------------------------ *
 * 配对（smart_pair）
 * ------------------------------------------------------------------ */

/** 解析路径：Linux 单测/CI 收到 `D:\...` 这类 Windows 绝对路径时仍按 win32 语义解析。 */
function resolvePathLike(value: string): string {
  if (process.platform !== 'win32' && (/^[A-Za-z]:[\\/]/.test(value) || value.includes('\\'))) {
    return path.win32.resolve(value)
  }
  return path.resolve(value)
}

function baseNameLike(value: string): string {
  if (process.platform !== 'win32' && (/^[A-Za-z]:[\\/]/.test(value) || value.includes('\\'))) {
    return path.win32.basename(value, path.win32.extname(value))
  }
  return path.basename(value, path.extname(value))
}

export function getBaseName(filepath: string): string {
  return baseNameLike(filepath)
}

function findSubtitle(videoBase: string, srts: string[], asss: string[]): { sub: string | null; subType: MergeSubType | null } {
  for (const s of srts) {
    if (getBaseName(s) === videoBase) return { sub: s, subType: 'srt' }
  }
  for (const a of asss) {
    if (getBaseName(a) === videoBase) return { sub: a, subType: 'ass' }
  }
  // 下载字幕新命名 `<视频名>_<语言>.srt`（如 `xxx_ja.srt`）：语言段只认纯语言码，
  // 避免把 `xxx_zh_calibrated.srt` 之类的产物当成原始字幕（与 Python find_subtitle 同口径）。
  const prefix = videoBase + '_'
  for (const s of srts) {
    const base = getBaseName(s)
    if (base.startsWith(prefix) && SUB_LANG_SUFFIX_RE.test(base.slice(prefix.length))) {
      return { sub: s, subType: 'srt' }
    }
  }
  for (const a of asss) {
    const base = getBaseName(a)
    if (base.startsWith(prefix) && SUB_LANG_SUFFIX_RE.test(base.slice(prefix.length))) {
      return { sub: a, subType: 'ass' }
    }
  }
  return { sub: null, subType: null }
}

export function pairMedia(
  v: string[],
  m4a: string[],
  weba: string[],
  srt: string[],
  ass: string[],
  durationOf: (p: string) => number
): PairResult {
  const videoDur = new Map<string, number>()
  for (const f of v) videoDur.set(f, durationOf(f))
  const m4aDur = new Map<string, number>()
  for (const f of m4a) m4aDur.set(f, durationOf(f))
  const webaDur = new Map<string, number>()
  for (const f of weba) webaDur.set(f, durationOf(f))

  // dict comprehension：同名后者覆盖前者（与 Python 一致）。
  const videoByName = new Map<string, string>()
  for (const f of v) videoByName.set(getBaseName(f), f)
  const m4aByName = new Map<string, string>()
  for (const f of m4a) m4aByName.set(getBaseName(f), f)
  const webaByName = new Map<string, string>()
  for (const f of weba) webaByName.set(getBaseName(f), f)

  const pairs: MergePairRow[] = []
  const usedVideo = new Set<string>()
  const usedAudio = new Set<string>()

  // 阶段1：同名匹配（m4a 优先，其次 weba）。
  for (const [name, mp4Path] of videoByName) {
    let audioPath: string | undefined
    let audioType: MergeAudioType | undefined
    if (m4aByName.has(name)) {
      audioPath = m4aByName.get(name)
      audioType = 'm4a'
    } else if (webaByName.has(name)) {
      audioPath = webaByName.get(name)
      audioType = 'weba'
    }
    if (audioPath && audioType) {
      const audioDur = audioType === 'm4a' ? m4aDur : webaDur
      const diff = Math.abs((videoDur.get(mp4Path) ?? 0) - (audioDur.get(audioPath) ?? 0))
      const matchType: MatchType = diff <= DURATION_THRESHOLD ? 'perfect' : 'name_only'
      const sub = findSubtitle(name, srt, ass)
      pairs.push({ video: mp4Path, audio: audioPath, audioType, matchType, diff, sub: sub.sub, subType: sub.subType })
      usedVideo.add(mp4Path)
      usedAudio.add(audioPath)
    }
  }

  // 阶段2：未配对的按时长匹配（m4a 优先，其次 weba；严格小于才换最佳）。
  // 注意：Python 返回的 remaining_* 是阶段 2 之前的快照（配对后不再回写），
  // 这里先快照再进循环。
  const snapshotVideo = v.filter((f) => !usedVideo.has(f))
  const snapshotM4a = m4a.filter((f) => !usedAudio.has(f))
  const snapshotWeba = weba.filter((f) => !usedAudio.has(f))
  const remainingVideo = [...snapshotVideo]
  const remainingM4a = [...snapshotM4a]
  const remainingWeba = [...snapshotWeba]

  for (const mp4Path of snapshotVideo) {
    let bestAudio: string | null = null
    let bestType: MergeAudioType | null = null
    let bestDiff = Number.POSITIVE_INFINITY

    for (const m4aPath of remainingM4a) {
      const diff = Math.abs((videoDur.get(mp4Path) ?? 0) - (m4aDur.get(m4aPath) ?? 0))
      if (diff < bestDiff) {
        bestDiff = diff
        bestAudio = m4aPath
        bestType = 'm4a'
      }
    }
    for (const webaPath of remainingWeba) {
      const diff = Math.abs((videoDur.get(mp4Path) ?? 0) - (webaDur.get(webaPath) ?? 0))
      if (diff < bestDiff) {
        bestDiff = diff
        bestAudio = webaPath
        bestType = 'weba'
      }
    }

    if (bestAudio && bestType && bestDiff <= DURATION_THRESHOLD) {
      const name = getBaseName(mp4Path)
      const sub = findSubtitle(name, srt, ass)
      pairs.push({ video: mp4Path, audio: bestAudio, audioType: bestType, matchType: 'duration', diff: bestDiff, sub: sub.sub, subType: sub.subType })
      usedVideo.add(mp4Path)
      usedAudio.add(bestAudio)
      if (bestType === 'm4a') {
        remainingM4a.splice(remainingM4a.indexOf(bestAudio), 1)
      } else {
        remainingWeba.splice(remainingWeba.indexOf(bestAudio), 1)
      }
    }
  }

  // 排序：perfect → duration → name_only；稳定排序保持 Python 口径。
  const order: Record<MatchType, number> = { perfect: 0, duration: 1, name_only: 2, manual: 99 }
  pairs.sort((a, b) => order[a.matchType] - order[b.matchType])

  return { pairs, remainingVideo, remainingM4a, remainingWeba }
}

/* ------------------------------------------------------------------ *
 * 输出命名（_unique_merge_out）
 * ------------------------------------------------------------------ */

export function uniqueMergeOutput(outDir: string, base: string, exists: (p: string) => boolean): string {
  let outPath = path.join(outDir, `${base}_merged.mp4`)
  const orig = outPath
  let counter = 1
  while (exists(outPath)) {
    const stem = path.dirname(orig)
    const ext = path.extname(orig)
    const stemName = path.basename(orig, ext)
    outPath = path.join(stem, `${stemName}_${counter}${ext}`)
    counter += 1
  }
  return outPath
}

/* ------------------------------------------------------------------ *
 * 字幕归一（_resolve_sub）
 * ------------------------------------------------------------------ */

export function resolveSubtitle(
  inputPath: string | null,
  subType: 'srt' | 'ass' | null,
  assMode: AssMode,
  base: string,
  warnings: string[]
): { sub: string | null; subType: 'srt' | 'ass' | null } {
  void subType
  if (!inputPath) return { sub: null, subType: null }
  let ext = path.extname(inputPath).replace(/^\./, '').toLowerCase()
  if (ext === 'ssa') ext = 'ass'
  if (ext !== 'srt' && ext !== 'ass') {
    warnings.push(`${base}: 字幕 ${path.basename(inputPath)} 格式不受支持，已忽略（仅支持 srt/ass）`)
    return { sub: null, subType: null }
  }
  if (ext === 'ass' && assMode === 'ignore') {
    warnings.push(`${base}: ASS 字幕已按 assMode=ignore 丢弃`)
    return { sub: null, subType: null }
  }
  return { sub: inputPath, subType: ext }
}

/* ------------------------------------------------------------------ *
 * argv 拼装（merge_pair 四分支）
 * ------------------------------------------------------------------ */

export interface MergeArgvInput {
  ffmpeg: string
  video: string
  audio: string
  audioType: MergeAudioType
  subtitle: string | null
  subType: MergeSubType | null
  assMode: AssMode
  output: string
  /** 重试路径：视频强制 H.264 重编码（libx264 crf18 preset fast）；默认 copy。 */
  reencodeVideo?: boolean
  /** ASS 硬烧时 libass 字体搜索目录（数据包字体目录；缺省不追加 fontsdir）。 */
  fontsDir?: string
}

/** 生成最终产物路径；ass+mkv 分支把扩展名改写为 .mkv（与 Python 一致）。 */
export function finalMergeOutput(input: MergeArgvInput): string {
  if (input.subType === 'ass' && input.assMode === 'mkv') {
    return path.join(path.dirname(input.output), `${path.basename(input.output, path.extname(input.output))}.mkv`)
  }
  return input.output
}

export interface MergeExecutionPlan {
  /** 规划输出方式（copy / reencode / burn / mkv / none）。 */
  mode: 'copy' | 'reencode' | 'burn' | 'mkv' | 'none'
  /** 实际产物路径（ASS+mkv 时为 .mkv；无命令为 null）。 */
  output: string | null
  /** 完整 ffmpeg argv；ass+ignore 等无效组合为 null。 */
  argv: string[] | null
}

/**
 * 合并执行规划（纯函数）：`buildMergeArgv` 与配对预览共用，确保「预览看到的方式」
 * 与「实际执行拼出的 argv」永远同源。
 */
export function planMergeExecution(input: MergeArgvInput): MergeExecutionPlan {
  const { ffmpeg, video, audio, audioType, subtitle, subType, assMode, output } = input
  const audioCodec = audioType === 'm4a' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']
  const videoCodec = input.reencodeVideo
    ? burnCodecArgs(DEFAULT_BURN_PROFILE)
    : ['-c:v', 'copy']
  const copyMode = input.reencodeVideo ? 'reencode' : 'copy'

  // 无字幕
  if (!subtitle) {
    return {
      mode: copyMode,
      output,
      argv: [
        ffmpeg, '-y',
        '-fflags', '+genpts',
        '-i', video,
        '-i', audio,
        ...videoCodec,
        ...audioCodec,
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-movflags', '+faststart',
        '-avoid_negative_ts', 'make_zero',
        '-shortest',
        output
      ]
    }
  }

  // SRT 软字幕
  if (subType === 'srt') {
    return {
      mode: copyMode,
      output,
      argv: [
        ffmpeg, '-y',
        '-fflags', '+genpts',
        '-i', video,
        '-i', audio,
        '-i', subtitle,
        ...videoCodec,
        ...audioCodec,
        '-c:s', 'mov_text',
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-map', '2:s:0',
        '-metadata:s:s:0', 'language=chi',
        '-movflags', '+faststart',
        '-avoid_negative_ts', 'make_zero',
        '-shortest',
        output
      ]
    }
  }

  // ASS 硬字幕烧录（视频必须重编码）
  if (subType === 'ass' && assMode === 'burn') {
    const subClean = resolvePathLike(subtitle).replace(/\\/g, '/').replace(/'/g, "\\'")
    const fontsClean = (input.fontsDir || '')
      .replace(/\\/g, '/')
      .replace(/:/g, '\\:')
      .replace(/'/g, "\\'")
    const vf = `subtitles='${subClean}'` + (fontsClean ? `:fontsdir='${fontsClean}'` : '')
    return {
      mode: 'burn',
      output,
      argv: [
        ffmpeg, '-y',
        '-hide_banner',
        '-nostdin',
        '-hwaccel', 'auto',
        '-i', video,
        '-i', audio,
        '-vf', vf,
        ...burnCodecArgs(DEFAULT_BURN_PROFILE),
        ...audioCodec,
        '-movflags', '+faststart',
        '-shortest',
        output
      ]
    }
  }

  // ASS 封装 MKV
  if (subType === 'ass' && assMode === 'mkv') {
    const mkvOut = finalMergeOutput(input)
    return {
      mode: 'mkv',
      output: mkvOut,
      argv: [
        ffmpeg, '-y',
        '-fflags', '+genpts',
        '-i', video,
        '-i', audio,
        '-i', subtitle,
        ...videoCodec,
        ...audioCodec,
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-map', '2:s:0',
        '-metadata:s:s:0', 'language=chi',
        '-shortest',
        mkvOut
      ]
    }
  }

  // ass + ignore / 未知组合：Python 走 else 返回 False，不构造命令。
  return { mode: 'none', output: null, argv: null }
}

export function buildMergeArgv(input: MergeArgvInput): string[] | null {
  return planMergeExecution(input).argv
}
