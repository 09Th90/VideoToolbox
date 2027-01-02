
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

/* ------------------------------ 硬烧编码配方 ------------------------------ */

/**
 * 硬烧（把字画进画面再逐帧重编码）用的压缩配方。
 *
 * 为什么不再用 `-crf 18 -preset fast`：crf 18 是 x264 的「视觉近似无损」档，
 * 对已经压过的源再编一遍必然膨胀——1080p 实测普遍是源的 2~4 倍。同一件事
 * 弹幕线（`features/danmaku/runtime/renderer.py:encode_burn`）已经调过，
 * 压缩参数与之一致：用户要的是「低码率、清晰度尽量保留」。
 *
 * 默认为什么是 H.264 而不是 HEVC/NVENC：导出物要给用户直接播放，HEVC 在
 * Windows 上要装「HEVC 视频扩展」，NVENC 还要求有对应独显。默认只能是
 * 谁的机器都能播的那一档；想要更小/更快由调用方显式传 encoder。
 */
export type BurnEncoder = 'libx264' | 'libx265' | 'nvenc' | 'h264_nvenc'

export interface BurnProfileInput {
  encoder?: BurnEncoder
  crf?: number
  preset?: string
  /** kbps；0 = 不封顶（纯 CRF / 纯 CQ）。 */
  bitrate?: number
  tenBit?: boolean
}

export interface BurnProfile {
  encoder: BurnEncoder
  crf: number
  preset: string
  bitrate: number
  tenBit: boolean
}

/** crf 22 + preset medium：1080p30 常见内容落在 1.2~2.5 Mbps，小字号中文边缘不糊。 */
export const DEFAULT_BURN_PROFILE: BurnProfile = {
  encoder: 'libx264',
  crf: 22,
  preset: 'medium',
  bitrate: 0,
  tenBit: false
}

const X_PRESETS = [
  'ultrafast', 'superfast', 'veryfast', 'faster', 'fast',
  'medium', 'slow', 'slower', 'veryslow', 'placebo'
]
const NV_PRESETS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']
const ALLOWED_ENCODERS: readonly BurnEncoder[] = ['libx264', 'libx265', 'nvenc', 'h264_nvenc']

function isNvencEncoder(encoder: BurnEncoder): boolean {
  return encoder === 'nvenc' || encoder === 'h264_nvenc'
}

/** 归一化 + 校验；非法值直接抛错，不静默回退（编码参数错了会白跑几十分钟）。 */
export function normalizeBurnProfile(raw?: BurnProfileInput | null): BurnProfile {
  const base = DEFAULT_BURN_PROFILE
  const encoder = (raw?.encoder ?? base.encoder) as BurnEncoder
  if (!ALLOWED_ENCODERS.includes(encoder)) {
    throw new Error(`encoder 只能是 ${ALLOWED_ENCODERS.join(' / ')}（收到 ${String(encoder)}）`)
  }
  const crf = Math.trunc(raw?.crf ?? base.crf)
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) {
    throw new Error(`crf 必须是 0~51 的整数（收到 ${String(raw?.crf)}）`)
  }
  let preset = String(raw?.preset ?? base.preset).trim().toLowerCase()
  if (isNvencEncoder(encoder)) {
    // NVENC 只认 p1–p7；x264 的档位名传进来会直接报错，统一落到 p5（medium）。
    if (!NV_PRESETS.includes(preset)) preset = 'p5'
  } else if (!X_PRESETS.includes(preset)) {
    throw new Error(`preset 只能是 ${X_PRESETS.join(' / ')}（收到 ${preset}）`)
  }
  const bitrate = Math.trunc(raw?.bitrate ?? base.bitrate)
  if (!Number.isFinite(bitrate) || bitrate < 0 || bitrate > 200000) {
    throw new Error(`bitrate 必须是 0~200000 的整数（kbps，收到 ${String(raw?.bitrate)}）`)
  }
  const tenBit = raw?.tenBit === true
  if (tenBit && (encoder === 'libx264' || encoder === 'h264_nvenc')) {
    throw new Error('10bit 只支持 libx265 / nvenc（H.264 编码器为 8bit）')
  }
  return { encoder, crf, preset, bitrate, tenBit }
}

