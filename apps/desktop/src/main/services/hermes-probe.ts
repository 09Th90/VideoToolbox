/**
 * 主仓 Hermes 内核路径与静态预检（CL-4）。
 *
 * 内核完全内置在程序根目录内，不读取任何环境变量或外部目录：
 * - 内核源码：`<programRoot>/vendor/hermes-agent`（随仓库源码部署）
 * - 内核运行环境：`<programRoot>/.runtime`（独立 Python + hermes-venv 以展开目录随程序本体入库，安装器仅重定位 pyvenv.cfg）
 * - 数据根从主仓程序根 / `<programRoot>/userData` 派生。
 * - 缺失组件时抛出中文可操作错误，由 UI/探测结果如实展示，不静默降级。
 */
import * as fs from 'node:fs'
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

function isDir(p: string): boolean {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** 内置内核源码目录（固定为程序根 vendor/hermes-agent；存在性由 assertKernelComponents 校验）。 */
export function resolveHermesVendorDir(root: string): string {
  return path.join(path.resolve(root), 'vendor', 'hermes-agent')
}

/** 内置内核 Python 解释器（固定为程序根 .runtime/hermes-venv 内的 venv Python；存在性由调用方校验）。 */
export function resolveKernelPythonExe(root: string): string {
  const base = path.resolve(root)
  return process.platform === 'win32'
    ? path.join(base, '.runtime', 'hermes-venv', 'Scripts', 'python.exe')
    : path.join(base, '.runtime', 'hermes-venv', 'bin', 'python3')
}

/** 校准 MCP 工具面解释器：沿用 engine 自带 Python（可由 VT_PYTHON_EXE 指定），缺省回退内置内核 venv。 */
export function resolvePythonExe(root: string): string | null {
  const list = [
    (process.env.VT_PYTHON_EXE || '').trim(),
    path.join(root, 'engine', 'tools', 'python', 'python.exe'),
    resolveKernelPythonExe(root)
  ]
  for (const p of list) {
    if (isFile(p)) return p
  }
  return null
}

export function resolveHermesPaths(root: string): HermesResolvedPaths {
  const programRoot = path.resolve(root)
  const userData = path.join(programRoot, 'userData')
  return {
    vendorDir: resolveHermesVendorDir(programRoot),
    presetDir: path.join(programRoot, 'hermes-preset', 'vt-calib'),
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

function readCommitShort(vendorDir: string): string {
  try {
    // vendor/hermes-agent.manifest.json 与内核目录同级，位于 vendor/ 下
    const manifestPath = path.join(path.dirname(vendorDir), 'hermes-agent.manifest.json')
    if (fs.existsSync(manifestPath)) {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { sourceCommit?: string }
      if (m.sourceCommit) return m.sourceCommit.slice(0, 10)
    }
  } catch {
    // ignore
  }
  return 'unknown'
}

/** 供预检复用的静态组件检查：组件缺失时抛出可读中文原因。 */
export function assertKernelComponents(
  root: string,
  _settings?: Pick<HermesSettingsSnapshot, 'hermes'> | { hermes?: { enabled?: boolean } },
  paths: HermesResolvedPaths = resolveHermesPaths(root)
): {
  kernelPythonExe: string
  mcpPythonExe: string
  vendorDir: string
  presetDir: string
  hermesHome: string
  engineDir: string
} {
  if (!isDir(paths.vendorDir)) {
    throw new Error(`未找到内置 Hermes 内核：${path.join(paths.vendorDir, 'run_agent.py')}（内核源码应内置在程序根 vendor\\hermes-agent）`)
  }
  for (const rel of ['run_agent.py', 'agent/conversation_loop.py', 'tools/calls.py', 'locales']) {
    if (!fs.existsSync(path.join(paths.vendorDir, ...rel.split('/')))) {
      throw new Error(`缺少内置 Hermes 内核组件：${path.join(paths.vendorDir, ...rel.split('/'))}`)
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
  if (!isFile(kernelPythonExe)) {
    throw new Error(`未找到内置内核 Python 环境：${kernelPythonExe}（程序根 .runtime 运行时缺失，应为随程序本体部署的展开目录）`)
  }
  const mcpPythonExe = resolvePythonExe(root)
  if (!mcpPythonExe) {
    throw new Error('未找到校准 MCP Python 解释器：缺少 engine\\tools\\python\\python.exe 与内置内核 Python 环境')
  }
  return { kernelPythonExe, mcpPythonExe, vendorDir: paths.vendorDir, presetDir: paths.presetDir, hermesHome: paths.hermesHome, engineDir: paths.engineDir }
}

/** 探测内置 Hermes 内核：静态检查组件；warmup=true 时真实拉起常驻 worker 并初始化原版 AIAgent 环境。 */
export async function probeHermes(
  root: string,
  settings: HermesSettingsSnapshot,
  host?: KernelProbeHost,
  opts?: { warmup?: boolean }
): Promise<HermesProbeResult> {
  const paths = resolveHermesPaths(root)
  const commit = readCommitShort(paths.vendorDir)
  const version = `Hermes-Agent ${commit}`

  let pyInfo: ReturnType<typeof assertKernelComponents>
  try {
    pyInfo = assertKernelComponents(root, settings, paths)
  } catch (err) {
    return { ok: false, source: 'builtin-hermes-agent', version, vendorDir: paths.vendorDir, hermesHome: paths.hermesHome, reason: (err as Error).message }
  }
  if (!pyInfo.kernelPythonExe || !pyInfo.mcpPythonExe) {
    return { ok: false, source: 'builtin-hermes-agent', version, vendorDir: paths.vendorDir, hermesHome: paths.hermesHome, reason: '内置内核 Python 运行环境不完整' }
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
