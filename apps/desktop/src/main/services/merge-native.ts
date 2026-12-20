
/**
 * 音画合并原生执行器（去 Python）。
 *
 * 分层照源仓 `features/_media_service.py:_op_merge_run`：
 *   前置校验 → 自动扫描配对 / 手动实测编码 → 建输出目录 → 逐对合并
 *   （缺文件记 none 不中断；手动模式首败以 H.264 重编码重试一次；自动模式不重试）
 *   → 时长截短 warning → 三态 DTO（ok / partial / failed）。
 *
 * 纯函数（扫描 / 配对 / 命名 / 字幕归一 / argv）在 merge-core.ts；本模块只负责
 * spawn ffmpeg/ffprobe、落盘校验与结果组装。日志 scope 固定 `download`，进度 label「合并」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  MediaServiceError,
  MergeItemDto,
  MergePreviewDto,
  MergePreviewItemDto,
  MergePreviewMediaDto,
  MergePreviewResult,
  MergeResultDto,
  MergeRunOptions,
  MergeRunResult
} from '../../shared/contracts/media'
import {
  buildMergeArgv,
  DURATION_THRESHOLD,
  finalMergeOutput,
  getBaseName,
  pairMedia,
  planMergeExecution,
  resolveSubtitle,
  scanMediaDir,
  uniqueMergeOutput,
  validateMergeOptions,
  type AssMode,
  type MergeAudioType,
  type MergePairRow
} from './merge-core'
import { resolveFfmpeg, resolveFfprobe } from './ffmpeg'
import { presetsDir } from './font-presets'

/** 数据包字体目录（存在才返回；缺省字幕硬烧不追加 fontsdir）。 */
function presetFontsDir(): string | undefined {
  const dir = path.join(presetsDir(), 'fonts')
  return fs.existsSync(dir) ? dir : undefined
}

const MEDIA_SCOPE: LogScope = 'download'

export interface MergeNativeDeps {
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  /** 覆盖 ffmpeg 路径（测试注入）。 */
  ffmpeg?: string
  /** 覆盖 ffprobe 路径（测试注入）。 */
  ffprobe?: string
}

interface ProcRunResult {
  code: number | null
  stdout: string
  stderr: string
}

function existsFile(target: string): boolean {
  try {
    return Boolean(target) && fs.existsSync(target)
  } catch {
    return false
  }
}

/** 带目录分隔符的命令必须真实存在；裸命令名交给 PATH 解析（spawn 失败由单条合并失败体现）。 */
function resolvable(cmd: string): boolean {
  if (!cmd) return false
  if (cmd.includes(path.sep) || cmd.includes('/')) return existsFile(cmd)
  return true
}

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile()
  } catch {
    return false
  }
}

function normCase(p: string): string {
  return path.normalize(p).toLowerCase()
}

/** 多行错误取最后一行截断 200 字（对齐 `_brief`）。 */
function brief(text: unknown, limit = 200): string {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return (lines[lines.length - 1] ?? String(text ?? '')).slice(0, limit)
}

function run(cmd: string, args: string[]): Promise<ProcRunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      resolve({ code: null, stdout, stderr: stderr + `\n${error.message}` })
    })
    child.on('close', (code) => {
      resolve({ code, stdout, stderr })
    })
  })
}

/** 时长探测（对齐 media.get_duration）：失败返回 0.0。 */
async function probeDuration(file: string, ffprobe: string): Promise<number> {
  try {
    const result = await run(ffprobe, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'csv=p=0',
      file
    ])
    const value = parseFloat((result.stdout || '').trim() || '0')
    return Number.isNaN(value) ? 0.0 : value
  } catch {
    return 0.0
  }
}

/** 首个音频流编码名（小写；失败返回 ''），对齐 probe_audio_codec。 */
async function probeAudioCodec(file: string, ffprobe: string): Promise<string> {
  try {
    const result = await run(ffprobe, [
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      file
    ])
    return (result.stdout || '').trim().toLowerCase()
  } catch {
    return ''
  }
}

