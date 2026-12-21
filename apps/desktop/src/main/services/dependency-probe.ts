
/**
 * 依赖体检：把"程序以外的东西在不在、版本对不对"变成一份结构化报告。
 *
 * 用途：
 *  1. 启动时打一行摘要（`[deps] engine=ok python=3.12.10 ffmpeg=ok …`）；
 *  2. 设置页「运行环境」面板按项展示，缺失项给修复动作；
 *  3. 安装后自检（`verify:install` 之外的第二道保险）。
 *
 * 不修改任何东西：只读文件、只跑 `--version` 一类无副作用命令。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type {
  DependencyItem,
  DependencyReport
} from '../../shared/contracts/settings'
import type { DependencyPaths } from './dependency-resolver'
import { resolveTool } from './dependency-resolver'

export type { DependencyItem, DependencyReport }

export interface ProbeResult {
  code: number | null
  stdout: string
  stderr: string
}

/** 可注入的命令执行器：测试用假实现，不真的起进程。 */
export type ProbeRunner = (file: string, args: string[], timeoutMs: number) => Promise<ProbeResult>

const DEFAULT_TIMEOUT_MS = 8000

/** 生产执行器：带超时，失败一律返回 code=null，不抛异常。 */
export const execFileRunner: ProbeRunner = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const code = typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : null
          resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || error.message) })
          return
        }
        resolve({ code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
      }
    )
  })

function firstLine(text: string): string {
  return (text || '').split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

/** 关键第三方轮子：缺一个，对应链路就会 ModuleNotFoundError。 */
export const REQUIRED_MODULES = ['soundcard', 'faster_whisper', 'ctranslate2', 'numpy', 'PIL'] as const

export interface ProbeDependenciesInput {
  paths: DependencyPaths
  run?: ProbeRunner
  timeoutMs?: number
  existsSync?: (candidate: string) => boolean
  /** 数据根可写检查（测试注入，避免真的建目录）。 */
  checkDataDir?: (directory: string) => boolean
}

/** 默认的数据根可写检查：能建目录且能写，才算可用。 */
function defaultCheckDataDir(directory: string): boolean {
  try {
    fs.mkdirSync(directory, { recursive: true })
    fs.accessSync(directory, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 逐项体检。任何一项失败都只标记 found=false，不影响其它项。
 */
export async function probeDependencies(input: ProbeDependenciesInput): Promise<DependencyReport> {
  const run = input.run ?? execFileRunner
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const existsSync = input.existsSync ?? ((candidate: string) => fs.existsSync(candidate))
  const { paths } = input
  const items: DependencyItem[] = []

  items.push({
    id: 'engine',
    label: 'Python 引擎根',
    required: true,
    found: Boolean(paths.engineRoot),
    path: paths.engineRoot ?? undefined,
    detail: paths.engineRoot
      ? `来源：${paths.engineSource}`
      : '未找到含 src/agent_cli.py 的目录；请在设置页指定引擎目录'
  })

  // 并行探测 Python 与独立二进制工具，避免 5 个子进程串行阻塞体检耗时。
  const pythonVersionTask = (async (): Promise<DependencyItem> => {
    if (!paths.pythonExe) {
      return {
        id: 'python',
        label: 'Python 解释器',
        required: true,
        found: false,
        detail: '缺少 <引擎根>/tools/python/python.exe'
      }
    }
    const result = await run(paths.pythonExe, ['--version'], timeoutMs)
    const version = firstLine(result.stdout || result.stderr)
    return {
      id: 'python',
      label: 'Python 解释器',
      required: true,
      found: result.code === 0,
      path: paths.pythonExe,
      version: version || undefined,
      detail: result.code === 0 ? undefined : '解释器无法启动；请确认随包运行时完整'
    }
  })()

  const pythonModulesTask = (async (): Promise<DependencyItem> => {
    if (!paths.pythonExe) {
      return {
        id: 'python-modules',
        label: '关键轮子',
        required: true,
        found: false,
        detail: '解释器缺失，无法检查轮子'
      }
    }
    const code = `import ${REQUIRED_MODULES.join(', ')}`
    const result = await run(paths.pythonExe, ['-c', code], timeoutMs * 2)
    return {
      id: 'python-modules',
      label: `关键轮子（${REQUIRED_MODULES.join(' / ')}）`,
      required: true,
      found: result.code === 0,
      path: paths.pythonExe,
      detail: result.code === 0 ? undefined : `导入失败：${firstLine(result.stderr) || '见主进程日志'}`
    }
  })()

  const binaries: Array<{ id: string; label: string; name: string; args: string[]; required: boolean }> = [
    { id: 'ffmpeg', label: 'ffmpeg', name: 'ffmpeg', args: ['-version'], required: true },
    { id: 'ffprobe', label: 'ffprobe', name: 'ffprobe', args: ['-version'], required: true },
    { id: 'yt-dlp', label: 'yt-dlp', name: 'yt-dlp', args: ['--version'], required: false }
  ]
  const binaryTasks = binaries.map(async (binary): Promise<DependencyItem> => {
    const file = resolveTool(paths, binary.name, existsSync)
    if (!file) {
      return {
        id: binary.id,
        label: binary.label,
        required: binary.required,
        found: false,
        detail: '随包工具缺失；下载/切片/媒体信息相关功能不可用'
      }
    }
    const result = await run(file, binary.args, timeoutMs)
    return {
      id: binary.id,
      label: binary.label,
      required: binary.required,
      found: result.code === 0,
      path: file,
      version: firstLine(result.stdout),
      detail: result.code === 0 ? undefined : '命令执行失败'
    }
  })

  const probed = await Promise.all([pythonVersionTask, pythonModulesTask, ...binaryTasks])
  items.push(...probed)

  const mpv = paths.toolsRoot ? path.join(paths.toolsRoot, 'mpv', 'libmpv-2.dll') : ''
  items.push({
    id: 'mpv',
    label: '播放内核（libmpv-2.dll）',
    required: false,
    found: Boolean(mpv) && existsSync(mpv),
    path: mpv || undefined,
    detail: mpv && existsSync(mpv) ? undefined : '缺少播放内核，播放器与实时字幕预览不可用'
  })

  let dataWritable = false
  const checkDataDir = input.checkDataDir ?? defaultCheckDataDir
  try {
    dataWritable = checkDataDir(paths.dataRoot)
  } catch {
    dataWritable = false
  }
  items.push({
    id: 'data',
    label: '数据根可写',
    required: true,
    found: dataWritable,
    path: paths.dataRoot,
    detail: dataWritable ? undefined : '数据根不可写；请检查安装目录权限或改用可写目录'
  })

  const missing = items.filter((item) => item.required && !item.found).map((item) => item.id)
  return {
    ok: missing.length === 0,
    checkedAt: new Date().toISOString(),
    items,
    missing
  }
}

/** 单行摘要：启动日志用。 */
export function summarizeDependencyReport(report: DependencyReport): string {
  const parts = report.items.map((item) => `${item.id}=${item.found ? item.version || 'ok' : 'missing'}`)
  return `${report.ok ? 'ok' : 'incomplete'} ${parts.join(' ')}`
}
