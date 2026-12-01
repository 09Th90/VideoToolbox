import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** 打包后随安装包分发的 Python MCP 运行时布局。 */
export interface CalibRuntimePaths {
  baseDir: string
  serverPath: string
  pythonExe: string
  pythonArgsPrefix: string[]
  engineRoot: string
  manifestPath: string
}

export interface CalibRuntimeOptions {
  isPackaged: boolean
  appPath: string
  resourcesPath?: string
  cwd?: string
  env?: NodeJS.ProcessEnv
}

export function resolveCalibRuntime(options: CalibRuntimeOptions): CalibRuntimePaths {
  const env = options.env ?? process.env
  const baseDir = options.isPackaged ? options.appPath : options.cwd ?? process.cwd()
  const envPython = (env.VT_PYTHON_EXE || '').trim()
  const serverPath = (env.VT_CALIB_MCP_SERVER || '').trim() || path.join(baseDir, 'python', 'calib_mcp_server.py')
  const bundledPython = path.join(baseDir, 'python-runtime', 'python.exe')
  const pythonExe = envPython || (options.isPackaged && fs.existsSync(bundledPython) ? bundledPython : 'py')
  const pythonArgsPrefix = envPython || options.isPackaged ? [] : ['-3.12']
  return {
    baseDir,
    serverPath,
    pythonExe,
    pythonArgsPrefix,
    engineRoot: path.join(baseDir, 'python-engine'),
    manifestPath: path.join(baseDir, 'runtime-manifest.json')
  }
}

export interface RuntimeVerifyResult {
  ok: boolean
  checked: number
  errors: string[]
}

/** 校验打包运行时清单；开发环境没有清单时放行。 */
export function verifyCalibRuntime(options: CalibRuntimeOptions): RuntimeVerifyResult {
  const runtime = resolveCalibRuntime(options)
  if (!options.isPackaged) return { ok: true, checked: 0, errors: [] }
  const errors: string[] = []
  if (!fs.existsSync(runtime.manifestPath)) {
    return { ok: false, checked: 0, errors: [`缺少运行时清单：${runtime.manifestPath}`] }
  }
  let manifest: { files?: Record<string, string> }
  try {
    manifest = JSON.parse(fs.readFileSync(runtime.manifestPath, 'utf8'))
  } catch (error) {
    return { ok: false, checked: 0, errors: [`运行时清单不可读：${(error as Error).message}`] }
  }
  const files = manifest.files ?? {}
  let checked = 0
  for (const [relative, expected] of Object.entries(files)) {
    const file = path.join(runtime.baseDir, relative)
    checked += 1
    if (!fs.existsSync(file)) {
      errors.push(`缺少运行时文件：${relative}`)
      continue
    }
    const actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    if (actual !== expected.toLowerCase()) errors.push(`运行时文件哈希不匹配：${relative}`)
  }
  if (checked === 0) errors.push('运行时清单为空')
  return { ok: errors.length === 0, checked, errors }
}
