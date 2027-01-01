
/**
 * 主仓 Hermes 内核路径发现与静态预检（CL-4）。
 *
 * - Hermes-Agent 内核通过 `VT_HERMES_VENDOR_DIR` 指向外部源码目录（如 G:\hermes-agent），
 *   不把 8,371 个 vendor 文件复制进主仓。
 * - 数据根从主仓程序根 / `<programRoot>/userData` 派生，不读取分仓 `<repo>/data`。
 * - 缺失组件时抛出中文可操作错误，由 UI/探测结果如实展示，不静默降级。
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { HermesProbeResult, HermesSettingsSnapshot } from './hermes-types'

export interface HermesResolvedPaths {
  vendorDir: string
  presetDir: string
  hermesHome: string
  bridgeScript: string
  serverPath: string
  engineDir: string
  userData: string
}

function isFile(p: string): boolean {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function isHermesVendorRoot(dir: string): boolean {
  if (!dir) return false
  try {
    return (
      fs.existsSync(path.join(dir, 'run_agent.py')) &&
      fs.existsSync(path.join(dir, 'agent', 'conversation_loop.py')) &&
      fs.statSync(dir).isDirectory()
    )
  } catch {
    return false
  }
}

/** 引擎自带 Python 只在装有 Hermes 内核依赖（dotenv 等）时才允许作为内核解释器，避免预热阶段才 ModuleNotFoundError。 */
export function pythonHasKernelDeps(pythonExe: string): boolean {
  if (!pythonExe) return false
  const sitePackages = path.join(path.dirname(pythonExe), 'Lib', 'site-packages')
  return isFile(path.join(sitePackages, 'dotenv', '__init__.py')) || isFile(path.join(sitePackages, 'dotenv.py'))
}

/** 内核桥接 worker 的 Python 解释器（需要 Hermes 依赖，优先环境变量显式指定）。 */
export function resolveKernelPythonExe(root: string): string | null {
  const explicitCandidates = [
    (process.env.VT_KERNEL_PYTHON_EXE || '').trim(),
    (process.env.VT_HERMES_PYTHON_EXE || '').trim()
  ].filter(Boolean)
  for (const p of explicitCandidates) {
    if (isFile(p)) return p
  }
  const vendorDir = resolveHermesVendorDir()
  const homeDir = os.homedir()
  const candidates = [
    path.join(root, '.runtime', 'hermes-venv', 'Scripts', 'python.exe'),
    vendorDir ? path.join(vendorDir, '.venv', 'Scripts', 'python.exe') : '',
    vendorDir ? path.join(vendorDir, '.runtime', 'hermes-venv', 'Scripts', 'python.exe') : '',
    path.resolve(root, '..', 'hermes-calib-test', '.runtime', 'hermes-venv', 'Scripts', 'python.exe'),
    'G:\\hermes-calib-test\\.runtime\\hermes-venv\\Scripts\\python.exe',
    path.join(homeDir, '.hermes', 'venv', 'Scripts', 'python.exe'),
    path.join(homeDir, '.hermes', 'hermes-agent', '.venv', 'Scripts', 'python.exe'),
    path.join(root, 'engine', 'tools', 'python', 'python.exe')
  ]
  for (const p of candidates) {
    if (!p || !isFile(p)) continue
    if (p.includes(`${path.sep}hermes-venv${path.sep}`) || pythonHasKernelDeps(p)) return p
  }
  return null
}

export function resolvePythonExe(root: string): string | null {
  const list = [
    process.env.VT_PYTHON_EXE || '',
    path.join(root, 'engine', 'tools', 'python', 'python.exe'),
    path.join(root, '.runtime', 'python', 'python.exe'),
    path.join(root, '.runtime', 'hermes-venv', 'Scripts', 'python.exe')
  ]
  for (const p of list) {
    if (isFile(p)) return p
  }
  return null
}