function failure(code: string, message: string, detail: string | null, retryable = false): MergeRunResult {
  return {
    ok: false,
    status: 'failed',
    result: null,
    error: { code, message, detail, retryable }
  }
}

function makeItem(row: MergePairRow, output: string | null, ok: boolean, mode: MergeItemDto['mode'],
  durationSec: number | null, size: number | null, error: string | null): MergeItemDto {
  return {
    video: row.video,
    audio: row.audio,
    subtitle: row.sub,
    subtitleType: row.subType,
    output,
    ok,
    mode,
    durationSec,
    size,
    error
  }
}

export async function runMergeNative(options: MergeRunOptions, deps: MergeNativeDeps = {}): Promise<MergeRunResult> {
  const validation = validateMergeOptions(options)
  if (!validation.ok) {
    return failure('invalid-request', validation.message, null, false)
  }

  const ffmpegPath = deps.ffmpeg || resolveFfmpeg()
  const ffprobePath = deps.ffprobe || resolveFfprobe()
  if (!resolvable(ffmpegPath) || !resolvable(ffprobePath)) {
    return failure('engine-unavailable', `ffmpeg 不可用：${ffmpegPath} / ${ffprobePath}`, null, false)
  }

  const mode = options.mode === 'manual' ? 'manual' : 'auto'
  const assMode: AssMode = options.assMode === 'mkv' || options.assMode === 'ignore' ? options.assMode : 'burn'
  const warnings: string[] = []
  const onLog = deps.onLog
  const onProgress = deps.onProgress

  const log = (text: string, level: LogLevel): void => {
    onLog?.(MEDIA_SCOPE, text, level)
  }
  const progress = (idx: number, total: number): void => {
    const current = Math.max(0, Math.trunc(idx))
    const safeTotal = Math.max(1, Math.trunc(total))
    const pct = Math.max(0, Math.min(100, Math.round((current * 100) / safeTotal)))
    onProgress?.(MEDIA_SCOPE, '合并', pct)
  }

  const rows: MergePairRow[] = []
  let outDir: string

  if (mode === 'auto') {
    const inputDir = (options.inputDir || '').trim()
    if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
      return failure('not-found', `输入目录不存在：${inputDir}`, null, false)
    }
    log(`扫描目录：${inputDir}`, 'dim')

    const scanned = scanMediaDir(inputDir)
    if (scanned.videos.length === 0) {
      return failure('merge-failed', '目录中没有可合并的视频文件。', null, false)
    }
    if (scanned.m4as.length === 0 && scanned.webas.length === 0) {
      return failure('merge-failed', '目录中没有 m4a/weba 音频文件，无法配对。', null, false)
    }

    const paired = pairMedia(
      scanned.videos,
      scanned.m4as,
      scanned.webas,
      scanned.srts,
      scanned.asss,
      (p) => probeDurationSync(p, ffprobePath)
    )

    const selection = new Set((options.selection || []).filter((s) => s && s.trim()).map((s) => normCase(s)))
    let toMerge: MergePairRow[]
    if (selection.size > 0) {
      toMerge = paired.pairs.filter((r) => selection.has(normCase(r.video)))
      if (toMerge.length === 0) {
        return failure('merge-failed', '选中的视频没有可合并的配对。', null, false)
      }
    } else if (options.force === true) {
      toMerge = paired.pairs
    } else {
      toMerge = paired.pairs.filter((r) => r.matchType === 'perfect' || r.matchType === 'duration')
      if (toMerge.length === 0) {
        return failure('merge-failed', '没有符合条件的音视频配对（可尝试 force=true）。', null, false)
      }
    }

    outDir = (options.outDir || '').trim() || path.join(inputDir, '合成结果')
    rows.push(...toMerge)
  } else {
    const pairs = options.pairs || []
    let firstVideo: string | null = null
    for (const pr of pairs) {
      const base = getBaseName(pr.video)
      let audioType: MergeAudioType
      const rawType = pr.audioType
      if (rawType === 'm4a' || rawType === 'weba') {
        audioType = rawType
      } else {
        const codec = await probeAudioCodec(pr.audio, ffprobePath)
        audioType = codec === 'aac' ? 'm4a' : 'weba'
        log(
          `${base}: 音频实测编码 ${codec || '未知'} → ${audioType === 'm4a' ? '直接封装' : '转 AAC 192k'}`,
          'dim'
        )
      }
      const resolved = resolveSubtitle(pr.subtitle ?? null, pr.subtitleType ?? null, assMode, base, warnings)
      rows.push({
        video: pr.video,
        audio: pr.audio,
        audioType,
        matchType: 'manual',
        diff: 0.0,
        sub: resolved.sub,
        subType: resolved.subType
      })
      if (firstVideo === null) firstVideo = pr.video
    }
    outDir = (options.outDir || '').trim() || path.dirname(path.resolve(firstVideo || ''))
  }

  try {
    fs.mkdirSync(outDir, { recursive: true })
  } catch (error) {
    return failure('output-conflict', `无法创建输出目录：${brief(error)}`, null, false)
  }

  const items: MergeItemDto[] = []
  let okCount = 0
  let failCount = 0
  let firstError: string | null = null
  const total = rows.length

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx]
    const mp4 = row.video
    const audio = row.audio
    let sub = row.sub
    let st = row.subType
    const base = getBaseName(mp4) || `item${idx + 1}`

    let missing: string | null = null
    if (!isFile(mp4)) missing = '视频文件不存在'
    else if (!isFile(audio)) missing = '音频文件不存在'

    if (missing) {
      failCount += 1
      firstError = firstError || 'ffmpeg 合并失败'
      items.push(makeItem(row, null, false, 'none', null, null, missing))
      log(`[${idx + 1}/${total}] ${base}：${missing}`, 'err')
      progress(idx + 1, total)
      continue
    }

    log(`[${idx + 1}/${total}] ${base}`, 'info')
    const outPath = uniqueMergeOutput(outDir, base, existsFile)

    if (row.audioType === 'weba') {
      warnings.push(`${base}: weba → AAC 192k`)
    }
    if (st === 'ass' && assMode === 'ignore') {
      sub = null
      st = null
    }

    let retried = false
    let err: string | null = null
    let ok = false
    let finalOut: string | null = null

    try {
      const fontsDir = presetFontsDir()
      const firstArgv = buildMergeArgv({
        ffmpeg: ffmpegPath,
        video: mp4,
        audio,
        audioType: row.audioType,
        subtitle: sub,
        subType: st,
        assMode,
        output: outPath,
        fontsDir
      })
      if (firstArgv === null) {
        ok = false
        finalOut = null
      } else {
        const input = { ffmpeg: ffmpegPath, video: mp4, audio, audioType: row.audioType, subtitle: sub, subType: st, assMode, output: outPath, fontsDir }
        const first = await run(firstArgv[0], patchBurnArgv(firstArgv).slice(1))
        ok = first.code === 0
        finalOut = finalMergeOutput(input)
        if (!ok && mode === 'manual') {
          // 手动路径独有：首次 copy 失败 → H.264 重编码重试一次；自动模式不重试。
          log('[信息] 首次封装失败，改用 H.264 重编码重试…', 'dim')
          retried = true
          const retryArgv = buildMergeArgv({ ...input, reencodeVideo: true })
          if (retryArgv !== null) {
            const retry = await run(retryArgv[0], patchBurnArgv(retryArgv).slice(1))
            ok = retry.code === 0
            finalOut = finalMergeOutput(input)
          }
        }
      }
    } catch (error) {
      ok = false
      finalOut = null
      err = `ffmpeg 合并异常：${brief(error)}`
    }

    let size: number | null = null
    let durationSec: number | null = null
    let modeUsed: MergeItemDto['mode'] = 'none'

    if (ok && finalOut && isFile(finalOut) && fs.statSync(finalOut).size > 0) {
      if (sub && st === 'ass' && assMode === 'burn') modeUsed = 'burn'
      else if (sub && st === 'ass' && assMode === 'mkv') modeUsed = 'mkv'
      else if (retried) modeUsed = 'reencode'
      else modeUsed = 'copy'

      okCount += 1
      size = fs.statSync(finalOut).size
      const dur = await probeDuration(finalOut, ffprobePath)
      durationSec = dur && dur > 0 ? Math.round(dur * 1000) / 1000 : null
      const srcDur = await probeDuration(mp4, ffprobePath)
      if (durationSec !== null && srcDur && srcDur - dur > 3.0) {
        warnings.push(
          `${base}: 产物时长 ${dur.toFixed(2)}s 比源 ${srcDur.toFixed(2)}s 短 ${(srcDur - dur).toFixed(2)}s` +
          '（-shortest 截短，常见于字幕流短于正片）'
        )
      }
      items.push(makeItem({ ...row, sub, subType: st }, finalOut, true, modeUsed, durationSec, size, null))
      log(`     [OK] ${(size / 1048576).toFixed(1)} MB`, 'ok')
    } else {
      failCount += 1
      err = err || (`ffmpeg 合并失败` + (retried ? '（copy 与 H.264 重编码均失败）' : ''))
      firstError = firstError || err
      items.push(makeItem({ ...row, sub, subType: st }, null, false, 'none', null, null, err))
      log('     [X] 失败', 'err')
    }
    progress(idx + 1, total)
  }

  // warning 去重保序（dict.fromkeys 口径）。
  const dedupWarnings = Array.from(new Set(warnings))
  const result: MergeResultDto = {
    mode,
    outDir,
    okCount,
    failCount,
    items,
    warnings: dedupWarnings
  }

  if (okCount === 0) {
    return failure('merge-failed', '全部配对均合并失败。', firstError, false)
  }
  if (failCount > 0) {
    const error: MediaServiceError = {
      code: 'partial',
      message: `${failCount}/${total} 对合并失败，已产出的文件保留。`,
      detail: firstError,
      retryable: false,
      partialOutput: true
    }
    return { ok: false, status: 'partial', result, error }
  }

  log(`合并完成：成功 ${okCount} / 失败 ${failCount}`, 'ok')
  return { ok: true, status: 'ok', result, error: null }
}

