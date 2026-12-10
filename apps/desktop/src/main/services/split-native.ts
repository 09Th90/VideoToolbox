// @version 4.22.5

/**
 * 视频切片原生执行器（去 Python）。
 *
 * 分层照源仓：
 * - `features/split/video_split.py`：probe_media / verify_segment / split_video
 *   （copy→mkv 兜底→encode 的尝试顺序、逐段校验、失败段删除且不进 outputs）；
 * - `features/_media_service.py:_op_split_run`：错误映射（not-found / unreadable /
 *   invalid-request / split-failed / partial）、默认输出目录、DTO 组装。
 *
 * 纯函数在 split-core.ts；本文件只负责 ffprobe/ffmpeg 进程、文件落盘与回调。
 * 日志 scope 固定 `download`（ADR D11），进度 label 形如「切片 NN%」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import * as electron from 'electron'

import {
  SplitInputError,
  buildCopyArgv,
  buildEncodeArgv,
  hms,
  planSplit,
  stamp,
  targetExt,
  uniquePath,
  type MediaInfo,
  type SplitPlan
} from './split-core'
import { resolveFfmpeg, resolveFfprobe } from './ffmpeg'
import type {
  LogLevel,
  LogScope,
  MediaServiceError,
  SplitFailureDto,
  SplitOutputDto,
  SplitResultDto,
  SplitRunOptions,
  SplitRunResult
} from '../../shared/types'

export type { MediaInfo }

export interface SplitNativeDeps {
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  /** 覆盖 ffmpeg 路径（测试注入）。 */
  ffmpeg?: string
  /** 覆盖 ffprobe 路径（测试注入）。 */
  ffprobe?: string
  /** 覆盖数据根（默认 VT_DATA_ROOT > data_dir.txt > 程序根）。 */
  dataRoot?: string
}

const MEDIA_SCOPE: LogScope = 'download'
const LOG_LEVELS = new Set(['dim', 'info', 'ok', 'warn', 'err'])

function appRoot(): string {
  try {
    const app = electron.app as unknown as { getAppPath?: () => string } | undefined
    const p = app?.getAppPath?.()
    if (p) return p
  } catch {
    /* 非 Electron */
  }
  return process.cwd()
}

/** 与 Python `_data_root` 同口径：VT_DATA_ROOT > data_dir.txt > 程序根。 */
function resolveDataRoot(deps: SplitNativeDeps): string {
  if (deps.dataRoot) return path.resolve(deps.dataRoot)
  const env = (process.env.VT_DATA_ROOT || '').trim().replace(/^"|"$/g, '')
  if (env) return path.resolve(env)
  const pointer = path.join(appRoot(), 'data_dir.txt')
  try {
    if (fs.existsSync(pointer)) {
      const v = fs.readFileSync(pointer, 'utf8').replace(/^\uFEFF/, '').trim().replace(/^"|"$/g, '')
      if (v) return path.resolve(v)
    }
  } catch {
    /* 读不到指针文件就回退程序根 */
  }
  return appRoot()
}

function normalizeLevel(level: string | undefined): LogLevel {
  return level && LOG_LEVELS.has(level) ? (level as LogLevel) : 'info'
}

function log(deps: SplitNativeDeps, text: string, level: LogLevel = 'info'): void {
  deps.onLog?.(MEDIA_SCOPE, text, normalizeLevel(level))
}

function progress(deps: SplitNativeDeps, pct: number): void {
  const value = Math.max(0, Math.min(100, Math.round(Number.isFinite(pct) ? pct : 0)))
  deps.onProgress?.(MEDIA_SCOPE, `切片 ${value}%`, value)
}

/** 取多行错误的最后一行做 detail（对应 Python `_brief`，截断 200）。 */
function brief(text: string, limit = 200): string {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(Boolean)
  return (lines[lines.length - 1] || String(text || '')).slice(0, limit)
}

function failError(
  code: string,
  message: string,
  detail: string | null = null,
  retryable = false,
  partialOutput = false
): MediaServiceError {
  return {
    code,
    message,
    detail,
    retryable,
    ...(partialOutput ? { partialOutput: true } : {})
  }
}