/**
 * 编码参数段（不含 `-vf`/`-i`/`-map`，便于被 burn 与 merge 两处复用）。
 * 返回顺序固定：`-c:v` → preset → 质量/码率 → `-pix_fmt`。
 *
 * 清晰度与压缩效率调优：
 * - libx264：aq-mode=3（暗部与渐变自适应量化）+ deblock=-1,-1（抑止抹平）+ psy-rd=1.0,0.15（保文字边缘锐度）；
 * - libx265：aq-mode=3 + no-sao=1（消除 HEVC 默认 SAO 对字幕笔画和水彩边缘的糊化）；
 * - nvenc / h264_nvenc：tune hq + 双 AQ + aq-strength=8 + multipass（p4–p7 fullres / p1–p3 qres）。
 */
export function burnCodecArgs(profile: BurnProfile = DEFAULT_BURN_PROFILE): string[] {
  const { encoder, crf, preset, bitrate, tenBit } = profile
  const args: string[] = []

  if (isNvencEncoder(encoder)) {
    const nvCodec = encoder === 'h264_nvenc' ? 'h264_nvenc' : 'hevc_nvenc'
    const multipass = ['p4', 'p5', 'p6', 'p7'].includes(preset) ? 'fullres' : 'qres'
    args.push('-c:v', nvCodec, '-preset', preset)
    // 与 encode_burn 同一套：tune hq 关掉 NVENC 的速度优先启发式，双 AQ 把码率
    // 往暗部/渐变/文字边缘倾斜，lookahead 32 帧压掉场景切换处的糊块。
    args.push(
      '-tune', 'hq',
      '-spatial-aq', '1',
      '-temporal-aq', '1',
      '-aq-strength', '8',
      '-rc-lookahead', '32',
      '-b_ref_mode', 'middle',
      '-multipass', multipass
    )
    if (encoder === 'nvenc') args.push('-tag:v', 'hvc1')
    else args.push('-profile:v', 'high')
    if (bitrate > 0) {
      // 不能同时给 -cq：它是「忽略码率的质量模式」，实测给了 cq 后 -b:v 完全失效。
      args.push(
        '-rc', 'vbr', '-b:v', `${bitrate}k`,
        '-maxrate', `${bitrate * 2}k`, '-bufsize', `${bitrate * 3}k`, '-qmax', '34'
      )
    } else {
      args.push('-rc', 'vbr', '-cq', String(crf), '-b:v', '0')
    }
    if (tenBit && encoder === 'nvenc') args.push('-profile:v', 'main10')
  } else if (encoder === 'libx265') {
    args.push('-c:v', 'libx265', '-preset', preset, '-crf', String(crf))
    args.push(
      '-tag:v', 'hvc1',
      '-x265-params', 'log-level=error:aq-mode=3:no-sao=1:deblock=-1,-1'
    )
    if (bitrate > 0) args.push('-maxrate', `${bitrate}k`, '-bufsize', `${bitrate * 2}k`)
  } else {
    args.push('-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-threads', '0')
    args.push('-profile:v', 'high')
    args.push('-x264-params', 'aq-mode=3:aq-strength=1.0:deblock=-1,-1:psy-rd=1.0,0.15')
    // capped CRF：码率封顶、crf 兜画面，简单段不会白白吃满码率。
    if (bitrate > 0) args.push('-maxrate', `${bitrate}k`, '-bufsize', `${bitrate * 2}k`)
  }

  const pixFmt =
    encoder === 'nvenc' ? (tenBit ? 'p010le' : 'yuv420p')
      : encoder === 'libx265' && tenBit ? 'yuv420p10le'
        : 'yuv420p'
  args.push('-pix_fmt', pixFmt)
  return args
}

