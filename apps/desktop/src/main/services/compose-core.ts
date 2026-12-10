// @version 4.22.5

/**
 * 字幕合成纯函数核心（argv 拼装 / 进度解析 / 输出策略）。
 *
 * 逐项照 Python v3.4.0，不做「顺手优化」：
 * - soft：`features/compose/subtitle_compose_core.build_command`（含 -hide_banner -nostdin
 *   与 `-progress pipe:1 -nostats`，`SOFT_CODECS` 决定 mov_text / srt）；
 * - burn：`features/_api/commands/compose.py:_burn_argv`（字幕先复制到临时 ASCII 目录，
 *   以该目录为 cwd，滤镜只写 `subtitles=sub.<ext>`，绕开 Windows 盘符转义）；
 * - 带音轨：`core/download/media.py:merge_pair` 的四条分支（srt 分支里
 *   `-c:v/-c:a` 在 `-c:s` 之前，顺序即字节）；
 * - 进度：`parse_progress`，注意 `out_time_ms` / `out_time_us` 实际单位是**微秒**；
 * - 输出策略：`_subtitle_service._resolve_output` 的 unique/overwrite/fail-if-exists。
 *
 * 这里全是不做 IO 的纯函数，进程执行与文件移动在 compose-native.ts。
 */
import path from 'node:path'

/** 容器 -> 软字幕编码。mp4 系只吃 mov_text；mkv 用原生 srt。 */
export const SOFT_CODECS: Record<string, string> = {
  '.mp4': 'mov_text',
  '.m4v': 'mov_text',
  '.mov': 'mov_text',
  '.mkv': 'srt'
}

export type ComposeMode = 'soft' | 'burn' | 'mkv'
export type OutputPolicy = 'unique' | 'overwrite' | 'fail-if-exists'
export type MergeSubType = 'srt' | 'ass'
export type MergeAudioType = 'm4a' | 'weba'
export type MergeAssMode = 'burn' | 'mkv' | 'ignore'

export function softCodecFor(output: string): string | null {
  return SOFT_CODECS[path.extname(output).toLowerCase()] ?? null
}

/** soft：音视频 copy，只多一条字幕轨。 */
export function buildSoftArgv(ffmpeg: string, video: string, subtitle: string, output: string): string[] {
  const codec = softCodecFor(output)
  if (!codec) throw new Error(`只支持 .mp4 / .mkv 输出（当前 ${path.extname(output) || '无扩展名'}）`)
  return [
    ffmpeg,
    '-y',
    '-hide_banner',
    '-nostdin',
    '-i',
    video,
    '-progress',
    'pipe:1',
    '-nostats',
    '-i',
    subtitle,
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    '-map',
    '1:0',
    '-c:v',
    'copy',
    '-c:a',
    'copy',
    '-c:s',
    codec,
    '-metadata:s:s:0',
    'language=chi',
    output
  ]
}

/**
 * burn：视频重编码 H.264；字幕只写临时目录内的安全相对文件名。
 * `subName` 形如 `sub.srt`（调用方已把字幕复制进 workdir 并以其为 cwd）。
 */
export function buildBurnArgv(ffmpeg: string, video: string, subName: string, output: string): string[] {
  return [
    ffmpeg,
    '-y',
    '-nostdin',
    '-i',
    video,
    '-vf',
    'subtitles=' + subName,
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-preset',
    'fast',
    '-c:a',
    'copy',
    output
  ]
}

export interface MergeArgvInput {
  ffmpeg: string
  video: string
  audio: string
  /** 无字幕时传 null。 */
  subtitle: string | null
  subType: MergeSubType
  audioType: MergeAudioType
  assMode: MergeAssMode
  output: string
  /** 视频流强制重编码 H.264；仅 copy 失败重试时用（救 VP8 这类）。 */
  reencodeVideo?: boolean
}