function failedResult(
  code: string,
  message: string,
  detail: string | null = null,
  retryable = false
): SplitRunResult {
  return {
    ok: false,
    status: 'failed',
    result: null,
    error: failError(code, message, detail, retryable)
  }
}

/* ------------------------------------------------------------------ *
 * ffprobe 探测
 * ------------------------------------------------------------------ */

interface ProbeOutcome {
  code: number | null
  stdout: string
  stderr: string
}

function runProbe(ffprobe: string, args: string[]): Promise<ProbeOutcome> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawn(ffprobe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      reject(error as Error)
      return
    }
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => reject(error))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

/** ffprobe 探测：时长 / 视频编码 / 音频编码 / 分辨率 / 是否有音轨。对应 `probe_media`。 */
export async function probeMedia(file: string, deps: SplitNativeDeps = {}): Promise<MediaInfo> {
  const ffprobe = deps.ffprobe || resolveFfprobe()
  let raw: string
  try {
    const outcome = await runProbe(ffprobe, [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=codec_type,codec_name,width,height',
      '-of',
      'json',
      file
    ])
    raw = outcome.stdout
  } catch (error) {
    throw new SplitInputError(`ffprobe 探测失败：${path.basename(file)}（${(error as Error).message}）`)
  }
  let info: { streams?: Array<Record<string, unknown>>; format?: Record<string, unknown> }
  try {
    info = JSON.parse(raw || '{}')
  } catch {
    throw new SplitInputError(`ffprobe 探测失败：${path.basename(file)}（JSON 解析失败）`)
  }
  const streams = Array.isArray(info.streams) ? info.streams : []
  const v = streams.find((s) => s.codec_type === 'video') || {}
  const a = streams.find((s) => s.codec_type === 'audio') || {}
  const durationRaw = info.format?.duration
  const duration = parseFloat(String(durationRaw ?? ''))
  return {
    duration: Number.isNaN(duration) ? 0 : duration,
    vcodec: String(v.codec_name ?? '').toLowerCase(),
    acodec: String(a.codec_name ?? '').toLowerCase(),
    width: parseInt(String(v.width ?? '0'), 10) || 0,
    height: parseInt(String(v.height ?? '0'), 10) || 0,
    hasVideo: Object.keys(v).length > 0,
    hasAudio: Object.keys(a).length > 0
  }
}

/* ------------------------------------------------------------------ *
 * 逐段校验
 * ------------------------------------------------------------------ */

export interface VerifyReport {
  path: string
  issues: string[]
  duration: number
  size?: number
  delta?: number
  ok: boolean
}

interface DecodeCheck {
  argv: string[]
}

function runDecode(argv: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(argv[0], argv.slice(1), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: null, stderr: (error as Error).message })
      return
    }
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => resolve({ code: null, stderr: (error as Error).message }))
    child.on('close', (code) => resolve({ code, stderr }))
  })
}

/**
 * 校验一段产出「能不能正常播」。对应 `verify_segment`：
 * 存在且非空 → 有视频流 → 时长对得上 → 片头/片尾（或全片）送空解码器。
 */
