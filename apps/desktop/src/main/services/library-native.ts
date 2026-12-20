
/**
 * 视频库原生执行器（去 Python sidecar，Round13）。
 *
 * 分层照 Python `src/features/library/_library_service.py`：
 * - `runLibraryScan` ↔ `_op_scan`：目录预检（dir-not-found）→ ffprobe 预检
 *   （tool-missing）→ 递归收集 → 逐项 stat / probeDuration / 缩略图缓存判定；
 * - `runLibraryThumbs` ↔ `_op_thumbs`：缓存存在即命中（不校验大小/解码）→
 *   缺 ffmpeg 单项 ok:false → 时长 ≥12s 才 `-ss 5`，失败回退 0s 重试一次；
 * - 返回 DTO 与 Python library-service 的 library.scan / library.thumbs 完全同构，
 *   含 `dataUrl`；日志 / 进度 scope 固定 `'library'`。
 *
 * 边界：
 * - 工具解析只查本地（deps 注入 / env `VT_LIB_FFMPEG` / `VT_LIB_FFPROBE` /
 *   随包 tools 目录 / 系统 PATH），绝不联网下载；
 * - 数据根：`deps.dataRoot` > Python 数据根（`VT_DATA_ROOT` > `<python root>/data_dir.txt`
 *   > python root，复用 `resolvePythonDataRoot`）> 应用根兜底；缩略图目录 =
 *   `<dataRoot>/data/thumb_cache`（对齐 `paths.py:130,133`）；
 * - 缓存命中只判 `isfile`，不校验大小 / 可解码（硬约束）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import * as electron from 'electron'

import {
  DURATION_TIMEOUT_SEC,
  THUMB_TIMEOUT_SEC,
  probeDurationArgv,
  scanVideoFiles,
  displayName,
  thumbArgv,
  thumbCacheName
} from './library-core'
import { resolvePythonDataRoot } from './calib-migration'
import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  LibraryErrorCode,
  LibraryScanResult,
  LibraryServiceError,
  LibraryThumbItem,
  LibraryThumbsResult,
  LibraryVideoItem
} from '../../shared/contracts/library'

/** library 两个 op 的事件全部固定 scope='library'。 */
const LIBRARY_SCOPE: LogScope = 'library'

const EXE = process.platform === 'win32' ? '.exe' : ''

/* ------------------------------------------------------------------ *
 * 数据根 / 工具解析
 * ------------------------------------------------------------------ */

function appRoot(): string {
  try {
    const app = electron.app as unknown as { getAppPath?: () => string } | undefined
    const p = app?.getAppPath?.()
    if (p) return p
  } catch {
    /* 非 Electron（单测 / CLI）环境 */
  }
  return process.cwd()
}

function resolveDataRoot(deps: LibraryNativeDeps): string {
  if (deps.dataRoot) return path.resolve(deps.dataRoot)
  // 与 Python `paths.py` 同口径：VT_DATA_ROOT > <python root>/data_dir.txt > python root；
  // 未配置 python root 时返回 null，再退回 Electron 应用根兜底。
  const pythonRoot = resolvePythonDataRoot(process.env)
  if (pythonRoot) return pythonRoot
  return appRoot()
}

/** `<dataRoot>/data/thumb_cache`（对齐 `THUMB_CACHE_DIR = DATA_DIR/thumb_cache`）。 */
export function thumbCacheDir(deps: LibraryNativeDeps = {}): string {
  return path.join(resolveDataRoot(deps), 'data', 'thumb_cache')
}

function isRegularFile(target: string): boolean {
  try {
    return Boolean(target) && fs.existsSync(target) && fs.statSync(target).isFile()
  } catch {
    return false
  }
}

/** 系统 PATH 查找可执行文件（对齐 `shutil.which`；找不到返回 null）。 */
function which(name: string): string | null {
  const envPath = process.env.PATH || ''
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name + EXE)
    if (isRegularFile(candidate)) return candidate
  }
  return null
}

/** 随包 tools 目录候选（对齐 `FFMPEG_PATH = TOOLS_DIR/ffmpeg.exe` 的本地兜底）。 */
function bundledCandidates(name: string): string[] {
  const roots = [appRoot(), process.cwd()]
  const out: string[] = []
  for (const root of roots) {
    out.push(path.join(root, 'tools', name + EXE))
    out.push(path.join(root, 'tools', 'ffmpeg', name + EXE))
    out.push(path.join(root, 'tools', 'ffmpeg', 'bin', name + EXE))
  }
  return out
}

function resolveTool(
  explicit: string | null | undefined,
  envName: 'VT_LIB_FFMPEG' | 'VT_LIB_FFPROBE',
  name: 'ffmpeg' | 'ffprobe'
): string | null {
  let value: string | null
  if (explicit !== undefined) {
    value = explicit
  } else {
    const env = (process.env[envName] || '').trim()
    if (env) {
      value = env
    } else {
      const bundled = bundledCandidates(name).find((c) => isRegularFile(c))
      value = bundled || which(name)
    }
  }
  if (!value) return null
  // 对齐 Python：解析出的路径不是普通文件 → 视为缺失（env 指向不存在路径同理）。
  if (!isRegularFile(value)) return null
  return value
}