/**
 * burn 分支执行期补丁：Windows ffmpeg 的 subtitles 滤镜会把盘符冒号当成选项分隔符，
 * 需把 `C:/...` 写成 `C\:/...`。argv 构造（merge-core）仍与 Python merge_pair 逐字节一致，
 * 仅在 spawn 前对滤镜串追加冒号转义（Python 原写法在本机 ffmpeg 同样打不开产物）。
 */
function patchBurnArgv(argv: string[]): string[] {
  return argv.map((arg) => {
    if (!arg.startsWith("subtitles='")) return arg
    return arg.replace(/^subtitles='([A-Za-z]):/, "subtitles='$1\\:")
  })
}

/**
 * 同步时长探测：自动配对阶段 pairMedia 的 durationOf 是同步回调；
 * spawnSync 取时长，语义对齐 get_duration（失败 0.0）。
 */
function probeDurationSync(file: string, ffprobe: string): number {
  try {
    const result = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], {
      windowsHide: true,
      encoding: 'utf8'
    })
    const value = parseFloat(((result.stdout || '') as string).trim() || '0')
    return Number.isNaN(value) ? 0.0 : value
  } catch {
    return 0.0
  }
}

/* ------------------------------------------------------------------ *
 * merge:preview（只读配对预览；不创建目录、不写文件、不 spawn ffmpeg）
 * ------------------------------------------------------------------ */