async function verifySegment(
  ffmpeg: string,
  ffprobe: string,
  target: string,
  expectSeconds: number,
  options: { fullDecode: boolean; tol: number | null; head?: number; tail?: number }
): Promise<{ ok: boolean; report: VerifyReport }> {
  const report: VerifyReport = { path: target, issues: [], duration: 0, ok: false }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    report.issues.push('文件不存在')
    return { ok: false, report }
  }
  const size = fs.statSync(target).size
  report.size = size
  if (size < 1024) {
    report.issues.push(`文件过小（${size} 字节），疑似空文件`)
    return { ok: false, report }
  }
  let media: MediaInfo
  try {
    media = await probeMedia(target, { ffprobe })
  } catch (error) {
    report.issues.push((error as Error).message)
    return { ok: false, report }
  }
  report.duration = media.duration
  if (!media.hasVideo) report.issues.push('没有视频流')
  if (media.duration <= 0.2) report.issues.push(`时长异常（${media.duration.toFixed(2)} 秒）`)
  if (expectSeconds && options.tol !== null) {
    const delta = Math.abs(media.duration - expectSeconds)
    report.delta = Math.round(delta * 100) / 100
    if (delta > options.tol) {
      report.issues.push(
        `时长偏差 ${delta.toFixed(2)}s（期望 ${expectSeconds.toFixed(1)}s，实际 ${media.duration.toFixed(1)}s）`
      )
    }
  }

  const checks: DecodeCheck[] = []
  if (options.fullDecode) {
    checks.push({ argv: [ffmpeg, '-v', 'error', '-i', target, '-f', 'null', '-'] })
  } else {
    const head = options.head ?? 3.0
    const tail = options.tail ?? 3.0
    if (head > 0) {
      checks.push({ argv: [ffmpeg, '-v', 'error', '-t', String(head), '-i', target, '-f', 'null', '-'] })
    }
    if (tail > 0) {
      checks.push({ argv: [ffmpeg, '-v', 'error', '-sseof', `-${String(tail)}`, '-i', target, '-f', 'null', '-'] })
    }
  }
  for (const check of checks) {
    let outcome: { code: number | null; stderr: string }
    try {
      outcome = await runDecode(check.argv)
    } catch (error) {
      report.issues.push(`解码抽检异常：${(error as Error).message}`)
      continue
    }
    const err = (outcome.stderr || '').trim()
    if (outcome.code !== 0 || err) {
      const lastLine = err.split(/\r?\n/).filter(Boolean).pop() || ''
      report.issues.push(`解码报错：${lastLine.slice(0, 160)}`)
    }
  }
  report.ok = report.issues.length === 0
  return { ok: report.ok, report }
}

/* ------------------------------------------------------------------ *
 * ffmpeg 执行（进度解析）
 * ------------------------------------------------------------------ */

interface FfmpegOutcome {
  code: number | null
  stderr: string
}

function runFfmpeg(
  argv: string[],
  opts: { total?: number; onPct?: (pct: number) => void }
): Promise<FfmpegOutcome> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(argv[0], argv.slice(1), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stderr: `ffmpeg 启动失败：${(error as Error).message}` })
      return
    }
    let stderr = ''
    let pending = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (!opts.onPct) return
      pending += text
      let idx = pending.indexOf('\n')
      while (idx >= 0) {
        const line = pending.slice(0, idx).replace(/\r$/, '')
        pending = pending.slice(idx + 1)
        if (line.startsWith('out_time_us=')) {
          const raw = line.split('=', 2)[1] ?? ''
          const cur = parseInt(raw, 10)
          if (!Number.isNaN(cur) && opts.total && opts.total > 0) {
            opts.onPct(Math.max(0, Math.min(99, (cur / 1e6 / opts.total) * 100)))
          }
        }
        idx = pending.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => resolve({ code: null, stderr: (error as Error).message }))
    child.on('close', (code) => resolve({ code, stderr }))
  })
}

function tailError(stderr: string, max = 140): string {
  const last = stderr.trim().split(/\r?\n/).filter(Boolean).pop()
  return last ? last.slice(0, max) : ''
}

/**
 * 引擎预检：`-version` 试跑 ffmpeg / ffprobe，任一启动失败或非 0 返回原因文案。
 * 对应 Python `ensure_ffmpeg()` 阶段，失败映射 `engine-unavailable`。
 */
async function checkEngine(bin: string): Promise<string | null> {
  try {
    const r = await runProbe(bin, ['-version'])
    if (r.code === 0) return null
    return r.stderr.trim() ? tailError(r.stderr) : `退出码 ${r.code}`
  } catch (error) {
    return (error as Error).message
  }
}

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

