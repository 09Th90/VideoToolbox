// @version 4.22.5

/**
 * 外部依赖定位（单一事实来源）。
 *
 * 程序需要的"程序以外的东西"只有四类：Python 引擎根、Python 解释器、二进制工具目录、数据根。
 * 以前这四类各写各的候选（ffmpeg.ts / python-runtime.ts / player-daemon.ts 各一套），
 * 换一台机器就出现"某个功能能用、另一个找不到"。这里统一收口：
 *
 *   1. 显式配置（设置页写入的 config.json）最高优先；
 *   2. 环境变量（VT_PYTHON_ROOT / VT_TOOLS_ROOT / VT_DATA_ROOT）次之；
 *   3. 打包态：`resources/python`、`resources/app.asar.unpacked/python`；
 *   4. 开发态：应用目录附近逐级查找**含 `src/agent_cli.py` 的目录**（不写死目录名）。
 *
 * 只做路径判断，不读配置文件、不启动进程；所有 IO 可注入，便于单测。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 引擎根的来源，供体检报告与排障日志使用。 */
export type EngineSource = 'explicit' | 'env' | 'packaged' | 'scan' | 'none'

/** 工具目录的来源。 */
export type ToolsSource = 'explicit' | 'env' | 'engine' | 'packaged' | 'program' | 'none'

export interface DependencyPaths {
  /** 含 `src/agent_cli.py` 的引擎根；找不到为 null。 */
  engineRoot: string | null
  engineSource: EngineSource
  /** 解释器绝对路径；找不到为 null（调用方不得静默退回 PATH 的 python）。 */
  pythonExe: string | null
  /** ffmpeg / ffprobe / yt-dlp / mpv 所在目录。 */
  toolsRoot: string | null
  toolsSource: ToolsSource
  /** 数据根（VT_DATA_ROOT 语义：程序根，不是 <根>/data）。 */
  dataRoot: string
  /** 打包态 resources 目录；开发态为 null。 */
  resourcesRoot: string | null
}

export interface ResolveDependencyPathsInput {
  /** `app.getAppPath()`：开发态是 apps/desktop，打包态是 resources/app.asar。 */
  appPath: string
  /** `process.resourcesPath`；开发态可省略。 */
  resourcesPath?: string
  /** `app.isPackaged`；缺省按 appPath 是否以 .asar 结尾推断。 */
  isPackaged?: boolean
  env?: NodeJS.ProcessEnv
  /** 显式配置（设置页写入）：引擎根 / 工具根。 */
  explicit?: { engineRoot?: string; toolsRoot?: string; dataRoot?: string }
  existsSync?: (candidate: string) => boolean
  readdirSync?: (directory: string) => string[]
}

const PYTHON_EXE = process.platform === 'win32' ? 'python.exe' : 'bin/python3'
const ENGINE_ENTRY = path.join('src', 'agent_cli.py')

function trim(value: string | undefined): string {
  return (value || '').trim().replace(/^"|"$/g, '')
}

function hasEngineEntry(root: string, existsSync: (candidate: string) => boolean): boolean {
  return existsSync(path.join(root, ENGINE_ENTRY))
}