/** 一行配方摘要，写进日志方便回溯「这条成片是什么参数出来的」。 */
export function describeBurnProfile(profile: BurnProfile = DEFAULT_BURN_PROFILE): string {
  const parts = [profile.encoder, `preset=${profile.preset}`]
  if (isNvencEncoder(profile.encoder)) {
    parts.push(profile.bitrate > 0 ? `vbr=${profile.bitrate}kbps(qmax34)` : `cq=${profile.crf}`)
  } else {
    parts.push(
      profile.bitrate > 0 ? `crf=${profile.crf}/maxrate=${profile.bitrate}k` : `crf=${profile.crf}`
    )
  }
  if (profile.tenBit) parts.push('10bit')
  return parts.join(' ')
}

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
 * SRT 没有样式，libass 会用默认字号（16，按 PlayResY=288 计）渲染 —— 1080p 上
 * 只有约 4% 画面高的一半，看上去「小得看不清」，与编辑页预览（PlayResY=1080、
 * size 46）明显不一致。这里按 `subtitle_editor_core.ASS_DEFAULT_STYLE` 折算到
 * PlayResY=288：46/1080*288≈12、margin_v 40→11、outline 2→1、margin 10→3。
 *
 * ASS 输入不动它：文件自带 Style，强行覆盖等于把用户调好的样式抹掉。
 */
const SRT_FORCE_STYLE =
  'Fontname=Microsoft YaHei,Fontsize=12,PrimaryColour=&H00FFFFFF,' +
  'OutlineColour=&H00000000,BorderStyle=1,Outline=1,Shadow=0,' +
  'Alignment=2,MarginL=3,MarginR=3,MarginV=11'

/**
 * ffmpeg libass 滤镜路径转义：统一正斜杠，冒号转义 `\:`，单引号转义 `\'`；
 * 结果用于 `fontsdir='...'` 单引号包裹内（Windows `C:\a\b` → `C\:/a/b`）。
 */
