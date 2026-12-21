
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import * as electron from 'electron'
import { appTempDir } from './portable-paths'
import { resolveDependencyPaths, resolveTool } from './dependency-resolver'

const EXE = process.platform === 'win32' ? '.exe' : ''

interface AppLike {
  getAppPath(): string
}

function electronApp(): AppLike | null {
  try {
    const app = electron.app as unknown as AppLike | undefined
    return app && typeof app.getAppPath === 'function' ? app : null
  } catch {
    return null
  }
}

function exists(target: string): boolean {
  try {
    return Boolean(target) && fs.existsSync(target)
  } catch {
    return false
  }
}

/** 随包 / 参考工程 / 资源目录的候选位置。 */
function roots(): string[] {
  const list: string[] = []
  const app = electronApp()
  if (app) list.push(app.getAppPath())
  const cwd = process.cwd()
  if (!list.includes(cwd)) list.push(cwd)
  try {
    if (process.resourcesPath) list.push(process.resourcesPath)
  } catch {
    /* 非 Electron 环境没有 resourcesPath */
  }
  return list
}

function bundledCandidates(name: 'ffmpeg' | 'ffprobe'): string[] {
  const out: string[] = []
  for (const root of roots()) {
    out.push(path.join(root, 'tools', name + EXE))
    out.push(path.join(root, 'tools', 'ffmpeg', name + EXE))
    out.push(path.join(root, 'tools', 'ffmpeg', 'bin', name + EXE))
    out.push(path.join(root, 'resources', name + EXE))
    // 仓库内 Python 引擎（开发态）
    out.push(path.join(root, 'engine', 'tools', name + EXE))
    out.push(path.join(root, '..', '..', 'engine', 'tools', name + EXE))
    out.push(path.join(root, 'engine', 'tools', 'ffmpeg', name + EXE))
    out.push(path.join(root, '..', '..', 'engine', 'tools', 'ffmpeg', name + EXE))
  }
  return out
}

let cachedFfmpeg: string | undefined
let cachedFfprobe: string | undefined

/** 统一依赖定位器给出的工具路径（打包态 resources/tools、开发态 <引擎>/tools）。 */
function resolverTool(name: 'ffmpeg' | 'ffprobe'): string | null {
  try {
    const appPath = electronApp()?.getAppPath() ?? process.cwd()
    const paths = resolveDependencyPaths({
      appPath,
      resourcesPath: process.resourcesPath,
      isPackaged: appPath.toLowerCase().endsWith('.asar')
    })
    return resolveTool(paths, name, exists)
  } catch {
    return null
  }
}

export function resolveFfmpeg(): string {
  if (cachedFfmpeg) return cachedFfmpeg
  const envPath = process.env.FFMPEG_PATH
  if (envPath && exists(envPath)) {
    cachedFfmpeg = envPath
    return cachedFfmpeg
  }
  cachedFfmpeg = resolverTool('ffmpeg') || bundledCandidates('ffmpeg').find(exists) || 'ffmpeg'
  return cachedFfmpeg
}

export function resolveFfprobe(): string {
  if (cachedFfprobe) return cachedFfprobe
  const envPath = process.env.FFPROBE_PATH
  if (envPath && exists(envPath)) {
    cachedFfprobe = envPath
    return cachedFfprobe
  }
  const bundled = resolverTool('ffprobe') ?? bundledCandidates('ffprobe').find(exists)
  if (bundled) {
    cachedFfprobe = bundled
    return cachedFfprobe
  }
  const ffmpeg = resolveFfmpeg()
  if (ffmpeg && ffmpeg !== 'ffmpeg') {
    const sibling = path.join(path.dirname(ffmpeg), 'ffprobe' + EXE)
    if (exists(sibling)) {
      cachedFfprobe = sibling
      return cachedFfprobe
    }
  }
  cachedFfprobe = 'ffprobe'
  return cachedFfprobe
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

const MAX_RUN_OUTPUT_CHARS = 2 * 1024 * 1024
const MAX_EXTRACT_STDERR_CHARS = 16 * 1024

function appendTail(current: string, chunk: string, limit: number): string {
  const next = current + chunk
  return next.length > limit ? next.slice(next.length - limit) : next
}

export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeout?: number } = {}
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, cwd: opts.cwd })
    let stdout = ''
    let stderr = ''
    let timer: NodeJS.Timeout | undefined
    if (opts.timeout) {
      timer = setTimeout(() => {
        child.kill()
        reject(new Error(`命令超时（${opts.timeout} ms）：${cmd}`))
      }, opts.timeout)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendTail(stdout, chunk.toString('utf8'), MAX_RUN_OUTPUT_CHARS)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendTail(stderr, chunk.toString('utf8'), MAX_RUN_OUTPUT_CHARS)
    })
    child.on('error', (error) => {
      if (timer) clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

/** 用 ffprobe 读时长（秒）；失败返回 0。 */
export async function probeDuration(file: string): Promise<number> {
  try {
    const result = await run(resolveFfprobe(), [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      file
    ])
    const value = parseFloat((result.stdout || '').trim())
    return Number.isNaN(value) ? 0 : value
  } catch {
    return 0
  }
}

/**
 * 抽取音频为单声道 16k 采样 mp3（ASR 兼容性最好、体积小），输出到临时文件。
 */
export async function extractAudio(
  videoFile: string,
  onProgress?: (seconds: number, totalSeconds: number) => void
): Promise<{ file: string; duration: number }> {
  const target = path.join(
    appTempDir(),
    `vt_asr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp3`
  )
  let total = await probeDuration(videoFile)

  return new Promise((resolve, reject) => {
    const child = spawn(
      resolveFfmpeg(),
      ['-y', '-i', videoFile, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', target],
      { windowsHide: true }
    )
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stderr = appendTail(stderr, text, MAX_EXTRACT_STDERR_CHARS)
      if (onProgress) {
        const match = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
        if (match) {
          const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
          if (!total) total = seconds
          onProgress(seconds, total)
        }
      }
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0 && exists(target)) {
        resolve({ file: target, duration: total })
      } else {
        reject(new Error(`ffmpeg 抽音频失败（退出码 ${code}）：${stderr.slice(-600)}`))
      }
    })
  })
}

export async function selfCheck(): Promise<{
  ffmpeg: { cmd: string; ok: boolean; version: string }
  ffprobe: { cmd: string; ok: boolean }
}> {
  const ffmpeg = resolveFfmpeg()
  const ffprobe = resolveFfprobe()
  const result = await run(ffmpeg, ['-version']).catch((error: Error) => ({
    code: 1,
    stdout: '',
    stderr: error.message
  }))
  const probe = await run(ffprobe, ['-version']).catch((error: Error) => ({
    code: 1,
    stdout: '',
    stderr: error.message
  }))
  const match = /ffmpeg version ([^\s]+)/.exec(result.stdout || '')
  return {
    ffmpeg: { cmd: ffmpeg, ok: result.code === 0, version: match ? match[1] : '' },
    ffprobe: { cmd: ffprobe, ok: probe.code === 0 }
  }
}