function resolveTools(deps: LibraryNativeDeps): { ffmpeg: string | null; ffprobe: string | null } {
  return {
    ffmpeg: resolveTool(deps.ffmpeg, 'VT_LIB_FFMPEG', 'ffmpeg'),
    ffprobe: resolveTool(deps.ffprobe, 'VT_LIB_FFPROBE', 'ffprobe')
  }
}

/* ------------------------------------------------------------------ *
 * 子进程执行（超时看门狗；失败不抛错，交回调用方按 0.0 / false 口径处理）
 * ------------------------------------------------------------------ */

interface SpawnOutcome {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

function runProcess(argv: string[], timeoutMs: number): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(argv[0], argv.slice(1), {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: (error as Error).message, timedOut: false })
      return
    }

    let stdout = ''
    let stderr = ''
    let timer: NodeJS.Timeout | undefined
    let settled = false

    const finish = (code: number | null, timedOut: boolean) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* 进程已退出 */
        }
        finish(null, true)
      }, timeoutMs)
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', () => finish(null, false))
    child.on('close', (code) => finish(code, false))
  })
}

/* ------------------------------------------------------------------ *
 * 时长探测（`_probe_duration`：失败/超时/缺工具 → 0.0，不抛错）
 * ------------------------------------------------------------------ */

function brief(text: string): string {
  const lines = text.split(/\r?\n/).map((ln) => ln.trim()).filter(Boolean)
  return (lines[lines.length - 1] || text).slice(0, 200)
}

async function probeDuration(
  file: string,
  ffprobe: string | null,
  deps: LibraryNativeDeps
): Promise<number> {
  if (!ffprobe) return 0
  if (!isRegularFile(file)) return 0

  const outcome = await runProcess(probeDurationArgv(ffprobe, file), Math.max(1, DURATION_TIMEOUT_SEC) * 1000)
  if (outcome.timedOut) {
    deps.onLog?.(
      LIBRARY_SCOPE,
      `时长探测超时（${Math.trunc(DURATION_TIMEOUT_SEC)}s）：${brief(file)}`,
      'warn'
    )
    return 0
  }
  if (outcome.code !== 0) return 0

  const value = Number.parseFloat((outcome.stdout || '').trim() || '0')
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.round(value * 1000) / 1000)
}

/* ------------------------------------------------------------------ *
 * 抽帧（`_extract_frame`：返回是否成功；异常 / 超时 → false）
 * ------------------------------------------------------------------ */

async function extractFrame(
  ffmpeg: string,
  video: string,
  thumb: string,
  seek: number
): Promise<boolean> {
  const outcome = await runProcess(thumbArgv(ffmpeg, video, thumb, seek), THUMB_TIMEOUT_SEC * 1000)
  return outcome.code === 0 && !outcome.timedOut
}