export function escapeFilterPath(value: string): string {
  return String(value || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
}

/**
 * 字幕滤镜参数：SRT 补默认样式，ASS 原样。
 * `fontsDir`（数据包字体目录，`<programRoot>/font_style_presets/fonts`）非空时追加
 * `fontsdir='...'`，libass 才能在预设库目录里找到 Fontname 对应的数据包字体。
 */
export function subtitleFilter(subName: string, fontsDir?: string): string {
  const base = subName.toLowerCase().endsWith('.srt')
    ? `subtitles=${subName}:force_style='${SRT_FORCE_STYLE}'`
    : `subtitles=${subName}`
  return fontsDir ? `${base}:fontsdir='${escapeFilterPath(fontsDir)}'` : base
}

/**
 * burn：视频重编码；字幕只写临时目录内的安全相对文件名。
 * `subName` 形如 `sub.srt`（调用方已把字幕复制进 workdir 并以其为 cwd）。
 *
 * 编码参数走 `DEFAULT_BURN_PROFILE`（见上），不再固定 crf 18 —— 那档会把已压
 * 过的源撑成 2~4 倍。`profile` 可覆盖，但 UI 目前不暴露，属于后端预留。
 */
export function buildBurnArgv(
  ffmpeg: string,
  video: string,
  subName: string,
  output: string,
  profile: BurnProfileInput | BurnProfile = DEFAULT_BURN_PROFILE,
  fontsDir?: string
): string[] {
  // 这里再归一化一次是幂等的：调用方（compose-native）已归一化，直接构造 argv
  // 的调用方（测试 / 未来的 CLI）则可能传原始输入。非法值会抛错，不静默降级。
  const resolved = normalizeBurnProfile(profile)
  const argv = [
    ffmpeg,
    '-y',
    '-hide_banner',
    '-nostdin',
    '-progress',
    'pipe:1',
    '-nostats',
    // 自动硬解加速 4K/HEVC 源解码；CPU 字幕滤镜需要系统内存帧时 FFmpeg 会自动回传。
    '-hwaccel',
    'auto',
    '-i',
    video,
    '-vf',
    subtitleFilter(subName, fontsDir),
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    ...burnCodecArgs(resolved),
    '-c:a',
    'copy'
  ]
  // movflags 是 mp4/mov 复用器的私有选项，给 mkv 会报「未使用」告警，按容器分支。
  if (output.toLowerCase().endsWith('.mp4')) argv.push('-movflags', '+faststart')
  argv.push(output)
  return argv
}

export interface SoftPackArgvInput {
  ffmpeg: string
  video: string
  audio?: string | null
  subtitle: string
  subType: MergeSubType
  container: 'mp4' | 'mkv'
  output: string
}

/** 非硬烧（soft / mkv）封装：始终 -c:v copy；mkv 用 srt/ass 原生轨，mp4 用 mov_text。 */
export function buildSoftPackArgv(input: SoftPackArgvInput): string[] {
  const { ffmpeg, video, audio, subtitle, subType, container, output } = input
  const outExt = path.extname(output).toLowerCase()
  if (container === 'mp4' && outExt !== '.mp4') {
    throw new Error('容器 mp4 的输出文件必须以 .mp4 结尾')
  }
  if (container === 'mkv' && outExt !== '.mkv') {
    throw new Error('容器 mkv 的输出文件必须以 .mkv 结尾')
  }
  if (container === 'mp4' && subType === 'ass') {
    throw new Error('ASS 字幕不能用 mov_text 封装进 MP4，请输出 .mkv')
  }
  const args: string[] = [
    ffmpeg, '-y', '-hide_banner', '-nostdin',
    '-progress', 'pipe:1', '-nostats',
    '-i', video
  ]
  if (audio) args.push('-i', audio)
  args.push('-i', subtitle, '-map', '0:v:0')
  if (audio) args.push('-map', '1:a:0', '-map', '2:s:0')
  else args.push('-map', '0:a?', '-map', '1:s:0')
  args.push('-c:v', 'copy')
  if (audio && !audio.toLowerCase().endsWith('.m4a')) {
    args.push('-c:a', 'aac', '-b:a', '192k')
  } else {
    args.push('-c:a', 'copy')
  }
  const subCodec = container === 'mkv' ? (subType === 'ass' ? 'ass' : 'srt') : 'mov_text'
  args.push('-c:s', subCodec)
  if (container === 'mp4') args.push('-metadata:s:s:0', 'language=chi', '-movflags', '+faststart')
  args.push(output)
  return args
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
  /** 仅 ass+burn / reencodeVideo 分支生效：压缩配方（不传则用默认配方）。 */
  burnProfile?: BurnProfileInput | BurnProfile
  /** ASS 硬烧时 libass 的字体搜索目录（数据包字体目录；缺省不追加 fontsdir）。 */
  fontsDir?: string
}

/**
 * 带独立音轨：照 `merge_pair` 的四条分支。
 * 不支持的组合返回 null —— 调用方必须报错，不得静默降级成无字幕。
 */
export function buildMergeArgv(input: MergeArgvInput): string[] | null {
  const { ffmpeg, video, audio, subtitle, subType, audioType, assMode, output, reencodeVideo = false, burnProfile, fontsDir } = input
  const resolvedBurn = normalizeBurnProfile(burnProfile ?? DEFAULT_BURN_PROFILE)
  const audioCodec = audioType === 'm4a' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']
  const videoCodec = reencodeVideo ? burnCodecArgs(resolvedBurn) : ['-c:v', 'copy']

  // 无字幕
  if (!subtitle) {
    return [
      ffmpeg, '-y',
      '-hide_banner',
      '-nostdin',
      '-progress', 'pipe:1',
      '-nostats',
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
      '-hide_banner',
      '-nostdin',
      '-progress', 'pipe:1',
      '-nostats',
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
    const clean = escapeFilterPath(resolvePathLike(subtitle))
    const fontsPart = fontsDir ? `:fontsdir='${escapeFilterPath(fontsDir)}'` : ''
    return [
      ffmpeg, '-y',
      '-hide_banner',
      '-nostdin',
      '-progress', 'pipe:1',
      '-nostats',
      '-hwaccel', 'auto',
      '-i', video,
      '-i', audio,
      '-vf', `subtitles='${clean}'${fontsPart}`,
      ...burnCodecArgs(resolvedBurn),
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
  const isWinLike = process.platform !== 'win32' && (/^[A-Za-z]:[\\/]/.test(video) || video.includes('\\'))
  const impl = isWinLike ? path.win32 : path
  const stem = impl.basename(video, impl.extname(video))
  return `${stem}.composed${mode === 'mkv' ? '.mkv' : '.mp4'}`
}

/** 解析路径：Linux 单测/CI 收到 `D:\...` 这类 Windows 绝对路径时仍按 win32 语义解析。 */
function resolvePathLike(value: string): string {
  if (process.platform !== 'win32' && (/^[A-Za-z]:[\\/]/.test(value) || value.includes('\\'))) {
    return path.win32.resolve(value)
  }
  return path.resolve(value)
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