/** 预览探测的有界并发（同一文件只探测一次）。 */
export const MERGE_PREVIEW_PROBE_CONCURRENCY = 4

interface MergeProbeSummary {
  probeOk: boolean
  hasVideo: boolean
  hasAudio: boolean
  videoCodec: string | null
  audioCodec: string | null
  durationSec: number | null
  bitrateKbps: number | null
  sizeBytes: number | null
}

function previewFailure(
  code: string,
  message: string,
  detail: string | null = null,
  retryable = false
): MergePreviewResult {
  return {
    ok: false,
    status: 'failed',
    result: null,
    error: { code, message, detail, retryable }
  }
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function finitePositive(value: unknown): number | null {
  const num = typeof value === 'number' ? value : parseFloat(String(value ?? ''))
  return Number.isFinite(num) && num > 0 ? num : null
}

/** 用一条 ffprobe JSON 调用同时拿时长 / 编码 / 码率 / 流存在性；失败不抛错。 */
async function probeMediaSummary(file: string, ffprobe: string): Promise<MergeProbeSummary> {
  let sizeBytes: number | null = null
  try {
    const stat = fs.statSync(file)
    sizeBytes = stat.isFile() ? stat.size : null
  } catch {
    sizeBytes = null
  }
  const empty: MergeProbeSummary = {
    probeOk: false,
    hasVideo: false,
    hasAudio: false,
    videoCodec: null,
    audioCodec: null,
    durationSec: null,
    bitrateKbps: null,
    sizeBytes
  }
  if (sizeBytes === null) return empty
  const result = await run(ffprobe, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    file
  ])
  if (result.code !== 0) return empty
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(result.stdout || '') as Record<string, unknown>
  } catch {
    return empty
  }
  if (!parsed || typeof parsed !== 'object') return empty
  const streams = Array.isArray(parsed.streams)
    ? (parsed.streams as Array<Record<string, unknown>>)
    : []
  const format = (parsed.format && typeof parsed.format === 'object'
    ? parsed.format
    : {}) as Record<string, unknown>
  const videoStream = streams.find((stream) => stream.codec_type === 'video')
  const audioStream = streams.find((stream) => stream.codec_type === 'audio')
  const videoCodec =
    typeof videoStream?.codec_name === 'string' && videoStream.codec_name
      ? videoStream.codec_name.toLowerCase()
      : null
  const audioCodec =
    typeof audioStream?.codec_name === 'string' && audioStream.codec_name
      ? audioStream.codec_name.toLowerCase()
      : null

  const durationRaw =
    finitePositive(format.duration) ??
    finitePositive(videoStream?.duration) ??
    finitePositive(audioStream?.duration) ??
    finitePositive(streams[0]?.duration)
  const bitrateRaw =
    finitePositive(format.bit_rate) ??
    finitePositive(videoStream?.bit_rate) ??
    finitePositive(audioStream?.bit_rate)
  return {
    probeOk: true,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    videoCodec,
    audioCodec,
    durationSec: durationRaw !== null ? round3(durationRaw) : null,
    bitrateKbps: bitrateRaw !== null ? Math.round(bitrateRaw / 1000) : null,
    sizeBytes
  }
}

