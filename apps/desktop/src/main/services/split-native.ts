
/**
 * 视频切片原生执行器（去 Python）。
 *
 * 分层照源仓：
 * - `features/split/video_split.py`：probe_media / verify_segment / split_video
 *   （copy→mkv 兜底→encode 的尝试顺序、逐段校验、失败段删除且不进 outputs）；
 * - `features/_media_service.py:_op_split_run`：错误映射（not-found / unreadable /
 *   invalid-request / split-failed / partial）、默认输出目录（素材所在目录
 *   `<stem>_split`）、DTO 组装。
 *
 * 纯函数在 split-core.ts；本文件只负责 ffprobe/ffmpeg 进程、文件落盘与回调。
 * 日志 scope 固定 `download`（ADR D11），进度 label 形如「切片 NN%」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'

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
import { killProcessTree } from './python-cli'
import { loadCompanionSources, sliceCompanionsForSegment } from './split-companions'
import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  MediaServiceError,
  SplitCompanionDto,
  SplitFailureDto,
  SplitOutputDto,
  SplitResultDto,
  SplitRunOptions,
  SplitRunResult
} from '../../shared/contracts/media'

export type { MediaInfo }

export interface SplitNativeDeps {
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  /** 覆盖 ffmpeg 路径（测试注入）。 */
  ffmpeg?: string
  /** 覆盖 ffprobe 路径（测试注入）。 */
  ffprobe?: string
}

const MEDIA_SCOPE: LogScope = 'download'
const LOG_LEVELS = new Set(['dim', 'info', 'ok', 'warn', 'err'])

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

/** 取消信号触发：内部异常，由 runSplitNative 转换为 status:'canceled' 结果。 */
class SplitAbortedError extends Error {
  constructor() {
    super('已取消')
    this.name = 'SplitAbortedError'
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

/** 取消结果：已完成的段保留在 result.outputs；探测/规划阶段取消时 result 为 null。 */
function canceledResult(result: SplitResultDto | null = null): SplitRunResult {
  const kept = result?.outputs.length ?? 0
  return {
    ok: false,
    status: 'canceled',
    result,
    error: failError(
      'canceled',
      kept > 0 ? `切片已取消，已保留 ${kept} 段已完成切片。` : '切片已取消。',
      null,
      false
    )
  }
}

/* ------------------------------------------------------------------ *
 * ffprobe 探测
 * ------------------------------------------------------------------ */

interface ProbeOutcome {
  code: number | null
  stdout: string
  stderr: string
  aborted: boolean
}

function runProbe(ffprobe: string, args: string[], signal?: AbortSignal): Promise<ProbeOutcome> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: '', aborted: true })
      return
    }
    let child: ChildProcess
    try {
      child = spawn(ffprobe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      reject(error as Error)
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    let aborted = false
    const onAbort = (): void => {
      aborted = true
      void killProcessTree(child)
    }
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) =>
      finish(() => {
        if (aborted) resolve({ code: null, stdout, stderr, aborted: true })
        else reject(error)
      })
    )
    child.on('close', (code) => finish(() => resolve({ code, stdout, stderr, aborted })))
  })
}

/** ffprobe 探测：时长 / 视频编码 / 音频编码 / 分辨率 / 是否有音轨。对应 `probe_media`。 */
export async function probeMedia(
  file: string,
  deps: SplitNativeDeps = {},
  signal?: AbortSignal
): Promise<MediaInfo> {
  if (signal?.aborted) throw new SplitAbortedError()
  const ffprobe = deps.ffprobe || resolveFfprobe()
  let raw: string
  try {
    const outcome = await runProbe(
      ffprobe,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration:stream=codec_type,codec_name,width,height',
        '-of',
        'json',
        file
      ],
      signal
    )
    if (outcome.aborted) throw new SplitAbortedError()
    raw = outcome.stdout
  } catch (error) {
    if (error instanceof SplitAbortedError) throw error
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

function runDecode(
  argv: string[],
  signal?: AbortSignal
): Promise<{ code: number | null; stderr: string; aborted: boolean }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: null, stderr: '', aborted: true })
      return
    }
    let child: ChildProcess
    try {
      child = spawn(argv[0], argv.slice(1), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: null, stderr: (error as Error).message, aborted: false })
      return
    }
    let stderr = ''
    let settled = false
    let aborted = false
    const onAbort = (): void => {
      aborted = true
      void killProcessTree(child)
    }
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) =>
      finish(() => resolve({ code: null, stderr: (error as Error).message, aborted }))
    )
    child.on('close', (code) => finish(() => resolve({ code, stderr, aborted })))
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
  options: { fullDecode: boolean; tol: number | null; head?: number; tail?: number },
  signal?: AbortSignal
): Promise<{ ok: boolean; report: VerifyReport }> {
  if (signal?.aborted) throw new SplitAbortedError()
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
    media = await probeMedia(target, { ffprobe }, signal)
  } catch (error) {
    if (error instanceof SplitAbortedError) throw error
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
    if (signal?.aborted) throw new SplitAbortedError()
    let outcome: { code: number | null; stderr: string; aborted: boolean }
    try {
      outcome = await runDecode(check.argv, signal)
    } catch (error) {
      report.issues.push(`解码抽检异常：${(error as Error).message}`)
      continue
    }
    if (outcome.aborted) throw new SplitAbortedError()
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
  aborted: boolean
}

