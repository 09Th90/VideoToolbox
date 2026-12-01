/**
 * Python 运行时根目录发现。
 *
 * 生产/开发启动时只做一件事：找出包含 `src/agent_cli.py` 的 Python 工程根，
 * 交给 python-cli 的统一调用器。优先级：
 *   1. 环境变量 VT_PYTHON_ROOT（显式指定，原样使用，不猜测）；
 *   2. 应用目录 / 相邻 resources 下的 `python/`（打包候选）；
 *   3. 应用同级的 `视频工具箱/`（本机开发布局）；
 *   4. 应用上两级的 `视频工具箱/`（从 out/ 子目录启动时的兜底）。
 *
 * 这里不写死任何绝对路径；找不到就返回 null，让设置服务如实报
 * python-not-configured，而不是悄悄退回 mock。
 */
import fs from 'node:fs'
import path from 'node:path'
import { configurePythonCli } from './python-cli'

export interface PythonRootDiscoveryOptions {
  appPath: string
  env?: NodeJS.ProcessEnv
  existsSync?: (candidate: string) => boolean
}

function hasPythonEntry(root: string, existsSync: (candidate: string) => boolean): boolean {
  return existsSync(path.join(root, 'src', 'agent_cli.py'))
}

/** 返回可用的 Python 工程根；显式环境变量优先，其次按布局候选查找。 */
export function discoverPythonRoot({
  appPath,
  env = process.env,
  existsSync = (candidate) => fs.existsSync(candidate)
}: PythonRootDiscoveryOptions): string | null {
  const explicit = (env.VT_PYTHON_ROOT || '').trim()
  if (explicit) return explicit

  const resolvedAppPath = path.resolve(appPath)
  const candidates = [
    path.join(resolvedAppPath, 'python'),
    path.resolve(resolvedAppPath, '..', 'python'),
    path.resolve(resolvedAppPath, '..', 'app.asar.unpacked', 'python'),
    path.join(resolvedAppPath, 'resources', 'python'),
    // v2 monorepo 开发布局：appPath = <repo>/apps/desktop，引擎在同级的 软件开发/视频工具箱。
    path.resolve(resolvedAppPath, '..', '..', '..', '视频工具箱'),
    path.resolve(resolvedAppPath, '..', '视频工具箱'),
    path.resolve(resolvedAppPath, '..', '..', '视频工具箱')
  ]

  const seen = new Set<string>()
  for (const candidate of candidates) {
    const key = path.resolve(candidate).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (hasPythonEntry(candidate, existsSync)) return candidate
  }
  return null
}

/** 启动时调用：找到 Python 根就配置统一调用器；找不到保持未配置。 */
export function configurePythonRuntimeFromApp(
  appPath: string,
  env: NodeJS.ProcessEnv = process.env,
  existsSync: (candidate: string) => boolean = (candidate) => fs.existsSync(candidate)
): string | null {
  const root = discoverPythonRoot({ appPath, env, existsSync })
  if (root) configurePythonCli({ root })
  return root
}