export async function runSplitNative(
  options: SplitRunOptions,
  deps: SplitNativeDeps = {}
): Promise<SplitRunResult> {
  const file = (options.file || '').trim()
  if (!file) {
    return failedResult('invalid-request', '请先选择要切片的视频文件。')
  }
  const points = options.points ? options.points.trim() : ''
  const durations = options.durations ? options.durations.trim() : ''
  if (points && durations) {
    return failedResult('invalid-request', 'points 与 durations 只能二选一，不能同时提供。')
  }
  if (!points && !durations) {
    return failedResult('invalid-request', '必须提供切点 points 或分段时长 durations 之一。')
  }

  const mode: 'copy' | 'auto' | 'encode' =
    options.mode === 'copy' || options.mode === 'encode' ? options.mode : 'auto'
  const verifyFull = options.verify === 'full'

  const ffmpeg = deps.ffmpeg || resolveFfmpeg()
  const ffprobe = deps.ffprobe || resolveFfprobe()
  const src = path.resolve(file)

  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
    return failedResult('not-found', `源视频不存在：${src}`)
  }

  // 对应 Python `ensure_ffmpeg()`：探测之前先确认引擎可启动，否则不进切片流程。
  const engineReason = (await checkEngine(ffmpeg)) ?? (await checkEngine(ffprobe))
  if (engineReason) {
    return failedResult('engine-unavailable', `ffmpeg 不可用：${engineReason}`)
  }

  const spec = points || durations
  const kind: 'points' | 'durations' = points ? 'points' : 'durations'

  let info: MediaInfo
  let plan: SplitPlan
  try {
    info = await probeMedia(src, { ffprobe })
    if (!info.hasVideo) {
      throw new SplitInputError(`源文件没有视频流：${path.basename(src)}`)
    }
    plan = planSplit(info.duration, spec, kind)
  } catch (error) {
    const msg = (error as Error).message || String(error)
    if (msg.includes('探测失败') || msg.includes('没有视频流')) {
      return failedResult('unreadable', msg)
    }
    return failedResult('invalid-request', msg)
  }

  const stem = path.basename(src, path.extname(src))
  const outDir = options.out
    ? path.resolve(options.out)
    : path.join(resolveDataRoot(deps), 'data', 'agent_out', `${stem}_split`)
  fs.mkdirSync(outDir, { recursive: true })

  log(deps, `片长 ${hms(info.duration)}，${plan.segments.length} 段，模式 ${mode}`, 'info')
  for (const warning of plan.warnings) {
    log(deps, `[方案] ${warning}`, 'dim')
  }

  const total = info.duration || 0
  let sourceSize = 0
  try {
    sourceSize = fs.statSync(src).size
  } catch {
    sourceSize = 0
  }
  log(
    deps,
    `[信息] 源：${path.basename(src)}（${hms(total)}，${Math.round(sourceSize / 1048576)} MB）`,
    'dim'
  )
  log(
    deps,
    `[信息] 切分方式 ${mode === 'copy' ? '无损快切' : mode === 'encode' ? '精确重编码' : '自动'}，共 ${plan.segments.length} 段`,
    'dim'
  )

  const outputs: SplitOutputDto[] = []
  const failed: SplitFailureDto[] = []
  const warnings: string[] = []
  const n = plan.segments.length
  let tried: string[] = []

  const attempt = async (
    copyMode: boolean,
    ext: '.mp4' | '.mkv',
    start: number,
    end: number,
    segDur: number,
    index: number
  ): Promise<{ path: string; used: 'copy' | 'encode'; report: VerifyReport } | null> => {
    const out = uniquePath(
      path.join(outDir, `${stem}_part${String(index).padStart(2, '0')}_${stamp(start)}-${stamp(end)}${ext}`),
      (candidate) => fs.existsSync(candidate)
    )
    const argv = copyMode
      ? buildCopyArgv(ffmpeg, src, out, start, segDur)
      : buildEncodeArgv(ffmpeg, src, out, start, segDur)
    const outcome = await runFfmpeg(argv, {
      total: segDur,
      onPct: (p) => progress(deps, ((index - 1) + Math.min(1, p / 100)) / n * 100)
    })
    const used: 'copy' | 'encode' = copyMode ? 'copy' : 'encode'
    if (outcome.code !== 0) {
      const detail = outcome.stderr.trim() ? tailError(outcome.stderr) : `rc=${outcome.code}`
      tried.push(`${used}/${ext} 失败：${detail}`)
      try {
        if (fs.existsSync(out) && fs.statSync(out).size < 1024) fs.rmSync(out, { force: true })
      } catch {
        /* 半成品删不掉不掩盖原始错误 */
      }
      return null
    }
    const tol = copyMode ? Math.max(1.5, Math.min(5.0, segDur * 0.01)) : 1.0
    const { ok, report } = await verifySegment(ffmpeg, ffprobe, out, segDur, {
      fullDecode: verifyFull,
      tol
    })
    if (ok) return { path: out, used, report }
    tried.push(`${used}/${ext} 校验不过：${report.issues.join('；').slice(0, 160)}`)
    try {
      fs.rmSync(out, { force: true })
    } catch {
      /* 校验不过的段必须删除，不得出现在 outputs */
    }
    return null
  }

  for (let i = 0; i < plan.segments.length; i += 1) {
    const seg = plan.segments[i]
    const index = i + 1
    const start = seg.start
    const end = seg.end
    const segDur = Math.max(0.05, end - start)
    const tag = `第 ${index}/${n} 段`
    log(deps, `[进行] ${tag}：${hms(start, true)} → ${hms(end, true)}（${hms(segDur)}）`, 'dim')

    tried = []
    let produced: { path: string; used: 'copy' | 'encode'; report: VerifyReport } | null = null

    if (mode === 'copy' || mode === 'auto') {
      const ext = targetExt(info)
      produced = await attempt(true, ext, start, end, segDur, index)
      if (!produced && ext === '.mp4') {
        log(deps, `[信息] ${tag}：mp4 封装不成，改试 MKV 无损`, 'dim')
        produced = await attempt(true, '.mkv', start, end, segDur, index)
      }
    }
    if (!produced && (mode === 'auto' || mode === 'encode')) {
      log(deps, `[信息] ${tag}：改走 H.264/AAC 重编码（会慢，但切点精确）`, 'dim')
      produced = await attempt(false, '.mp4', start, end, segDur, index)
    }

    if (!produced) {
      failed.push({
        index,
        start: Math.round(start * 1000) / 1000,
        end: Math.round(end * 1000) / 1000,
        error: tried.join('；').slice(0, 400)
      })
      log(deps, `[X] ${tag} 失败：${tried.join('；').slice(0, 200)}`, 'err')
      continue
    }

    const { path: out, used, report } = produced
    const seconds = report.duration || segDur
    const size = report.size ?? (fs.existsSync(out) ? fs.statSync(out).size : 0)
    outputs.push({
      index,
      path: out,
      mode: used,
      seconds: Math.round(seconds * 1000) / 1000,
      size,
      verified: true
    })
    log(
      deps,
      `[完成] ${tag} → ${path.basename(out)}（${hms(report.duration || segDur)}，${(size / 1048576).toFixed(1)} MB）`,
      'ok'
    )
    progress(deps, (index / n) * 100)
  }

  const planned = plan.segments.length
  const result: SplitResultDto = {
    source: src,
    outDir,
    plannedSegments: planned,
    segments: outputs.length,
    outputs,
    warnings,
    failed
  }

  if (failed.length > 0 && outputs.length === 0) {
    return {
      ok: false,
      status: 'failed',
      result: null,
      error: failError(
        'split-failed',
        '全部切片均未产出可播放文件。',
        brief(failed[0]?.error || ''),
        false
      )
    }
  }
  if (failed.length > 0) {
    return {
      ok: false,
      status: 'partial',
      result,
      error: failError(
        'partial',
        `${failed.length}/${planned} 段未能产出可播放文件。`,
        brief(failed[0]?.error || ''),
        false,
        true
      )
    }
  }
  return { ok: true, status: 'ok', result, error: null }
}