function toPreviewMedia(
  file: string,
  summary: MergeProbeSummary,
  role: 'video' | 'audio'
): MergePreviewMediaDto {
  const exists = isFile(file)
  return {
    path: file,
    exists,
    probeOk: exists ? summary.probeOk : false,
    hasStream: exists ? (role === 'video' ? summary.hasVideo : summary.hasAudio) : false,
    durationSec: exists ? summary.durationSec : null,
    codec: exists ? (role === 'video' ? summary.videoCodec : summary.audioCodec) : null,
    bitrateKbps: exists ? summary.bitrateKbps : null,
    sizeBytes: exists ? summary.sizeBytes : null
  }
}

async function mapLimit<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return
  let next = 0
  const width = Math.max(1, Math.min(limit, items.length))
  const runners = Array.from({ length: width }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      await worker(items[index])
    }
  })
  await Promise.all(runners)
}

interface PreviewRowInput {
  row: MergePairRow
  base: string
  /** 手动模式：字幕输入原值（用于判断「提供了但被忽略」）。 */
  initialWarnings: string[]
  manual: boolean
}

/**
 * 合并配对预览：与 merge-run 共用校验、扫描、配对、字幕归一与输出命名口径，
 * 但只做 ffprobe 探测（有界并发 4），不创建目录、不写文件、不调用 ffmpeg。
 */
