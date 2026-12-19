// @version 4.24.0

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
  LogScope,
  MediaServiceError,
  MergeItemDto,
  MergeResultDto,
  MergeRunOptions,
  MergeRunResult
} from '../../shared/types'
import {
  buildMergeArgv,
  finalMergeOutput,
  getBaseName,
  pairMedia,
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