function runFfmpeg(
  argv: string[],
  opts: { total?: number; onPct?: (pct: number) => void; signal?: AbortSignal }
): Promise<FfmpegOutcome> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) {
      resolve({ code: null, stderr: '', aborted: true })
      return
    }
    let child: ChildProcess
    try {
      child = spawn(argv[0], argv.slice(1), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stderr: `ffmpeg 启动失败：${(error as Error).message}`, aborted: false })
      return
    }
    let stderr = ''
    let pending = ''
    let settled = false
    let aborted = false
    const onAbort = (): void => {
      aborted = true
      void killProcessTree(child)
    }
    const finish = (outcome: FfmpegOutcome): void => {
      if (settled) return
      settled = true
      opts.signal?.removeEventListener('abort', onAbort)
      resolve(outcome)
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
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
    child.on('error', (error) =>
      finish({ code: null, stderr: (error as Error).message, aborted })
    )
    child.on('close', (code) => finish({ code, stderr, aborted }))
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
async function checkEngine(bin: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const r = await runProbe(bin, ['-version'], signal)
    if (r.aborted) throw new SplitAbortedError()
    if (r.code === 0) return null
    return r.stderr.trim() ? tailError(r.stderr) : `退出码 ${r.code}`
  } catch (error) {
    if (error instanceof SplitAbortedError) throw error
    return (error as Error).message
  }
}

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