export function resolveHermesVendorDir(env: NodeJS.ProcessEnv = process.env, root = ''): string {
  const explicit = (env.VT_HERMES_VENDOR_DIR || '').trim()
  if (explicit) return explicit
  const candidates = [
    root ? path.join(root, 'vendor', 'hermes-agent') : '',
    root ? path.resolve(root, '..', 'hermes-agent') : '',
    'G:\\hermes-agent',
    path.join(os.homedir(), '.hermes', 'hermes-agent')
  ].filter(Boolean)
  for (const dir of candidates) {
    if (isHermesVendorRoot(dir)) return dir
  }
  return ''
}

export function resolveHermesPaths(root: string): HermesResolvedPaths {
  const programRoot = path.resolve(root)
  const userData = path.join(programRoot, 'userData')
  return {
    vendorDir: resolveHermesVendorDir(process.env, programRoot),
    presetDir: (process.env.VT_HERMES_PRESET_DIR || '').trim() || path.join(programRoot, 'hermes-preset', 'vt-calib'),
    hermesHome: path.join(userData, 'hermes-home'),
    bridgeScript: path.join(programRoot, 'bridge', 'kernel_host.py'),
    serverPath: path.join(programRoot, 'tools', 'python', 'calib_mcp_server.py'),
    engineDir: path.join(programRoot, 'engine'),
    userData
  }
}

export interface KernelProbeHost {
  getKernelRuntimeInfo(): { running: boolean; initialized: boolean }
  warmupKernel(settings: HermesSettingsSnapshot): Promise<Record<string, unknown>>
}

interface ManifestShape {
  sourceCommit?: string
}

function readCommitShort(vendorDir: string): string {
  try {
    const manifestPath = path.join(vendorDir, 'hermes-agent.manifest.json')
    if (fs.existsSync(manifestPath)) {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestShape
      if (m.sourceCommit) return m.sourceCommit.slice(0, 10)
    }
  } catch {
    // ignore
  }
  return 'external'
}

/** 供预检复用的静态组件检查：组件缺失时抛出可读中文原因。 */
export function assertKernelComponents(
  root: string,
  settings: Pick<HermesSettingsSnapshot, 'hermes'> | { hermes?: { enabled?: boolean } },
  paths: HermesResolvedPaths = resolveHermesPaths(root)
): {
  kernelPythonExe: string
  mcpPythonExe: string
  vendorDir: string
  presetDir: string
  hermesHome: string
  engineDir: string
} {
  if (settings.hermes && settings.hermes.enabled === false) {
    throw new Error('内置 Hermes 内核已关闭（可在「设置 → 校准」重新开启）')
  }
  if (!paths.vendorDir) {
    throw new Error('未配置 VT_HERMES_VENDOR_DIR 且自动查找未找到 Hermes-Agent 内核目录：请设置环境变量 VT_HERMES_VENDOR_DIR 指向内核目录（如 G:\\hermes-agent）')
  }
  if (!fs.existsSync(paths.vendorDir) || !fs.statSync(paths.vendorDir).isDirectory()) {
    throw new Error(`VT_HERMES_VENDOR_DIR 指向的 Hermes 内核目录不存在：${paths.vendorDir}`)
  }
  for (const rel of ['run_agent.py', 'agent/conversation_loop.py', 'tools/calls.py', 'locales']) {
    if (!fs.existsSync(path.join(paths.vendorDir, ...rel.split('/')))) {
      throw new Error(`缺少 Hermes 内核组件：${path.join(paths.vendorDir, ...rel.split('/'))}（请检查 VT_HERMES_VENDOR_DIR）`)
    }
  }
  for (const rel of ['SOUL.md', 'config.template.yaml', path.join('skills', 'calib-subtitle', 'SKILL.md'), path.join('plugins', 'vt_calib_kb', '__init__.py')]) {
    if (!fs.existsSync(path.join(paths.presetDir, rel))) {
      throw new Error(`缺少校准预设组件：hermes-preset\\vt-calib\\${rel}`)
    }
  }
  if (!fs.existsSync(paths.bridgeScript)) {
    throw new Error(`缺少 Hermes 内核桥接脚本：${paths.bridgeScript}`)
  }
  if (!fs.existsSync(paths.serverPath)) {
    throw new Error(`缺少校准 MCP 工具面：${paths.serverPath}`)
  }
  const engineModule = path.join(paths.engineDir, 'src', 'features', 'calibrate', 'calib_ai_agent.py')
  if (!fs.existsSync(engineModule)) {
    throw new Error(`缺少校准权威引擎：${engineModule}`)
  }
  const kernelPythonExe = resolveKernelPythonExe(root)
  if (!kernelPythonExe) {
    throw new Error('未找到 Hermes 内核 Python 解释器（请设置 VT_KERNEL_PYTHON_EXE / VT_HERMES_PYTHON_EXE）')
  }
  const mcpPythonExe = resolvePythonExe(root)
  if (!mcpPythonExe) {
    throw new Error('未找到校准 MCP Python 解释器（请设置 VT_PYTHON_EXE 或使用主仓 engine\\tools\\python\\python.exe）')
  }
  return { kernelPythonExe, mcpPythonExe, ...paths }
}

