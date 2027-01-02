
/**
 * 字幕合成原生执行器（去 Python）。
 *
 * 分层照 Python `_subtitle_service._op_compose`：
 *   校验输入 → 定最终路径（默认 agent_out/<时间戳>/，套 outputPolicy）
 *   → 写到同目录临时目录 → 校验非空 → `rename` 原子落到最终路径 → 失败清理。
 * 三种编排照 `_api/commands/compose.py`：soft / burn / 带独立音轨 merge。
 *
 * 唯一有意偏离：Python 还会用 `os.access(parent, W_OK)` 预检可写，
 * Windows 上该检查对 ACL 常给出假阳性，这里改为「真写失败再报 output-conflict」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import * as electron from 'electron'

import {
  buildBurnArgv,
  buildMergeArgv,
  buildSoftPackArgv,
  defaultComposeName,
  isSamePath,
  normalizeBurnProfile,
  parseComposeProgress,
  resolveOutputPath,
  DEFAULT_BURN_PROFILE,
  type BurnProfile,
  type BurnProfileInput,
  type ComposeMode,
  type MergeAssMode,
  type MergeAudioType,
  type MergeSubType,
  type OutputPolicy
} from './compose-core'
import { probeDuration, resolveFfmpeg } from './ffmpeg'
import { appTempDir } from './portable-paths'
import { presetsDir } from './font-presets'

/** 数据包字体目录（存在才返回；空/缺省时字幕滤镜不追加 fontsdir）。 */
function presetFontsDir(): string | undefined {
  const dir = path.join(presetsDir(), 'fonts')
  return fs.existsSync(dir) ? dir : undefined
}

export interface NativeComposeRequest {
  video: string
  sub: string
  audio?: string | null
  /** soft / burn / mkv */
  mode: ComposeMode
  /** null = 服务默认目录 */
  out?: string | null
  outputPolicy?: OutputPolicy
  /** 硬烧的压缩配方；缺省用 DEFAULT_BURN_PROFILE（H.264 / crf22 / medium）。 */
  burn?: BurnProfileInput
}

export interface NativeComposeSuccess {
  ok: true
  output: string
  /** merge 表示带独立音轨 */
  mode: 'soft' | 'burn' | 'mkv' | 'merge'
  container: 'mp4' | 'mkv'
  warnings?: string[]
}

export interface NativeComposeFailure {
  ok: false
  code: string
  error: string
  partialOutput?: boolean
}

export type NativeComposeResult = NativeComposeSuccess | NativeComposeFailure

export interface NativeComposeDeps {
  onProgress?: (pct: number) => void
  /** 覆盖 ffmpeg 路径（测试注入） */
  ffmpeg?: string
  /** 覆盖「现在」，用于默认输出目录的时间戳 */
  now?: () => Date
  /** 覆盖数据根（默认 VT_DATA_ROOT > App 根） */
  dataRoot?: string
}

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

function resolveDataRoot(deps: NativeComposeDeps): string {
  const resolveLike = (value: string) =>
    process.platform !== 'win32' && (/^[A-Za-z]:[\\/]/.test(value) || value.includes('\\'))
      ? path.win32.resolve(value)
      : path.resolve(value)
  if (deps.dataRoot) return resolveLike(deps.dataRoot)
  const env = (process.env.VT_DATA_ROOT || '').trim().replace(/^"|"$/g, '')
  if (env) return resolveLike(env)
  return appRoot()
}

function stamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

/** `<_data_root>/data/agent_out/<YYYYMMDD-HHmmss>/` */
export function agentOutDir(deps: NativeComposeDeps = {}): string {
  const now = deps.now ? deps.now() : new Date()
  return path.join(resolveDataRoot(deps), 'data', 'agent_out', stamp(now))
}

interface SpawnOutcome {
  code: number | null
  stdout: string
  stderr: string
  startError?: Error
}

const MAX_STDERR_TAIL_CHARS = 64 * 1024
const MAX_STDOUT_CHARS = 256 * 1024

function appendTail(current: string, chunk: string, limit: number): string {
  const next = current + chunk
  return next.length > limit ? next.slice(next.length - limit) : next
}

