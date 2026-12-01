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

/**
 * ASAR 包内的 JS 可由 Electron 直接读取，但 python.exe / MCP server 等外部进程
 * 必须落到 app.asar.unpacked。构建脚本把运行时目录全部 unpack，这里优先使用
 * 解包目录；没有 asar 的旧布局仍回退到 appPath。
 */
function packagedBaseDir(appPath: string): string {
  // Electron 对 app.asar 内的路径有特殊 fs 代理；直接用 `.unpacked` 兄弟目录最稳。
  if (appPath.toLowerCase().endsWith('.asar')) return `${appPath}.unpacked`
  return appPath
}

/** Electron 的 fs 会把 app.asar 当归档拦截；校验归档本体要用 original-fs。 */
function readArchiveFile(file: string): Buffer {
  if (process.versions.electron) {
    const originalFs = require('original-fs') as typeof fs
    return originalFs.readFileSync(file)
  }
  return fs.readFileSync(file)
}

export function resolveCalibRuntime(options: CalibRuntimeOptions): CalibRuntimePaths {
  const env = options.env ?? process.env
  const baseDir = options.isPackaged ? packagedBaseDir(options.appPath) : options.cwd ?? process.cwd()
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
  let manifest: { asar?: { path?: string; sha256?: string }; files?: Record<string, string> }
  try {
    manifest = JSON.parse(fs.readFileSync(runtime.manifestPath, 'utf8'))
  } catch (error) {
    return { ok: false, checked: 0, errors: [`运行时清单不可读：${(error as Error).message}`] }
  }
  let checked = 0
  if (manifest.asar?.sha256) {
    const asarFile = path.resolve(runtime.baseDir, manifest.asar.path ?? '../app.asar')
    checked += 1
    if (!fs.existsSync(asarFile)) {
      errors.push(`缺少 ASAR 包：${asarFile}`)
    } else {
      const actual = createHash('sha256').update(readArchiveFile(asarFile)).digest('hex')
      if (actual !== manifest.asar.sha256.toLowerCase()) errors.push('ASAR 包哈希不匹配')
    }
  }
  const files = manifest.files ?? {}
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
