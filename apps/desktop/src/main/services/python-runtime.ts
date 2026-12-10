// @version 4.22.5

/**
 * Python 运行时根目录发现。
 *
 * 生产/开发启动时只做一件事：找出包含 `src/agent_cli.py` 的 Python 工程根，
 * 交给 python-cli 的统一调用器。优先级：
 *   1. 环境变量 VT_PYTHON_ROOT（显式指定，原样使用，不猜测）；
 *   2. 打包态 `resources/python`、`resources/app.asar.unpacked/python`；
 *   3. 开发态：从应用目录逐级向上扫描**含 `src/agent_cli.py` 的同级目录**（不写死目录名）。
 *
 * 具体候选与顺序由 `dependency-resolver.ts` 统一维护，本文件只保留对外签名。
 * 这里不写死任何绝对路径；找不到就返回 null，让设置服务如实报
 * python-not-configured，而不是悄悄退回 mock。
 */
import fs from 'node:fs'
import { configurePythonCli } from './python-cli'
import { resolveDependencyPaths } from './dependency-resolver'

export interface PythonRootDiscoveryOptions {
  appPath: string
  env?: NodeJS.ProcessEnv
  existsSync?: (candidate: string) => boolean
}

/**
 * 返回可用的 Python 工程根；显式环境变量优先，其次交给统一依赖定位器。
 *
 * 说明：`VT_PYTHON_ROOT` 显式给出时原样返回（由调用期如实报"目录不存在"），
 * 不再要求目录里已有入口——这是既有行为，测试与错误文案都依赖它。
 */
export function discoverPythonRoot({
  appPath,
  env = process.env,
  existsSync = (candidate) => fs.existsSync(candidate)
}: PythonRootDiscoveryOptions): string | null {
  const explicit = (env.VT_PYTHON_ROOT || '').trim()
  if (explicit) return explicit

  const resolved = resolveDependencyPaths({
    appPath,
    env,
    existsSync,
    readdirSync: (directory) => fs.readdirSync(directory)
  })
  return resolved.engineRoot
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