/**
 * 带独立音轨：照 `merge_pair` 的四条分支。
 * 不支持的组合返回 null —— 调用方必须报错，不得静默降级成无字幕。
 */
export function buildMergeArgv(input: MergeArgvInput): string[] | null {
  const { ffmpeg, video, audio, subtitle, subType, audioType, assMode, output, reencodeVideo = false } = input
  const audioCodec = audioType === 'm4a' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']
  const videoCodec = reencodeVideo ? ['-c:v', 'libx264', '-crf', '18', '-preset', 'fast'] : ['-c:v', 'copy']

  // 无字幕
  if (!subtitle) {
    return [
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
  // SRT 软字幕
  if (subType === 'srt') {
    return [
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
  // ASS 硬烧（视频必须重编码）
  if (assMode === 'burn') {
    const clean = path.resolve(subtitle).replace(/\\/g, '/').replace(/'/g, "\\'")
    return [
      ffmpeg, '-y',
      '-i', video,
      '-i', audio,
      '-vf', `subtitles='${clean}'`,
      '-c:v', 'libx264',
      '-crf', '18',
      '-preset', 'fast',
      ...audioCodec,
      '-movflags', '+faststart',
      '-shortest',
      output
    ]
  }
  // ASS 封装 MKV（输出被强制改成 .mkv，由调用方先改扩展名）
  if (assMode === 'mkv') {
    return [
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
      output
    ]
  }
  return null
}

/**
 * ffmpeg `-progress pipe:1` 单行解析。
 * 返回 0..100；`null` 表示这一行不携带进度。
 */
export function parseComposeProgress(line: string, totalMs: number): number | null {
  const text = line.trim()
  if (!text || !text.includes('=')) return null
  const eq = text.indexOf('=')
  const key = text.slice(0, eq).trim()
  const value = text.slice(eq + 1).trim()
  if (key === 'progress') return value === 'end' ? 100 : null
  if (key !== 'out_time_ms' && key !== 'out_time_us') return null
  if (!value) return null
  const us = Math.trunc(Number(value))
  if (!Number.isFinite(us)) return null
  if (!Number.isFinite(totalMs) || totalMs <= 0) return null
  const pct = Math.floor((Math.max(0, us) / 1000) * 100 / totalMs)
  return Math.max(0, Math.min(99, pct))
}

/** `<视频名去扩展名>.composed.<mp4|mkv>`（服务层默认输出文件名）。 */
export function defaultComposeName(video: string, mode: ComposeMode): string {
  const stem = path.basename(video, path.extname(video))
  return `${stem}.composed${mode === 'mkv' ? '.mkv' : '.mp4'}`
}

/**
 * 输出策略解析。`exists` 注入便于单测，默认 `fs.existsSync`。
 * 与 Python 一致：unique 从 `(2)` 递增到 9999，越界报 output-exists。
 */
export function resolveOutputPath(
  target: string,
  policy: OutputPolicy,
  exists: (candidate: string) => boolean
): { ok: true; path: string } | { ok: false; code: 'output-exists'; message: string } {
  if (policy === 'overwrite') return { ok: true, path: target }
  if (policy === 'fail-if-exists' && exists(target)) {
    return { ok: false, code: 'output-exists', message: `输出文件已存在：${target}` }
  }
  if (policy === 'unique' && exists(target)) {
    const ext = path.extname(target)
    const stem = target.slice(0, target.length - ext.length)
    for (let i = 2; i < 10000; i += 1) {
      const candidate = `${stem}(${i})${ext}`
      if (!exists(candidate)) return { ok: true, path: candidate }
    }
    return { ok: false, code: 'output-exists', message: `无法为输出文件生成唯一名称：${target}` }
  }
  return { ok: true, path: target }
}

/** 路径同一性：normcase + abspath，对应 Python `_same`。 */
export function isSamePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const norm = (p: string) => path.resolve(p).toLowerCase()
  return norm(a) === norm(b)
}