export async function previewMergeNative(
  options: MergeRunOptions,
  deps: MergeNativeDeps = {}
): Promise<MergePreviewResult> {
  const validation = validateMergeOptions(options)
  if (!validation.ok) return previewFailure('invalid-request', validation.message)

  const ffprobePath = deps.ffprobe || resolveFfprobe()
  if (!resolvable(ffprobePath)) {
    return previewFailure('engine-unavailable', `ffprobe 不可用：${ffprobePath}，无法生成配对预览。`)
  }

  const mode = options.mode === 'manual' ? 'manual' : 'auto'
  const assMode: AssMode = options.assMode === 'mkv' || options.assMode === 'ignore' ? options.assMode : 'burn'
  const globalWarnings: string[] = []
  const probeCache = new Map<string, MergeProbeSummary>()

  const probeFiles = async (files: string[]): Promise<void> => {
    const unique: string[] = []
    const seen = new Set<string>()
    for (const file of files) {
      const key = normCase(file)
      if (!file || seen.has(key) || probeCache.has(key)) continue
      seen.add(key)
      unique.push(file)
    }
    await mapLimit(unique, MERGE_PREVIEW_PROBE_CONCURRENCY, async (file) => {
      probeCache.set(normCase(file), await probeMediaSummary(file, ffprobePath))
    })
  }
  const summaryOf = (file: string): MergeProbeSummary => {
    return (
      probeCache.get(normCase(file)) ?? {
        probeOk: false,
        hasVideo: false,
        hasAudio: false,
        videoCodec: null,
        audioCodec: null,
        durationSec: null,
        bitrateKbps: null,
        sizeBytes: null
      }
    )
  }

  const inputs: PreviewRowInput[] = []
  let outDir = ''
  let unpairedVideos = 0
  let unpairedAudios = 0
  let skipped = 0

  if (mode === 'auto') {
    const inputDir = (options.inputDir || '').trim()
    if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
      return previewFailure('not-found', `输入目录不存在：${inputDir}`)
    }
    const scanned = scanMediaDir(inputDir)
    if (scanned.videos.length === 0) {
      return previewFailure('merge-failed', '目录中没有可合并的视频文件。')
    }
    if (scanned.m4as.length === 0 && scanned.webas.length === 0) {
      return previewFailure('merge-failed', '目录中没有 m4a/weba 音频文件，无法配对。')
    }

    await probeFiles([...scanned.videos, ...scanned.m4as, ...scanned.webas])

    const paired = pairMedia(
      scanned.videos,
      scanned.m4as,
      scanned.webas,
      scanned.srts,
      scanned.asss,
      (file) => summaryOf(file).durationSec ?? 0.0
    )

    const selection = new Set(
      (options.selection || []).filter((s) => s && s.trim()).map((s) => normCase(s))
    )
    let toMerge: MergePairRow[]
    if (selection.size > 0) {
      toMerge = paired.pairs.filter((row) => selection.has(normCase(row.video)))
      if (toMerge.length === 0) {
        return previewFailure('merge-failed', '选中的视频没有可合并的配对。')
      }
      skipped = paired.pairs.length - toMerge.length
    } else if (options.force === true) {
      toMerge = paired.pairs
    } else {
      toMerge = paired.pairs.filter((row) => row.matchType === 'perfect' || row.matchType === 'duration')
      if (toMerge.length === 0) {
        return previewFailure('merge-failed', '没有符合条件的音视频配对（可尝试 force=true）。')
      }
      skipped = paired.pairs.length - toMerge.length
    }

    if (skipped > 0) {
      const skippedNames = paired.pairs
        .filter((row) => !toMerge.includes(row))
        .slice(0, 5)
        .map((row) => getBaseName(row.video))
      globalWarnings.push(
        `未启用强制合成：跳过 ${skipped} 对仅同名/未选中配对` +
        (skippedNames.length > 0 ? `（${skippedNames.join('、')}${skipped > skippedNames.length ? ' 等' : ''}）` : '')
      )
    }

    for (const row of toMerge) {
      inputs.push({ row, base: getBaseName(row.video), initialWarnings: [], manual: false })
    }

    const usedVideos = new Set(paired.pairs.map((row) => normCase(row.video)))
    const usedAudios = new Set(paired.pairs.map((row) => normCase(row.audio)))
    unpairedVideos = scanned.videos.filter((file) => !usedVideos.has(normCase(file))).length
    unpairedAudios = [...scanned.m4as, ...scanned.webas].filter((file) => !usedAudios.has(normCase(file))).length
    outDir = (options.outDir || '').trim() || path.join(inputDir, '合成结果')
  } else {
    const pairs = options.pairs || []
    await probeFiles(pairs.flatMap((pair) => [pair.video, pair.audio]))
    let firstVideo: string | null = null
    for (const pair of pairs) {
      const base = getBaseName(pair.video)
      const initialWarnings: string[] = []
      let audioType: MergeAudioType
      const rawType = pair.audioType
      if (rawType === 'm4a' || rawType === 'weba') {
        audioType = rawType
      } else {
        const codec = summaryOf(pair.audio).audioCodec
        audioType = codec === 'aac' ? 'm4a' : 'weba'
        initialWarnings.push(
          codec === 'aac'
            ? '音频实测编码 aac：直接封装（-c:a copy）'
            : `音频实测编码 ${codec || '未知'} 非 AAC：将转码 AAC 192k`
        )
      }
      const resolved = resolveSubtitle(pair.subtitle ?? null, pair.subtitleType ?? null, assMode, base, initialWarnings)
      const videoSummary = summaryOf(pair.video)
      const audioSummary = summaryOf(pair.audio)
      const bothKnown = videoSummary.durationSec !== null && audioSummary.durationSec !== null
      const diff = bothKnown
        ? Math.abs((videoSummary.durationSec as number) - (audioSummary.durationSec as number))
        : 0.0
      inputs.push({
        row: {
          video: pair.video,
          audio: pair.audio,
          audioType,
          matchType: 'manual',
          diff,
          sub: resolved.sub,
          subType: resolved.subType
        },
        base,
        initialWarnings,
        manual: true
      })
      if (firstVideo === null) firstVideo = pair.video
    }
    outDir = (options.outDir || '').trim() || path.dirname(path.resolve(firstVideo || ''))
  }

  const plannedOutputs = new Set<string>()
  const plannedExists = (candidate: string): boolean => {
    if (existsFile(candidate) || plannedOutputs.has(normCase(candidate))) return true
    const mkvCandidate = candidate.replace(/\.mp4$/i, '.mkv')
    return mkvCandidate !== candidate && plannedOutputs.has(normCase(mkvCandidate))
  }

  const items: MergePreviewItemDto[] = []
  let readyCount = 0
  let warnCount = 0
  let blockedCount = 0
  let estimatedDurationSec = 0

  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]
    const { row } = input
    const warnings = [...input.initialWarnings]
    const blockedReasons: string[] = []
    const videoSummary = summaryOf(row.video)
    const audioSummary = summaryOf(row.audio)
    const videoMedia = toPreviewMedia(row.video, videoSummary, 'video')
    const audioMedia = toPreviewMedia(row.audio, audioSummary, 'audio')

    if (!videoMedia.exists) blockedReasons.push('视频文件不存在')
    else if (!videoMedia.probeOk) warnings.push('视频探测失败：无法读取时长/编码，实际合并可能失败')
    else if (!videoMedia.hasStream) blockedReasons.push('视频文件不包含可识别的视频轨')

    if (!audioMedia.exists) blockedReasons.push('音频文件不存在')
    else if (!audioMedia.probeOk) warnings.push('音频探测失败：无法确认音轨/时长，实际合并可能失败')
    else if (!audioMedia.hasStream) blockedReasons.push('音频文件不包含可识别的音轨')

    const durationDiffSec =
      videoMedia.durationSec !== null && audioMedia.durationSec !== null
        ? round3(Math.abs(videoMedia.durationSec - audioMedia.durationSec))
        : null
    if (durationDiffSec !== null && durationDiffSec > DURATION_THRESHOLD) {
      warnings.push(`视频与音频时长差 ${durationDiffSec.toFixed(2)}s（超过 ${DURATION_THRESHOLD.toFixed(1)}s）`)
    }
    if (row.matchType === 'duration') {
      warnings.push('按时长自动配对（非同名文件），请确认音画对应关系')
    } else if (row.matchType === 'name_only') {
      warnings.push('仅同名配对但时长差超过阈值（已启用强制合成）')
    }

    if (row.audioType === 'weba') {
      warnings.push('weba 音频：将转码为 AAC 192k')
    }
    if (input.manual) {
      warnings.push('copy 封装失败时手动模式会自动改用 H.264 重编码重试一次')
    }

    let subtitleMode: MergePreviewItemDto['subtitleMode'] = 'none'
    if (row.sub && row.subType === 'srt') {
      subtitleMode = 'soft'
      warnings.push('SRT 软字幕 + -shortest：正片可能按较短字幕/音轨截短')
    } else if (row.sub && row.subType === 'ass') {
      if (assMode === 'burn') {
        subtitleMode = 'burn'
        warnings.push('ASS 硬字幕烧录：视频将 libx264 CRF18 重编码（耗时较长）')
      } else if (assMode === 'mkv') {
        subtitleMode = 'mkv'
        warnings.push('ASS 封装 MKV：视频流 copy，输出容器改为 .mkv')
      }
    }

    let output: string | null = null
    let outputMode: MergePreviewItemDto['outputMode'] = 'none'
    if (blockedReasons.length === 0) {
      const mp4Out = uniqueMergeOutput(outDir, input.base || `item${index + 1}`, plannedExists)
      const plan = planMergeExecution({
        ffmpeg: 'ffmpeg',
        video: row.video,
        audio: row.audio,
        audioType: row.audioType,
        subtitle: row.sub,
        subType: row.subType,
        assMode,
        output: mp4Out
      })
      output = plan.output
      outputMode = plan.mode
      if (!output || outputMode === 'none') {
        blockedReasons.push('当前字幕处理方式不会生成输出')
        output = null
        outputMode = 'none'
      } else {
        if (existsFile(output)) {
          warnings.push(`输出文件已存在，实际合并将覆盖：${output}`)
        }
        plannedOutputs.add(normCase(output))
      }
    }

    const status =
      blockedReasons.length > 0 ? 'blocked' : warnings.length > 0 ? 'warn' : 'ready'
    if (status === 'blocked') blockedCount += 1
    else if (status === 'warn') warnCount += 1
    else readyCount += 1

    if (status !== 'blocked') {
      const vDur = videoMedia.durationSec
      const aDur = audioMedia.durationSec
      const estimate =
        vDur !== null && aDur !== null
          ? Math.min(vDur, aDur)
          : vDur !== null
            ? vDur
            : aDur !== null
              ? aDur
              : 0
      estimatedDurationSec += estimate
    }

    items.push({
      index: index + 1,
      base: input.base || `item${index + 1}`,
      video: videoMedia,
      audio: audioMedia,
      audioType: row.audioType,
      matchType: row.matchType,
      durationDiffSec,
      subtitle: row.sub,
      subtitleType: row.subType,
      subtitleMode,
      output,
      outputMode,
      status,
      warnings,
      blockedReasons
    })
  }

  if (unpairedVideos > 0 || unpairedAudios > 0) {
    globalWarnings.push(
      `存在未配对媒体：视频 ${unpairedVideos} 个 / 音频 ${unpairedAudios} 个（不会参与合并）`
    )
  }

  const preview: MergePreviewDto = {
    mode,
    outDir,
    items,
    summary: {
      total: items.length,
      executable: items.length - blockedCount,
      ready: readyCount,
      warn: warnCount,
      blocked: blockedCount,
      skipped,
      unpairedVideos,
      unpairedAudios,
      estimatedDurationSec: round3(estimatedDurationSec),
      warnings: globalWarnings
    }
  }
  return { ok: true, status: 'ok', result: preview, error: null }
}