/** 探测内置 Hermes 内核：静态检查组件；warmup=true 时真实拉起常驻 worker 并初始化原版 AIAgent 环境。 */
export async function probeHermes(
  root: string,
  settings: HermesSettingsSnapshot,
  host?: KernelProbeHost,
  opts?: { warmup?: boolean }
): Promise<HermesProbeResult> {
  const paths = resolveHermesPaths(root)
  const commit = paths.vendorDir ? readCommitShort(paths.vendorDir) : 'unknown'
  const version = `Hermes-Agent ${commit}`

  if (settings.hermes && settings.hermes.enabled === false) {
    return { ok: false, source: 'builtin-hermes-agent', version, vendorDir: paths.vendorDir, hermesHome: paths.hermesHome, reason: '内置 Hermes 内核已关闭（设置中已下线）' }
  }

  let pyInfo: ReturnType<typeof assertKernelComponents>
  try {
    pyInfo = assertKernelComponents(root, settings, paths)
  } catch (err) {
    return { ok: false, source: 'builtin-hermes-agent', version, vendorDir: paths.vendorDir, hermesHome: paths.hermesHome, reason: (err as Error).message }
  }
  if (!pyInfo.kernelPythonExe || !pyInfo.mcpPythonExe) {
    return { ok: false, source: 'builtin-hermes-agent', version, vendorDir: paths.vendorDir, hermesHome: paths.hermesHome, reason: 'Python 运行环境不完整' }
  }

  const base: HermesProbeResult = {
    ok: true,
    source: 'builtin-hermes-agent',
    version,
    vendorDir: paths.vendorDir,
    hermesHome: paths.hermesHome,
    workerRunning: host?.getKernelRuntimeInfo().running ?? false,
    initialized: host?.getKernelRuntimeInfo().initialized ?? false
  }

  if (opts?.warmup && host) {
    try {
      const initInfo = await host.warmupKernel(settings)
      const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined)
      return {
        ...base,
        ok: true,
        workerRunning: true,
        initialized: true,
        vtCalibTools: num(initInfo.vtCalibTools),
        backgroundReviewEffective: Boolean(initInfo.backgroundReviewEffective),
        wikiPages: num(initInfo.wikiPages),
        wikiChars: num(initInfo.wikiChars),
        kbCandidates: num(initInfo.kbCandidates),
        kbConfirmed: num(initInfo.kbConfirmed),
        skillFileCount: num(initInfo.skillFileCount)
      }
    } catch (err) {
      return { ...base, ok: false, reason: `内核初始化失败：${(err as Error).message}` }
    }
  }

  return base
}