/** 逐级向上扫描：不依赖目录名，只认 `src/agent_cli.py`。 */
function scanForEngine(
  start: string,
  existsSync: (candidate: string) => boolean,
  readdirSync: (directory: string) => string[]
): string | null {
  let current = path.resolve(start)
  for (let depth = 0; depth < 4; depth += 1) {
    if (hasEngineEntry(current, existsSync)) return current
    let entries: string[] = []
    try {
      entries = readdirSync(current)
    } catch {
      entries = []
    }
    // 同级最多看 40 个目录，避免在磁盘根目录扫全盘。
    for (const name of entries.slice(0, 40)) {
      const candidate = path.join(current, name)
      if (hasEngineEntry(candidate, existsSync)) return candidate
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/** 数据根：显式 > 环境变量 > 调用方给的 programRoot > cwd。 */
function resolveDataRoot(
  env: NodeJS.ProcessEnv,
  explicit: string | undefined,
  programRoot: string | undefined
): string {
  const value = trim(explicit) || trim(env.VT_DATA_ROOT) || trim(programRoot) || process.cwd()
  return path.resolve(value)
}

/**
 * 解析四类依赖路径。
 * 注意：`engineRoot` 找不到时返回 null，调用方必须如实报 python-not-configured。
 */
export function resolveDependencyPaths(input: ResolveDependencyPathsInput): DependencyPaths {
  const existsSync = input.existsSync ?? ((candidate: string) => fs.existsSync(candidate))
  const readdirSync = input.readdirSync ?? ((directory: string) => fs.readdirSync(directory))
  const env = input.env ?? process.env
  const appPath = path.resolve(input.appPath)
  const resourcesRoot = trim(input.resourcesPath) || path.join(path.dirname(appPath), 'resources')
  const isPackaged = input.isPackaged ?? appPath.toLowerCase().endsWith('.asar')

  let engineRoot: string | null = null
  let engineSource: EngineSource = 'none'

  const explicitEngine = trim(input.explicit?.engineRoot)
  const envEngine = trim(env.VT_PYTHON_ROOT)
  if (explicitEngine && hasEngineEntry(explicitEngine, existsSync)) {
    engineRoot = path.resolve(explicitEngine)
    engineSource = 'explicit'
  } else if (envEngine && hasEngineEntry(envEngine, existsSync)) {
    engineRoot = path.resolve(envEngine)
    engineSource = 'env'
  } else {
    const developmentEngine = path.resolve(appPath, '..', '..', 'engine')
    const packagedCandidates = [
      ...(!isPackaged && hasEngineEntry(developmentEngine, existsSync) ? [developmentEngine] : []),
      path.join(resourcesRoot, 'python'),
      path.join(resourcesRoot, 'python-engine'),
      path.join(resourcesRoot, 'app.asar.unpacked', 'python'),
      path.join(resourcesRoot, 'app.asar.unpacked', 'python-engine'),
      path.join(appPath, 'python'),
      path.join(path.dirname(appPath), 'python')
    ]
    for (const candidate of packagedCandidates) {
      if (hasEngineEntry(candidate, existsSync)) {
        engineRoot = path.resolve(candidate)
        engineSource = isPackaged ? 'packaged' : 'scan'
        break
      }
    }
    if (!engineRoot) {
      const scanned = scanForEngine(appPath, existsSync, readdirSync)
      if (scanned) {
        engineRoot = scanned
        engineSource = 'scan'
      }
    }
  }

  let pythonExe: string | null = null
  if (engineRoot) {
    const bundled = path.join(engineRoot, 'tools', 'python', PYTHON_EXE)
    pythonExe = existsSync(bundled) ? bundled : null
  }
  const envExe = trim(env.VT_PYTHON_EXE)
  if (envExe && existsSync(envExe)) pythonExe = envExe

  let toolsRoot: string | null = null
  let toolsSource: ToolsSource = 'none'
  const explicitTools = trim(input.explicit?.toolsRoot)
  const envTools = trim(env.VT_TOOLS_ROOT)
  if (explicitTools && existsSync(explicitTools)) {
    toolsRoot = path.resolve(explicitTools)
    toolsSource = 'explicit'
  } else if (envTools && existsSync(envTools)) {
    toolsRoot = path.resolve(envTools)
    toolsSource = 'env'
  } else {
    const engineTools = engineRoot ? path.join(engineRoot, 'tools') : ''
    const packagedTools = path.join(resourcesRoot, 'tools')
    const programTools = path.join(process.cwd(), 'tools')
    if (engineTools && existsSync(engineTools)) {
      toolsRoot = engineTools
      toolsSource = 'engine'
    } else if (existsSync(packagedTools)) {
      toolsRoot = packagedTools
      toolsSource = 'packaged'
    } else if (existsSync(programTools)) {
      toolsRoot = programTools
      toolsSource = 'program'
    }
  }

  return {
    engineRoot,
    engineSource,
    pythonExe,
    toolsRoot,
    toolsSource,
    dataRoot: resolveDataRoot(env, input.explicit?.dataRoot, undefined),
    resourcesRoot: existsSync(resourcesRoot) ? resourcesRoot : null
  }
}

/** 工具可执行文件路径：找不到返回 null（调用方报缺失，而不是退回裸命令名）。 */
export function resolveTool(
  paths: Pick<DependencyPaths, 'toolsRoot'>,
  name: string,
  existsSync: (candidate: string) => boolean = (candidate) => fs.existsSync(candidate)
): string | null {
  if (!paths.toolsRoot) return null
  const exe = process.platform === 'win32' ? `${name}.exe` : name
  const direct = path.join(paths.toolsRoot, exe)
  if (existsSync(direct)) return direct
  const nested = path.join(paths.toolsRoot, name, exe)
  return existsSync(nested) ? nested : null
}