function runFfmpeg(
  argv: string[],
  opts: { cwd?: string; onStdoutLine?: (line: string) => void }
): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(argv[0], argv.slice(1), {
        windowsHide: true,
        cwd: opts.cwd,
        // stdin 必须断开：ffmpeg 在无 tty 时读 stdin 会挂死。
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: '', startError: error as Error })
      return
    }
    let stdout = ''
    let stderr = ''
    let pending = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (opts.onStdoutLine) {
        // 已逐行消费进度流时不再全量累积 stdout，避免长片编码持续涨内存。
        pending += text
        let idx = pending.indexOf('\n')
        while (idx >= 0) {
          const line = pending.slice(0, idx).replace(/\r$/, '')
          pending = pending.slice(idx + 1)
          opts.onStdoutLine(line)
          idx = pending.indexOf('\n')
        }
      } else {
        stdout = appendTail(stdout, text, MAX_STDOUT_CHARS)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendTail(stderr, chunk.toString('utf8'), MAX_STDERR_TAIL_CHARS)
    })
    child.on('error', (error) => resolve({ code: null, stdout, stderr, startError: error }))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function tailLines(text: string, count: number): string {
  return text
    .replace(/\r\n/g, '\n')
    .trim()
    .split('\n')
    .slice(-count)
    .join('\n')
}

/** 失败时清理半成品，并返回「是否曾经产出过东西」。 */
function cleanupPartial(target: string): boolean {
  if (!fs.existsSync(target)) return false
  try {
    fs.rmSync(target, { force: true })
  } catch {
    /* 删不掉也不掩盖原始错误 */
  }
  return true
}