/** 读取缩略图缓存为 data URL（与适配层 `readThumbDataUrl` 同口径；缺失/失败 → null）。 */
function readThumbDataUrl(thumbPath: string): string | null {
  try {
    if (!isRegularFile(thumbPath)) return null
    const bytes = fs.readFileSync(thumbPath)
    return `data:image/jpeg;base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ *
 * 错误信封（与 Python library-service DTO 同构；仅 timeout 可重试）
 * ------------------------------------------------------------------ */

function failureError(code: LibraryErrorCode, message: string): LibraryServiceError {
  return { code, message, detail: null, retryable: code === 'timeout' }
}

function scanFailure(code: LibraryErrorCode, message: string): LibraryScanResult {
  return { ok: false, status: 'failed', error: failureError(code, message) }
}

function thumbsFailure(code: LibraryErrorCode, message: string): LibraryThumbsResult {
  return { ok: false, status: 'failed', error: failureError(code, message) }
}

/* ------------------------------------------------------------------ *
 * library.scan
 * ------------------------------------------------------------------ */

export interface LibraryNativeDeps {
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress?: (scope: LogScope, label: string, pct: number) => void
  /** 覆盖 ffmpeg 路径；null / 不存在路径等价于工具缺失（测试注入缝）。 */
  ffmpeg?: string | null
  /** 覆盖 ffprobe 路径；null / 不存在路径等价于工具缺失（测试注入缝）。 */
  ffprobe?: string | null
  /** 覆盖数据根（默认 VT_DATA_ROOT > 应用根）。 */
  dataRoot?: string
}

export async function runLibraryScan(
  folder: string,
  deps: LibraryNativeDeps = {}
): Promise<LibraryScanResult> {
  const trimmed = (folder || '').trim()
  if (!trimmed) {
    return scanFailure('invalid-request', '请先选择一个视频文件夹。')
  }

  deps.onLog?.(LIBRARY_SCOPE, `[扫描] ${trimmed}`, 'dim')

  const resolvedFolder = path.resolve(trimmed)
  let folderStat: fs.Stats
  try {
    folderStat = fs.statSync(resolvedFolder)
  } catch {
    folderStat = null as unknown as fs.Stats
  }
  if (!folderStat || !folderStat.isDirectory()) {
    return scanFailure('dir-not-found', '视频库文件夹不存在，请先选择一个有效文件夹。')
  }

  const tools = resolveTools(deps)
  if (!tools.ffprobe) {
    return scanFailure('tool-missing', '缺少 ffprobe，无法读取时长；服务不联网下载工具。')
  }

  let paths: string[]
  try {
    paths = scanVideoFiles(resolvedFolder)
  } catch (error) {
    return scanFailure('scan-error', `扫描失败：${brief((error as Error).message)}`)
  }

  const thumbDir = thumbCacheDir(deps)
  const videos: LibraryVideoItem[] = []
  for (const p of paths) {
    let size = 0
    try {
      size = fs.statSync(p).size
    } catch {
      size = 0
    }
    const thumb = path.join(thumbDir, thumbCacheName(p))
    videos.push({
      path: path.resolve(p),
      name: displayName(p, resolvedFolder),
      size: Number.isInteger(size) ? size : 0,
      durationSec: await probeDuration(p, tools.ffprobe, deps),
      thumbPath: thumb,
      thumbExists: isRegularFile(thumb)
    })
  }

  const totalBytes = videos.reduce((sum, v) => sum + v.size, 0)
  deps.onLog?.(LIBRARY_SCOPE, `[完成] 扫描到 ${videos.length} 个视频`, 'ok')
  return {
    ok: true,
    status: 'ok',
    error: null,
    result: { videos, count: videos.length, totalBytes }
  }
}

/* ------------------------------------------------------------------ *
 * library.thumbs
 * ------------------------------------------------------------------ */

export async function runLibraryThumbs(
  paths: string[],
  deps: LibraryNativeDeps = {}
): Promise<LibraryThumbsResult> {
  const clean = Array.isArray(paths) ? paths.map((p) => (p || '').trim()).filter(Boolean) : []
  if (clean.length === 0) {
    return thumbsFailure('invalid-request', '缩略图请求缺少视频路径。')
  }
  for (let i = 0; i < clean.length; i += 1) {
    if (!path.isAbsolute(clean[i])) {
      return thumbsFailure('invalid-request', `paths[${i}] 必须是绝对路径`)
    }
  }

  deps.onLog?.(LIBRARY_SCOPE, `[缩略图] ${clean.length} 个条目`, 'dim')

  const tools = resolveTools(deps)
  const thumbDir = thumbCacheDir(deps)
  try {
    fs.mkdirSync(thumbDir, { recursive: true })
  } catch {
    /* 目录已存在 / 不可建的情况在逐项抽帧时再暴露 */
  }

  const items: LibraryThumbItem[] = []
  const total = clean.length
  for (let idx = 0; idx < total; idx += 1) {
    const p = path.resolve(clean[idx])
    const thumb = path.join(thumbDir, thumbCacheName(p))
    let item: LibraryThumbItem

    if (isRegularFile(thumb)) {
      // 缓存命中：存在即跳过（page.py:203），不重复抽帧。
      item = { path: p, thumbPath: thumb, ok: true, error: null, dataUrl: readThumbDataUrl(thumb) }
    } else if (!tools.ffmpeg) {
      item = {
        path: p,
        thumbPath: thumb,
        ok: false,
        error: 'ffmpeg 不可用：未找到本地 ffmpeg，服务不联网下载。',
        dataUrl: null
      }
    } else {
      const dur = tools.ffprobe ? await probeDuration(p, tools.ffprobe, deps) : 0
      const seek = dur >= 12 ? 5 : 0
      let ok = await extractFrame(tools.ffmpeg, p, thumb, seek)
      if (!ok && seek) {
        ok = await extractFrame(tools.ffmpeg, p, thumb, 0)
      }
      if (ok && isRegularFile(thumb)) {
        item = { path: p, thumbPath: thumb, ok: true, error: null, dataUrl: readThumbDataUrl(thumb) }
      } else {
        item = { path: p, thumbPath: thumb, ok: false, error: '缩略图生成失败。', dataUrl: null }
      }
    }

    items.push(item)
    const current = idx + 1
    const pct = Math.max(0, Math.min(100, Math.round((current * 100) / total)))
    deps.onProgress?.(LIBRARY_SCOPE, `缩略图 ${current}/${total}`, pct)
  }

  const okCount = items.filter((i) => i.ok).length
  deps.onLog?.(LIBRARY_SCOPE, `[完成] 缩略图 ${okCount}/${total}`, 'ok')
  return { ok: true, status: 'ok', error: null, result: { items } }
}