export async function runSplitNative(
  options: SplitRunOptions,
  deps: SplitNativeDeps = {},
  signal?: AbortSignal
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
  const withCompanions = options.withCompanions !== false

  const ffmpeg = deps.ffmpeg || resolveFfmpeg()
  const ffprobe = deps.ffprobe || resolveFfprobe()
  const src = path.resolve(file)

  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
    return failedResult('not-found', `源视频不存在：${src}`)
  }

  if (signal?.aborted) return canceledResult(null)

  const spec = points || durations
  const kind: 'points' | 'durations' = points ? 'points' : 'durations'

  let info: MediaInfo
  let plan: SplitPlan
  try {
    // 对应 Python `ensure_ffmpeg()`：探测之前先确认引擎可启动，否则不进切片流程。
    const engineReason = (await checkEngine(ffmpeg, signal)) ?? (await checkEngine(ffprobe, signal))
    if (engineReason) {
      return failedResult('engine-unavailable', `ffmpeg 不可用：${engineReason}`)
    }
    info = await probeMedia(src, { ffprobe }, signal)
    if (signal?.aborted) throw new SplitAbortedError()
    if (!info.hasVideo) {
      throw new SplitInputError(`源文件没有视频流：${path.basename(src)}`)
    }
    plan = planSplit(info.duration, spec, kind)
  } catch (error) {
    if (error instanceof SplitAbortedError) return canceledResult(null)
    const msg = (error as Error).message || String(error)
    if (msg.includes('探测失败') || msg.includes('没有视频流')) {
      return failedResult('unreadable', msg)
    }
    return failedResult('invalid-request', msg)
  }

  if (signal?.aborted) return canceledResult(null)

  const stem = path.basename(src, path.extname(src))
  const outDir = options.out
    ? path.resolve(options.out)
    : path.join(path.dirname(src), `${stem}_split`)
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
  const companions: SplitCompanionDto[] = []
  const n = plan.segments.length
  let tried: string[] = []

  // 附带字幕 / 弹幕：同目录下与源视频同名的 .srt 与弹幕 JSON（默认开启）。
  let companionSources: ReturnType<typeof loadCompanionSources>['sources'] = []
  if (withCompanions) {
    try {
      const loaded = loadCompanionSources(src)
      companionSources = loaded.sources
      for (const note of loaded.notes) log(deps, note.text, note.level)
      if (companionSources.length > 0) {
        log(
          deps,
          `[附带] 发现 ${companionSources.length} 个同名字幕/弹幕：${companionSources.map((c) => c.name).join('、')}`,
          'dim'
        )
      } else {
        log(deps, '[附带] 未发现可同步切分的同名字幕（.srt）或弹幕（序号式 JSON / JSONL）', 'dim')
      }
    } catch (error) {
      warnings.push(`附带文件扫描失败：${(error as Error).message}`)
      log(deps, `[附带] 扫描同名字幕/弹幕失败：${(error as Error).message}`, 'warn')
    }
  }

  const cleanupPartial = (out: string): void => {
      try {
        fs.rmSync(out, { force: true })
      } catch {
        /* 取消失败：半成品删不掉不掩盖取消结果 */
      }
    }

  const attempt = async (
    copyMode: boolean,
    ext: '.mp4' | '.mkv',
    start: number,
    end: number,
    segDur: number,
    index: number
  ): Promise<{ path: string; used: 'copy' | 'encode'; report: VerifyReport } | null> => {
    if (signal?.aborted) throw new SplitAbortedError()
    const out = uniquePath(
      path.join(outDir, `${stem}_part${String(index).padStart(2, '0')}_${stamp(start)}-${stamp(end)}${ext}`),
      (candidate) => fs.existsSync(candidate)
    )
    const argv = copyMode
      ? buildCopyArgv(ffmpeg, src, out, start, segDur)
      : buildEncodeArgv(ffmpeg, src, out, start, segDur)
    const outcome = await runFfmpeg(argv, {
      total: segDur,
      onPct: (p) => progress(deps, ((index - 1) + Math.min(1, p / 100)) / n * 100),
      signal
    })
    if (outcome.aborted || signal?.aborted) {
      // 取消：杀掉当前子进程树并删除正在写的半成品，不记失败、不重试回退。
      cleanupPartial(out)
      throw new SplitAbortedError()
    }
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
    let verified: { ok: boolean; report: VerifyReport }
    try {
      verified = await verifySegment(
        ffmpeg,
        ffprobe,
        out,
        segDur,
        { fullDecode: verifyFull, tol },
        signal
      )
    } catch (error) {
      if (error instanceof SplitAbortedError) {
        cleanupPartial(out)
        throw error
      }
      throw error
    }
    const { ok, report } = verified
    if (ok) return { path: out, used, report }
    tried.push(`${used}/${ext} 校验不过：${report.issues.join('；').slice(0, 160)}`)
    cleanupPartial(out)
    return null
  }

  let canceled = false
  for (let i = 0; i < plan.segments.length; i += 1) {
    const index = i + 1
    if (signal?.aborted) {
      canceled = true
      warnings.push(`用户取消切片，停在第 ${index}/${n} 段`)
      log(deps, `[取消] 用户已取消切片（停在第 ${index}/${n} 段）`, 'warn')
      break
    }
    const seg = plan.segments[i]
    const start = seg.start
    const end = seg.end
    const segDur = Math.max(0.05, end - start)
    const tag = `第 ${index}/${n} 段`
    log(deps, `[进行] ${tag}：${hms(start, true)} → ${hms(end, true)}（${hms(segDur)}）`, 'dim')

    tried = []
    let produced: { path: string; used: 'copy' | 'encode'; report: VerifyReport } | null = null

    try {
      if (mode === 'copy' || mode === 'auto') {
        const ext = targetExt(info)
        produced = await attempt(true, ext, start, end, segDur, index)
        if (!produced && ext === '.mp4') {
          if (signal?.aborted) throw new SplitAbortedError()
          log(deps, `[信息] ${tag}：mp4 封装不成，改试 MKV 无损`, 'dim')
          produced = await attempt(true, '.mkv', start, end, segDur, index)
        }
      }
      if (!produced && (mode === 'auto' || mode === 'encode')) {
        if (signal?.aborted) throw new SplitAbortedError()
        log(deps, `[信息] ${tag}：改走 H.264/AAC 重编码（会慢，但切点精确）`, 'dim')
        produced = await attempt(false, '.mp4', start, end, segDur, index)
      }
    } catch (error) {
      if (error instanceof SplitAbortedError) {
        canceled = true
        warnings.push(`用户取消切片，停在第 ${index}/${n} 段`)
        log(deps, `[取消] 用户已取消切片（停在第 ${index}/${n} 段）`, 'warn')
        break
      }
      throw error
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
    if (companionSources.length > 0) {
      const partBase = path.basename(out, path.extname(out))
      const outcome = sliceCompanionsForSegment(companionSources, {
        index,
        startSec: start,
        endSec: end,
        partBase,
        outDir
      })
      for (const note of outcome.notes) {
        log(deps, note.text, note.level)
        if (note.level === 'warn') warnings.push(note.text.replace(/^\[附带\]\s*/, '附带：'))
      }
      for (const file of outcome.files) {
        companions.push(file)
        log(
          deps,
          `[附带] ${tag} → ${path.basename(file.path)}（${file.kind === 'subtitle' ? '字幕' : '弹幕'} ${file.kept} 条）`,
          'dim'
        )
      }
    }
    progress(deps, (index / n) * 100)
  }

  if (signal?.aborted) canceled = true

  const planned = plan.segments.length
  const result: SplitResultDto = {
    source: src,
    outDir,
    plannedSegments: planned,
    segments: outputs.length,
    outputs,
    warnings,
    failed,
    companions
  }

  if (canceled) return canceledResult(result)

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