export async function runComposeNative(
  request: NativeComposeRequest,
  deps: NativeComposeDeps = {}
): Promise<NativeComposeResult> {
  const video = path.resolve(request.video)
  const sub = path.resolve(request.sub)
  const audio = request.audio ? path.resolve(request.audio) : ''
  const mode: ComposeMode = request.mode
  const ffmpeg = deps.ffmpeg || resolveFfmpeg()

  let burnProfile: BurnProfile = DEFAULT_BURN_PROFILE
  try {
    burnProfile = normalizeBurnProfile(request.burn)
  } catch (error) {
    // 编码参数错了会在跑完几十分钟后才暴露，这里直接拒。
    return { ok: false, code: 'invalid-request', error: (error as Error).message }
  }

  for (const [label, file] of [
    ['视频', video],
    ['字幕', sub]
  ] as const) {
    if (!fs.existsSync(file)) return { ok: false, code: 'not-found', error: `${label}文件不存在：${file}` }
    if (!fs.statSync(file).isFile()) {
      return { ok: false, code: 'unreadable', error: `${label}不是普通文件：${file}` }
    }
  }
  if (audio) {
    if (!fs.existsSync(audio)) return { ok: false, code: 'not-found', error: `音轨文件不存在：${audio}` }
    if (!fs.statSync(audio).isFile()) {
      return { ok: false, code: 'unreadable', error: `音轨不是普通文件：${audio}` }
    }
  }

  const explicitOut = request.out ? path.resolve(request.out) : null
  let finalOut =
    explicitOut ||
    path.join(agentOutDir(deps), defaultComposeName(video, mode))

  const warnings: string[] = []
  const subExt = path.extname(sub).toLowerCase()
  if (subExt !== '.srt' && subExt !== '.ass') {
    return {
      ok: false,
      code: 'invalid-input',
      error: `合成字幕仅支持 .srt 或 .ass（当前：${subExt || '无扩展名'}）。`
    }
  }

  if (mode === 'mkv' && !finalOut.toLowerCase().endsWith('.mkv')) {
    return { ok: false, code: 'invalid-output', error: 'mode=mkv 时输出必须是 .mkv。' }
  }
  if (mode !== 'burn' && subExt === '.ass' && !finalOut.toLowerCase().endsWith('.mkv')) {
    finalOut = finalOut.slice(0, finalOut.length - path.extname(finalOut).length) + '.mkv'
    warnings.push(
      'ASS 字幕软封装需使用 MKV 容器，已自动将输出改为 .mkv（视频保持 -c:v copy 原编码，不做硬烧）。'
    )
  }
  for (const [label, file] of [
    ['原视频', video],
    ['字幕', sub],
    ['音轨', audio]
  ] as const) {
    if (file && isSamePath(finalOut, file)) {
      return { ok: false, code: 'output-conflict', error: `输出文件不能覆盖${label}：${finalOut}` }
    }
  }

  try {
    fs.mkdirSync(path.dirname(finalOut) || '.', { recursive: true })
  } catch (error) {
    return {
      ok: false,
      code: 'output-conflict',
      error: `无法创建输出目录：${(error as Error).message}`
    }
  }

  const policy: OutputPolicy = request.outputPolicy || 'unique'
  const resolved = resolveOutputPath(finalOut, policy, (candidate) => fs.existsSync(candidate))
  if (!resolved.ok) return { ok: false, code: resolved.code, error: resolved.message }
  finalOut = resolved.path

  let tempDir: string
  try {
    tempDir = fs.mkdtempSync(path.join(path.dirname(finalOut), '.vt_compose_'))
  } catch (error) {
    return {
      ok: false,
      code: 'output-conflict',
      error: `无法创建临时目录：${(error as Error).message}`
    }
  }
  const tempOut = path.join(tempDir, path.basename(finalOut))

  let burnDir: string | null = null
  try {
    const ext = subExt
    const subType: MergeSubType = ext === '.srt' ? 'srt' : 'ass'
    let argv: string[] | null = null
    let cwd: string | undefined
    let merge = false
    const effectiveOut = tempOut

    if (mode !== 'burn') {
      merge = Boolean(audio)
      argv = buildSoftPackArgv({
        ffmpeg,
        video,
        audio: audio || null,
        subtitle: sub,
        subType,
        container: tempOut.toLowerCase().endsWith('.mkv') ? 'mkv' : 'mp4',
        output: tempOut
      })
    } else if (audio) {
      merge = true
      const audioType: MergeAudioType = audio.toLowerCase().endsWith('.m4a') ? 'm4a' : 'weba'
      argv = buildMergeArgv({
        ffmpeg,
        video,
        audio,
        subtitle: sub,
        subType,
        audioType,
        assMode: 'burn',
        output: tempOut,
        burnProfile,
        fontsDir: presetFontsDir()
      })
      if (!argv) {
        return {
          ok: false,
          code: 'invalid-output',
          error: `不支持的硬烧合成组合：${subType} 字幕 / ${audioType} 音轨`
        }
      }
    } else {
      burnDir = fs.mkdtempSync(path.join(appTempDir(), 'vt_burn_'))
      const safeName = 'sub' + (ext || '.srt')
      fs.copyFileSync(sub, path.join(burnDir, safeName))
      argv = buildBurnArgv(ffmpeg, video, safeName, tempOut, burnProfile, presetFontsDir())
      cwd = burnDir
    }

    const totalMs = (await probeDuration(video)) * 1000
    const outcome = await runFfmpeg(argv, {
      cwd,
      onStdoutLine: deps.onProgress
        ? (line) => {
            const pct = parseComposeProgress(line, totalMs)
            if (pct !== null) deps.onProgress?.(pct)
          }
        : undefined
    })

    if (outcome.startError) {
      const partial = cleanupPartial(effectiveOut)
      return {
        ok: false,
        code: 'engine-error',
        error: `ffmpeg 启动失败：${outcome.startError.message}`,
        partialOutput: partial
      }
    }
    if (outcome.code !== 0 || !fs.existsSync(effectiveOut)) {
      const partial = cleanupPartial(effectiveOut)
      const tail = tailLines(outcome.stderr, 6)
      return {
        ok: false,
        code: 'engine-error',
        error: `ffmpeg 退出码 ${outcome.code}：\n${tail}`,
        partialOutput: partial
      }
    }
    if (fs.statSync(effectiveOut).size <= 0) {
      cleanupPartial(effectiveOut)
      return { ok: false, code: 'engine-error', error: '合成未产出有效输出文件。' }
    }

    try {
      fs.renameSync(effectiveOut, finalOut)
    } catch (error) {
      cleanupPartial(effectiveOut)
      return {
        ok: false,
        code: 'output-conflict',
        error: `无法移动输出文件：${(error as Error).message}`
      }
    }

    return {
      ok: true,
      output: finalOut,
      mode: merge ? 'merge' : mode,
      container: finalOut.toLowerCase().endsWith('.mkv') ? 'mkv' : 'mp4',
      ...(warnings.length > 0 ? { warnings } : {})
    }
  } catch (error) {
    const partial = cleanupPartial(tempOut)
    return {
      ok: false,
      code: 'engine-error',
      error: `字幕合成失败：${(error as Error).message}`,
      partialOutput: partial
    }
  } finally {
    if (burnDir) {
      try {
        fs.rmSync(burnDir, { recursive: true, force: true })
      } catch {
        /* 临时目录清理失败不影响结果 */
      }
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      /* 同上 */
    }
  }
}
